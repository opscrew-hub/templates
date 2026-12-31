import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { declaredApp, generate, validateCatalog } from "../../schema/src/index";
import { coreCheck, NEXT_CORE } from "../core-check";
import {
  AGENT_COMMAND,
  type Fetch,
  GAME_ACTIONS,
  generateGames,
  IMAGE_REPOSITORY,
  installSecondsFor,
  NODE_IMAGE,
  parseServerList,
  queryFact,
  readImageIndex,
  readTag,
  registryToken,
  starterModsScript,
  unclassifiedGames,
} from "./generate";
import { OverlaySchema } from "./overlay";

const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";

const TAG = "v26.6.0";
const SERVERLIST = [
  "shortname,gameservername,gamename,os",
  "tg,tgserver,Test Game,ubuntu-26.04",
  "og,ogserver,Other Game,ubuntu-26.04",
  "",
].join("\n");
const INDEX = JSON.stringify({
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.index.v1+json",
  manifests: [
    {
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      digest: `sha256:${"1".repeat(64)}`,
      platform: { os: "linux", architecture: "amd64" },
    },
    {
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      digest: `sha256:${"2".repeat(64)}`,
      platform: { os: "unknown", architecture: "unknown" },
    },
  ],
});
const INDEX_DIGEST = `sha256:${createHash("sha256").update(INDEX).digest("hex")}`;
const TOKEN = "anonymous-pull";
/** Stands in for the shared entrypoint the generator copies into every game template. */
const ENTRYPOINT = '#!/bin/sh\n# The shared entrypoint.\nexec /bin/bash /app/entrypoint.sh "$@"\n';
/** Stands in for the game agent's build, which the generator copies into every game template. */
const AGENT =
  '#!/usr/bin/env node\n/** The game agent. */\nimport { open } from "node:fs/promises";\n';

/** The Dockerfile's lines that add the game agent and its Node binary, owned by root. */
const AGENT_LINES = [
  "RUN apt-get update \\",
  "    && apt-get install -y --no-install-recommends libatomic1 \\",
  "    && rm -rf /var/lib/apt/lists/* \\",
  "    && install -d -o root -g root -m 0755 /opt/opscrew-game-agent",
  "COPY --from={{image:node}} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-game-agent/node",
  "COPY --chown=root:root --chmod=0644 opscrew-game-agent.mjs /opt/opscrew-game-agent/opscrew-game-agent.mjs",
];

/** The Dockerfile's lines that have LinuxGSM's scripts drop the agent's variables. */
const BASH_ENV_LINES = [
  "RUN echo 'unset GAMESRV_AGENT_TOKEN' > /usr/local/lib/opscrew-bash-env.sh",
  "ENV BASH_ENV=/usr/local/lib/opscrew-bash-env.sh",
];

/** The Dockerfile's line that bakes GameSrv's mod install script into the image, owned by root. */
const MODS_COPY = "COPY --chown=root:root --chmod=0755 gamesrv-mods.sh /opt/gamesrv/mods.sh";

/** The sample inputs' values of the agent's two settings GameSrv fills in. */
const SAMPLE_AGENT_SETTINGS = {
  "agent-gamesrv-url": "https://dashboard.example.com/m/gamesrv",
  "agent-server-id": "00000000-0000-4000-8000-000000000000",
};

/** The test game's agent variables, generated from the sample inputs. */
const AGENT_VARIABLES = {
  GAMESRV_URL: "https://dashboard.example.com/m/gamesrv",
  GAMESRV_SERVER_ID: "00000000-0000-4000-8000-000000000000",
  GAMESRV_DATA_DIR: "/data",
  GAMESRV_INSTANCE: "tgserver",
  GAMESRV_QUERY_PORT: "7777",
};

/** The agent's token, as every game template declares it: one the member's browser makes for GameSrv. */
const AGENT_TOKEN = {
  key: "agent-token",
  label:
    "A token of one of the project's agents, from the OpsCrew dashboard, which the game agent reports with",
  env: "GAMESRV_AGENT_TOKEN",
  source: "agent",
  module: "gamesrv",
};

/** A test game's overlay, as its YAML would hold it. */
function overlay(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    shortname: "tg",
    summary: "A dedicated server for Test Game.",
    homepage: "https://game.example.com",
    licence: { id: "LicenseRef-Test-Game-EULA", source: ["terms"] },
    read: "2026-12-04",
    sources: {
      guide: { url: "https://game.example.com/server", says: "Port 7777 over UDP." },
      terms: { url: "https://game.example.com/terms", says: "The game's terms." },
      sizes: {
        url: "https://game.example.com/server",
        says: "Publishes no memory or disk figure; the overlay's own judgement.",
      },
    },
    ports: [
      { port: 7777, protocol: "udp", purpose: "Game traffic from players.", source: ["guide"] },
    ],
    memoryMb: { minimum: 1024, recommended: 2048, source: ["sizes"] },
    diskGb: { value: 5, source: ["sizes"] },
    downloadGb: { value: 2, source: ["sizes"] },
    saves: { path: "serverfiles/saves", source: ["guide"] },
    editableConfigs: [{ path: "serverfiles/server.cfg", source: ["guide"] }],
    rconSupported: { value: false, source: ["guide"] },
    srvSupported: { value: false, source: ["guide"] },
    a2sQueryProtection: { value: true, source: ["guide"] },
    queryPort: { port: 7777, source: ["guide"] },
    ...changes,
  };
}

/** {@link overlay} without the field `key`. */
function overlayWithout(key: string, changes: Record<string, unknown> = {}) {
  return Object.fromEntries(Object.entries(overlay(changes)).filter(([name]) => name !== key));
}

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
}

/** A fetch that answers LinuxGSM's list, the registry's token and the index, and records calls. */
function fakeFetch(
  options: { contentType?: string; digest?: string; body?: string } = {},
): Fetch & { calls: Call[] } {
  const calls: Call[] = [];
  const fetch = async (
    url: string,
    init?: { method?: string; headers?: Record<string, string> },
  ) => {
    calls.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {} });
    if (
      url ===
      `https://raw.githubusercontent.com/GameServerManagers/LinuxGSM/${TAG}/lgsm/data/serverlist.csv`
    ) {
      return new Response(SERVERLIST);
    }
    if (url === "https://ghcr.io/token?scope=repository:gameservermanagers/gameserver:pull") {
      return Response.json({ token: TOKEN });
    }
    if (url.startsWith("https://ghcr.io/v2/gameservermanagers/gameserver/manifests/")) {
      return new Response(options.body ?? INDEX, {
        headers: {
          "content-type": options.contentType ?? "application/vnd.oci.image.index.v1+json",
          "docker-content-digest": options.digest ?? INDEX_DIGEST,
        },
      });
    }
    return new Response("not found", { status: 404 });
  };
  return Object.assign(fetch, { calls });
}

/** The generated catalog, run through the catalog's own checks. */
function checked(files: ReadonlyMap<string, string>) {
  const tree = new Map<string, Uint8Array>([
    ["catalog.yaml", new TextEncoder().encode("schemaVersion: 1\n")],
  ]);
  for (const [path, text] of files) tree.set(path, new TextEncoder().encode(text));
  const result = validateCatalog(tree);
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  return result.templates;
}

describe("readTag", () => {
  it("reads the release tag LINUXGSM.md names", () => {
    expect(readTag("# LinuxGSM\n\nTag: `v26.6.0`\n")).toBe("v26.6.0");
  });

  it("refuses a file without a tag", () => {
    expect(() => readTag("# LinuxGSM\n")).toThrow(/names no LinuxGSM release tag/);
  });
});

describe("parseServerList", () => {
  it("reads each row by shortname", () => {
    expect(parseServerList(SERVERLIST).get("tg")).toEqual({
      shortname: "tg",
      gameservername: "tgserver",
      gamename: "Test Game",
      os: "ubuntu-26.04",
    });
  });

  it("refuses a list with other columns", () => {
    expect(() => parseServerList("shortname,name\ntg,Test\n")).toThrow(/columns/);
  });

  it("refuses a row without four fields", () => {
    expect(() => parseServerList("shortname,gameservername,gamename,os\ntg,tgserver\n")).toThrow(
      /line 2/,
    );
  });
});

describe("readImageIndex", () => {
  it("reads the index digest and its platforms with an anonymous token", async () => {
    const fetch = fakeFetch();
    const token = await registryToken(fetch);
    expect(await readImageIndex(fetch, token, "tg")).toEqual({
      digest: INDEX_DIGEST,
      platforms: ["linux/amd64"],
    });
    expect(fetch.calls[1]).toMatchObject({
      url: "https://ghcr.io/v2/gameservermanagers/gameserver/manifests/tg",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Accept: expect.stringContaining("application/vnd.oci.image.index.v1+json"),
      },
    });
  });

  it("refuses a single image's manifest: it pins an index only", async () => {
    const fetch = fakeFetch({ contentType: "application/vnd.oci.image.manifest.v1+json" });
    await expect(readImageIndex(fetch, TOKEN, "tg")).rejects.toThrow(/not an image index/);
  });

  it("refuses an index whose bytes don't match the digest the registry names", async () => {
    const fetch = fakeFetch({ digest: `sha256:${"0".repeat(64)}` });
    await expect(readImageIndex(fetch, TOKEN, "tg")).rejects.toThrow(/doesn't match/);
  });
});

describe("OverlaySchema", () => {
  it("takes the test overlay", () => {
    expect(OverlaySchema.safeParse(overlay()).success).toBe(true);
  });

  it("refuses a fact that cites a source the overlay doesn't list", () => {
    const result = OverlaySchema.safeParse(overlay({ diskGb: { value: 5, source: ["nowhere"] } }));
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      "cites `nowhere`, which `sources` doesn't list",
    );
  });

  it("refuses a source no fact cites", () => {
    const sources = {
      ...(overlay().sources as object),
      spare: { url: "https://game.example.com/x", says: "Nothing used." },
    };
    const result = OverlaySchema.safeParse(overlay({ sources }));
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      "is cited by no fact; remove it",
    );
  });

  it("refuses a config path outside /data", () => {
    const result = OverlaySchema.safeParse(
      overlay({ editableConfigs: [{ path: "../etc/passwd", source: ["guide"] }] }),
    );
    expect(result.success).toBe(false);
  });

  it("takes no editable configs: a game whose every config holds a password or is Bash", () => {
    expect(OverlaySchema.safeParse(overlay({ editableConfigs: [] })).success).toBe(true);
  });

  it("refuses LinuxGSM's own config as an editable config: its .cfg files are sourced as Bash", () => {
    for (const path of [
      "config-lgsm/vhserver/vhserver.cfg",
      "config-lgsm/vhserver/common.cfg",
      "lgsm/config-default/config-lgsm/vhserver/_default.cfg",
      "lgsm/data/notes.txt",
      "serverfiles/lgsm/config-lgsm/vhserver/vhserver.cfg",
      "serverfiles/config-lgsm/vhserver/vhserver.cfg",
    ]) {
      const result = OverlaySchema.safeParse(
        overlay({ editableConfigs: [{ path, source: ["guide"] }] }),
      );
      expect(result.success, path).toBe(false);
      expect(result.error?.issues.map((issue) => issue.message).join("\n"), path).toMatch(
        /LinuxGSM's own config/,
      );
    }
    for (const path of ["serverfiles/game/csgo/cfg/cs2server.cfg", "serverfiles/server.cfg"]) {
      const result = OverlaySchema.safeParse(
        overlay({ editableConfigs: [{ path, source: ["guide"] }] }),
      );
      expect(result.success, path).toBe(true);
    }
  });

  it("refuses a file the game runs as code as an editable config", () => {
    for (const path of [
      "Zomboid/Server/pzserver_SandboxVars.lua",
      "serverfiles/start.sh",
      "serverfiles/config.js",
      "serverfiles/settings.py",
      "serverfiles/plugin.rb",
      "serverfiles/SETTINGS.LUA",
    ]) {
      const result = OverlaySchema.safeParse(
        overlay({ editableConfigs: [{ path, source: ["guide"] }] }),
      );
      expect(result.success, path).toBe(false);
      expect(result.error?.issues.map((issue) => issue.message).join("\n"), path).toMatch(
        /runs as code/,
      );
    }
    for (const path of [
      "serverfiles/lua.ini",
      "serverfiles/game.json",
      "serverfiles/notes.shtml",
    ]) {
      const result = OverlaySchema.safeParse(
        overlay({ editableConfigs: [{ path, source: ["guide"] }] }),
      );
      expect(result.success, path).toBe(true);
    }
  });

  it("takes no mod folders by default", () => {
    expect(OverlaySchema.parse(overlay()).modFolders).toEqual([]);
  });

  it("takes mod folders that are relative paths under /data", () => {
    for (const path of [
      "mods",
      "BepInEx/plugins",
      "serverfiles/game/csgo/addons/counterstrikesharp/plugins",
      "a_b/c-d.e",
      "_x/y.z",
    ]) {
      const result = OverlaySchema.safeParse(
        overlay({ modFolders: [{ path, source: ["guide"] }] }),
      );
      expect(result.success, path).toBe(true);
    }
  });

  it("refuses a mod folder outside /data, hidden, or not a plain relative path", () => {
    for (const path of [
      "",
      "/data/mods",
      "mods/",
      "a//b",
      ".",
      "..",
      "../mods",
      "serverfiles/../mods",
      "./mods",
      ".config/mods",
      "serverfiles/.hidden",
      "mods\\plugins",
      "mods plugins",
      "a/b/c/d/e/f/g/h/i",
      "x".repeat(65),
      Array.from({ length: 4 }, () => "x".repeat(60)).join("/"),
    ]) {
      const result = OverlaySchema.safeParse(
        overlay({ modFolders: [{ path, source: ["guide"] }] }),
      );
      expect(result.success, path).toBe(false);
    }
  });

  it("refuses a mod folder listed twice, one without a source, or more than 16", () => {
    const twice = OverlaySchema.safeParse(
      overlay({
        modFolders: [
          { path: "mods", source: ["guide"] },
          { path: "mods", source: ["guide"] },
        ],
      }),
    );
    expect(twice.error?.issues.map((issue) => issue.message)).toContain("lists `mods` twice");
    const uncited = OverlaySchema.safeParse(
      overlay({ modFolders: [{ path: "mods", source: [] }] }),
    );
    expect(uncited.success).toBe(false);
    const many = Array.from({ length: 17 }, (_, i) => ({ path: `mods${i}`, source: ["guide"] }));
    expect(OverlaySchema.safeParse(overlay({ modFolders: many })).success).toBe(false);
  });

  it("refuses a mod folder that cites a source the overlay doesn't list", () => {
    const result = OverlaySchema.safeParse(
      overlay({ modFolders: [{ path: "mods", source: ["nowhere"] }] }),
    );
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      "cites `nowhere`, which `sources` doesn't list",
    );
  });

  it("needs the query port of a game that answers A2S, and takes none from one that doesn't", () => {
    const messages = (value: Record<string, unknown>) =>
      OverlaySchema.safeParse(value).error?.issues.map((issue) => [issue.path, issue.message]);
    expect(messages(overlayWithout("queryPort"))).toEqual([
      [
        ["queryPort"],
        "is needed: the server answers Steam's A2S queries (`a2sQueryProtection`), so name the UDP port the game agent asks for its player count",
      ],
    ]);
    const silent = { a2sQueryProtection: { value: false, source: ["guide"] } };
    expect(messages(overlay(silent))).toEqual([
      [
        ["queryPort"],
        "is only for a server that answers Steam's A2S queries (`a2sQueryProtection`)",
      ],
    ]);
    expect(OverlaySchema.safeParse(overlayWithout("queryPort", silent)).success).toBe(true);
  });

  it("takes a verified protocol only from a source other than LinuxGSM's", () => {
    const hint = (url: string) => ({
      sources: { ...(overlay().sources as object), lgsm: { url, says: "querytype." } },
    });
    for (const url of [
      "https://github.com/GameServerManagers/LinuxGSM/blob/v26.6.0/x.cfg",
      "https://raw.githubusercontent.com/GameServerManagers/LinuxGSM/v26.6.0/x.cfg",
      "https://docs.linuxgsm.com/game-servers/tg",
      "https://linuxgsm.com/servers/tgserver/",
      "https://linuxgsm.com",
    ]) {
      const claimed = OverlaySchema.safeParse(
        overlay({ ...hint(url), queryPort: { port: 7777, protocol: "a2s", source: ["lgsm"] } }),
      );
      expect(claimed.error?.issues.map((issue) => issue.path)).toEqual([["queryPort", "protocol"]]);
    }
    const parsed = (changes: Record<string, unknown>) => OverlaySchema.parse(overlay(changes));
    const lgsm = hint("https://docs.linuxgsm.com/game-servers/tg");
    expect(queryFact(parsed({}))).toBeUndefined();
    expect(
      queryFact(parsed({ queryPort: { port: 7777, protocol: "a2s", source: ["guide"] } })),
    ).toEqual({ protocol: "a2s", port: 7777 });
    const not = (source: string[]) =>
      queryFact(
        OverlaySchema.parse(
          overlayWithout("queryPort", {
            ...(source.includes("lgsm") && lgsm),
            a2sQueryProtection: { value: false, source },
          }),
        ),
      );
    expect(not(["guide", "lgsm"])).toBe(false);
    expect(not(["lgsm"])).toBeUndefined();
  });

  it("takes a verified game without a default port, which has no agent setting for one", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays: new Map([
        [
          "overlays/games/tg.yaml",
          stringify(overlay({ queryPort: { protocol: "a2s", source: ["guide"] } })),
        ],
      ]),
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const [entry] = checked(files);
    expect(entry?.template.extensions?.gamesrv?.query).toEqual({ protocol: "a2s" });
    expect((entry?.template.settings ?? []).map((setting) => setting.env)).not.toContain(
      "GAMESRV_QUERY_PORT",
    );
    expect(OverlaySchema.safeParse(overlay({ queryPort: { source: ["guide"] } })).success).toBe(
      false,
    );
  });

  it("refuses a query port its ports list over TCP only, or that cites no listed source", () => {
    const tcp = {
      ports: [
        { port: 7777, protocol: "tcp", purpose: "Game traffic from players.", source: ["guide"] },
      ],
    };
    expect(
      OverlaySchema.safeParse(overlay(tcp)).error?.issues.map((issue) => issue.message),
    ).toEqual(["is in `ports` over TCP only: Steam's A2S queries go over UDP"]);
    // A query port players don't reach stays out of `ports`, so it is never published.
    const unpublished = overlay({ queryPort: { port: 7778, source: ["guide"] } });
    expect(OverlaySchema.safeParse(unpublished).success).toBe(true);
    const uncited = OverlaySchema.safeParse(
      overlay({ queryPort: { port: 7777, source: ["nowhere"] } }),
    );
    expect(uncited.error?.issues.map((issue) => issue.message)).toContain(
      "cites `nowhere`, which `sources` doesn't list",
    );
  });

  it("refuses a label the generator uses itself", () => {
    const sources = {
      ...(overlay().sources as object),
      registry: { url: "https://a.example.com", says: "x" },
    };
    const result = OverlaySchema.safeParse(overlay({ sources }));
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      "is a label the generator uses itself; choose another",
    );
  });
});

describe("generateGames", () => {
  const overlays = new Map([["overlays/games/tg.yaml", stringify(overlay())]]);

  it("writes a template only for the games with an overlay", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays,
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    expect([...files.keys()].sort()).toEqual([
      "templates/game-tg/files/Dockerfile",
      "templates/game-tg/files/gamesrv-mods.sh",
      "templates/game-tg/files/opscrew-game-agent.mjs",
      "templates/game-tg/files/opscrew-game-entrypoint.sh",
      "templates/game-tg/sample-inputs.yaml",
      "templates/game-tg/template.yaml",
    ]);
  });

  it("fails when LinuxGSM's list has a game whose console nobody classified", async () => {
    const refresh = (games: Record<string, { profile: string }>, linuxgsm = TAG) =>
      generateGames({
        tag: TAG,
        overlays,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
        gameConsoles: { linuxgsm, games },
      });
    const profile = { profile: "not-checked" };
    await expect(refresh({ tg: profile })).rejects.toThrow(
      /catalog\/game-consoles\.yaml: games: doesn't classify `og` \(Other Game\)/,
    );
    await expect(refresh({ tg: profile, og: profile, gone: profile })).rejects.toThrow(
      /games\.gone: isn't in LinuxGSM v26\.6\.0's game list/,
    );
    await expect(refresh({ tg: profile, og: profile }, "v26.5.0")).rejects.toThrow(
      /covers LinuxGSM v26\.5\.0/,
    );
    expect((await refresh({ tg: profile, og: profile })).size).toBeGreaterThan(0);
  });

  it("fails when nobody described a generated game's settings, or said why it has none", async () => {
    const generated = (templates: Record<string, { reason: string; source: string[] }>) =>
      generateGames({
        tag: TAG,
        overlays,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
        gameSettings: { templates },
      });
    await expect(generated({})).rejects.toThrow(
      /catalog\/game-settings\.yaml: templates: doesn't have `game-tg`/,
    );
    const none = { reason: "The game has no settings file.", source: ["page"] };
    expect((await generated({ "game-tg": none })).size).toBeGreaterThan(0);
  });

  it("takes a list whose every game is classified, whatever the profile", () => {
    const games = parseServerList(SERVERLIST);
    const profile = { profile: "any" };
    expect(
      unclassifiedGames(games, TAG, { linuxgsm: TAG, games: { tg: profile, og: profile } }),
    ).toEqual([]);
  });

  it("fetches nothing without an overlay", async () => {
    const fetch = fakeFetch();
    expect(
      (
        await generateGames({
          tag: TAG,
          overlays: new Map(),
          fetch,
          entrypoint: ENTRYPOINT,
          agent: AGENT,
        })
      ).size,
    ).toBe(0);
    expect(fetch.calls).toEqual([]);
  });

  it("says at the top that the template is generated, from which overlay and tag", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays,
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const text = files.get("templates/game-tg/template.yaml") ?? "";
    expect(text.split("\n")[0]).toMatch(/^# Generated by `pnpm games:generate`/);
    expect(text.slice(0, 400)).toContain("overlays/games/tg.yaml");
    expect(text.slice(0, 400)).toContain(`LinuxGSM ${TAG}`);
    expect(files.get("templates/game-tg/files/Dockerfile")).toMatch(/^# Generated by/);
  });

  it("offers no game whose overlay says nobody can deploy it yet", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays: new Map([["overlays/games/tg.yaml", stringify(overlay({ offered: false }))]]),
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const [entry] = checked(files);
    expect(entry?.template.stage).toBe("example");
  });

  it("writes a template the catalog validates, generates and the core check takes", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays,
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const [entry] = checked(files);
    if (entry === undefined) throw new Error("the generated template is in the catalog");
    const template = entry.template;
    expect(template).toMatchObject({
      id: "game-tg",
      name: "Test Game",
      category: "game",
      stage: "available",
      version: TAG,
      upstream: { licence: "LicenseRef-Test-Game-EULA AND MIT" },
      images: {
        app: { repository: IMAGE_REPOSITORY, tag: "tg", digest: INDEX_DIGEST },
        node: NODE_IMAGE,
      },
      workdir: "/",
      targets: ["server"],
      storage: [{ path: "/data", purpose: expect.stringContaining("`serverfiles/saves`") }],
      ports: [{ port: 7777, protocol: "udp", purpose: "Game traffic from players." }],
      resources: { memoryMb: { minimum: 1024, recommended: 2048 }, diskGb: 5 },
    });
    expect(template.web).toBeUndefined();
    expect(template.actions).toEqual([
      "deploy",
      "upgrade",
      "logs",
      "restore",
      "destroy",
      ...GAME_ACTIONS.map((action) => `gamesrv.${action}`),
    ]);
    expect(template.extensions?.gamesrv).toEqual({
      gameId: "tg",
      engine: "linuxgsm",
      linuxgsmCode: "tgserver",
      rconSupported: false,
      srvSupported: false,
      a2sQueryProtection: true,
      editableConfigs: ["serverfiles/server.cfg"],
      modFolders: [],
      allowedActions: [...GAME_ACTIONS],
    });

    const result = generate(template, entry.files, entry.sampleInputs, { commit: "0".repeat(40) });
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.generation.variables).toEqual({
      UPDATE_CHECK: "0",
      UPDATE_ON_START: "false",
      ...AGENT_VARIABLES,
    });
    expect(declaredApp(result.generation.declared).storage).toEqual({ files: { dir: "data" } });
    expect(result.generation.blockers.map((blocker) => blocker.code)).toEqual(["G3", "G8"]);
    expect(coreCheck(result.generation.declared)).toEqual({ ok: true });
  });

  it("keeps LinuxGSM's own updates off: the settings take no other value", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays,
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const template = parse(files.get("templates/game-tg/template.yaml") ?? "");
    expect(template.settings.slice(0, 2)).toEqual([
      expect.objectContaining({ env: "UPDATE_CHECK", type: "enum", values: ["0"], default: "0" }),
      expect.objectContaining({
        env: "UPDATE_ON_START",
        type: "enum",
        values: ["false"],
        default: "false",
      }),
    ]);
  });

  it("starts the game through the shared entrypoint, copied as it is and owned by root, as the CMD", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays,
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    expect(files.get("templates/game-tg/files/opscrew-game-entrypoint.sh")).toBe(ENTRYPOINT);
    const lines = (files.get("templates/game-tg/files/Dockerfile") ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      "FROM {{image:app}}",
      ...AGENT_LINES,
      "COPY --chown=root:root --chmod=0755 opscrew-game-entrypoint.sh /usr/local/bin/",
      ...BASH_ENV_LINES,
      MODS_COPY,
      "ENTRYPOINT []",
      'CMD ["/usr/local/bin/opscrew-game-entrypoint.sh"]',
      "WORKDIR /",
    ]);
  });

  it("says when the index has no arm64 image", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays,
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    expect(files.get("templates/game-tg/template.yaml")).toContain("doesn't run on arm64 servers");
  });

  it("cites the overlay's sources by label", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays,
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const text = files.get("templates/game-tg/template.yaml") ?? "";
    expect(text).toContain("# [guide] https://game.example.com/server");
    expect(text).toMatch(/# \[sizes\][^\n]*\n\s*diskGb: 5/);
  });

  it("names LinuxGSM's console in the declared app from core 0.2.15, citing the core's change", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays,
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const text = files.get("templates/game-tg/template.yaml") ?? "";
    expect(text).toContain(
      "# [core-console] https://github.com/opscrew-hub/opscrew/blob/97485c95077af6b3e2b9d81dc89bce53358b1fe7/docs/adr/0043-game-server-standing-approval.md",
    );
    const unwrapped = text.replace(/\n\s*#\s+/g, " ");
    expect(unwrapped).toContain(
      '"A declared console wins." "When the declared settings set `game.console`, it replaces `gameServer.agent.console` in `opscrew/plan.yaml`."',
    );
    expect(text.replace(/\n\s*# /g, " ")).toMatch(
      / \[core-console\][^\n]*\ngame:\n {2}console: linuxgsm\n/,
    );
    const [entry] = checked(files);
    if (entry === undefined) throw new Error("the generated template is in the catalog");
    expect(entry.template.game).toEqual({ console: "linuxgsm" });
    const result = generate(entry.template, entry.files, entry.sampleInputs, {
      commit: "0".repeat(40),
      coreVersion: NEXT_CORE,
    });
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(declaredApp(result.generation.declared).game).toEqual({ console: "linuxgsm" });
    expect(coreCheck(result.generation.declared, NEXT_CORE)).toEqual({ ok: true });
  });

  it("sends commands over RCON where the overlay says so, from core 0.2.18", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays: new Map([
        [
          "overlays/games/tg.yaml",
          stringify(
            overlay({
              rconSupported: { value: true, source: ["guide"] },
              rconCommands: { port: 27015, source: ["guide"] },
            }),
          ),
        ],
      ]),
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const text = files.get("templates/game-tg/template.yaml") ?? "";
    expect(text).toContain(
      "# [core-answers] https://github.com/opscrew-hub/opscrew/blob/dcd800607228ef4b5717bd7261f9e69c4ffe6e83/docs/guide/game-server-agent.md",
    );
    // LinuxGSM's own scripts, such as its scheduled monitor, get the container's variables.
    expect(files.get("templates/game-tg/files/Dockerfile")).toContain(
      "\nRUN echo 'unset GAMESRV_AGENT_TOKEN RCON_PASSWORD' > /usr/local/lib/opscrew-bash-env.sh\n",
    );
    const [entry] = checked(files);
    if (entry === undefined) throw new Error("the generated template is in the catalog");
    const rcon = { port: 27015, passwordVar: "RCON_PASSWORD", commands: true };
    expect(entry.template.game).toEqual({ console: "linuxgsm", rcon });
    const at = (coreVersion: "0.2.17" | "0.2.18") => {
      const result = generate(entry.template, entry.files, entry.sampleInputs, {
        commit: "0".repeat(40),
        coreVersion,
      });
      if (!result.ok) throw new Error(JSON.stringify(result.problems));
      expect(coreCheck(result.generation.declared, coreVersion)).toEqual({ ok: true });
      return declaredApp(result.generation.declared).game;
    };
    expect(at("0.2.18")).toEqual({ console: "linuxgsm", rcon });
    expect(at("0.2.17")).toEqual({ console: "linuxgsm" });
  });

  it("refuses commands over RCON for a game without it, or on a port it publishes", () => {
    const rconCommands = { port: 27015, source: ["guide"] };
    const messages = (changes: Record<string, unknown>) =>
      OverlaySchema.safeParse(overlay({ rconCommands, ...changes })).error?.issues.map(
        (issue) => `${issue.path.join(".")}: ${issue.message}`,
      );
    expect(messages({})).toEqual([expect.stringMatching(/^rconCommands: is only for a server/)]);
    expect(
      messages({
        rconSupported: { value: true, source: ["guide"] },
        ports: [{ port: 27015, protocol: "tcp", purpose: "RCON.", source: ["guide"] }],
      }),
    ).toEqual([expect.stringMatching(/^rconCommands\.port: .*would publish RCON/)]);
  });

  it("takes another protocol, and a generated secret as the password", () => {
    const messages = (rcon: object, changes: Record<string, unknown> = {}) =>
      OverlaySchema.safeParse(
        overlay({
          rconSupported: { value: true, source: ["guide"] },
          ports: [
            { port: 7777, protocol: "tcp", purpose: "Game information.", source: ["guide"] },
            { port: 7777, protocol: "udp", purpose: "Game traffic.", source: ["guide"] },
          ],
          secrets: [
            {
              key: "admin-password",
              label: "Admin password",
              env: "ADMIN_PASSWORD",
              generated: true,
              source: ["guide"],
            },
            { key: "license-key", label: "License key", env: "LICENSE_KEY", source: ["guide"] },
          ],
          rconCommands: { port: 27015, source: ["guide"], ...rcon },
          ...changes,
        }),
      ).error?.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    expect(messages({ protocol: "webrcon", passwordVar: "ADMIN_PASSWORD" })).toBeUndefined();
    expect(messages({ protocol: "fivem", port: 7777 })).toBeUndefined();
    // Telnet isn't RCON.
    const without = { rconSupported: { value: false, source: ["guide"] } };
    expect(messages({ protocol: "telnet" }, without)).toBeUndefined();

    const port = [expect.stringMatching(/^rconCommands\.port: must be the game's own UDP port/)];
    expect(messages({ protocol: "fivem" })).toEqual(port);
    const variable = [expect.stringMatching(/^rconCommands\.passwordVar: must be the variable/)];
    expect(messages({ passwordVar: "LICENSE_KEY" })).toEqual(variable);
    expect(messages({ passwordVar: "OTHER" })).toEqual(variable);
    expect(messages({ protocol: "fivem", port: 7777, passwordVar: "ADMIN_PASSWORD" })).toEqual(
      variable,
    );
  });

  it("has a deploy wait for the game, as long as its download needs, and says why", async () => {
    const at = async (gb: number) => {
      const text = stringify(overlay({ downloadGb: { value: gb, source: ["guide"] } }));
      const files = await generateGames({
        tag: TAG,
        overlays: new Map([["overlays/games/tg.yaml", text]]),
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const [entry] = checked(files);
      return {
        check: entry?.template.healthCheck,
        said: (files.get("templates/game-tg/template.yaml") ?? "").replace(/\n\s*#\s+/g, " "),
      };
    };
    const small = await at(2);
    expect(small.check).toEqual({ kind: "linuxgsm", installSeconds: 1800 });
    expect(small.said).toContain("The first install downloads 2 GB ([guide])");
    expect(small.said).not.toContain("the download alone takes");
    const large = await at(60);
    expect(large.check).toEqual({ kind: "linuxgsm", installSeconds: 7200 });
    expect(large.said).toContain("At that speed the download alone takes 80 minutes");
  });

  it("waits three times the download at 100 Mbit/s and 15 minutes, from 30 minutes to 120", () => {
    expect([0.1, 3.75, 3.8, 10, 18.75, 26.25, 60].map(installSecondsFor)).toEqual([
      1800, 1800, 2100, 3300, 5400, 7200, 7200,
    ]);
    expect(OverlaySchema.safeParse(overlayWithout("downloadGb")).success).toBe(false);
  });

  it("refuses an overlay source labelled `core-console`: the generator's own", () => {
    const sources = {
      ...(overlay().sources as object),
      "core-console": { url: "https://a.example.com", says: "x" },
    };
    const result = OverlaySchema.safeParse(overlay({ sources }));
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      "is a label the generator uses itself; choose another",
    );
  });

  it("writes the overlay's mod folders into the gamesrv block, citing their sources", async () => {
    const modded = new Map([
      [
        "overlays/games/tg.yaml",
        stringify(
          overlay({
            modFolders: [
              { path: "serverfiles/mods", source: ["guide"] },
              { path: "serverfiles/plugins", source: ["guide", "sizes"] },
            ],
          }),
        ),
      ],
    ]);
    const files = await generateGames({
      tag: TAG,
      overlays: modded,
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const [entry] = checked(files);
    expect(entry?.template.extensions?.gamesrv).toMatchObject({
      modFolders: ["serverfiles/mods", "serverfiles/plugins"],
    });
    expect(files.get("templates/game-tg/template.yaml")).toMatch(
      /`serverfiles\/plugins` \[guide\], \[sizes\]\.\n\s*modFolders:/,
    );
  });

  it("writes an empty editable configs list, saying the notes tell why", async () => {
    const bare = new Map([["overlays/games/tg.yaml", stringify(overlay({ editableConfigs: [] }))]]);
    const files = await generateGames({
      tag: TAG,
      overlays: bare,
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const [entry] = checked(files);
    expect(entry?.template.extensions?.gamesrv).toMatchObject({ editableConfigs: [] });
    expect(files.get("templates/game-tg/template.yaml")).toMatch(
      /# None: the overlay names no config file the dashboard may edit; its notes say why\.\n\s*editableConfigs: \[\]/,
    );
  });

  describe("the game agent", () => {
    it("is copied as it is and runs as the worker `agent`, publishing no port", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      expect(files.get("templates/game-tg/files/opscrew-game-agent.mjs")).toBe(AGENT);
      const [entry] = checked(files);
      if (entry === undefined) throw new Error("the generated template is in the catalog");
      expect(entry.template.workers).toEqual([
        { name: "agent", command: AGENT_COMMAND, memoryMb: 128 },
      ]);
      expect(AGENT_COMMAND).toBe(
        "/opt/opscrew-game-agent/node /opt/opscrew-game-agent/opscrew-game-agent.mjs",
      );
      expect(entry.template.ports).toEqual([
        { port: 7777, protocol: "udp", purpose: "Game traffic from players." },
      ]);
      const result = generate(entry.template, entry.files, entry.sampleInputs, {
        commit: "0".repeat(40),
      });
      if (!result.ok) throw new Error(JSON.stringify(result.problems));
      expect(declaredApp(result.generation.declared).processes.workers).toEqual([
        { name: "agent", command: AGENT_COMMAND, memoryMb: 128 },
      ]);
    });

    it("declares its settings, fixing the data folder, instance and query port", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const [entry] = checked(files);
      if (entry === undefined) throw new Error("the generated template is in the catalog");
      expect(entry.template.settings?.slice(2)).toEqual([
        expect.objectContaining({ env: "GAMESRV_URL", type: "string", required: true }),
        expect.objectContaining({ env: "GAMESRV_SERVER_ID", type: "string", required: true }),
        expect.objectContaining({
          env: "GAMESRV_DATA_DIR",
          type: "enum",
          values: ["/data"],
          default: "/data",
        }),
        expect.objectContaining({
          env: "GAMESRV_INSTANCE",
          type: "enum",
          values: ["tgserver"],
          default: "tgserver",
        }),
        expect.objectContaining({
          env: "GAMESRV_QUERY_PORT",
          type: "enum",
          values: ["7777"],
          default: "7777",
        }),
      ]);
      expect(entry.sampleInputs.settings).toEqual(SAMPLE_AGENT_SETTINGS);
    });

    it("has no query port setting for a game that doesn't answer A2S", async () => {
      const quiet = new Map([
        [
          "overlays/games/tg.yaml",
          stringify(
            overlayWithout("queryPort", {
              a2sQueryProtection: { value: false, source: ["guide"] },
            }),
          ),
        ],
      ]);
      const files = await generateGames({
        tag: TAG,
        overlays: quiet,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const [entry] = checked(files);
      if (entry === undefined) throw new Error("the generated template is in the catalog");
      expect((entry.template.settings ?? []).map((setting) => setting.env)).not.toContain(
        "GAMESRV_QUERY_PORT",
      );
      const result = generate(entry.template, entry.files, entry.sampleInputs, {
        commit: "0".repeat(40),
      });
      if (!result.ok) throw new Error(JSON.stringify(result.problems));
      const { GAMESRV_QUERY_PORT: _, ...rest } = AGENT_VARIABLES;
      expect(result.generation.variables).toEqual({
        UPDATE_CHECK: "0",
        UPDATE_ON_START: "false",
        ...rest,
      });
    });

    it("gets its token from the vault: declared as a secret, never a value", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const [entry] = checked(files);
      if (entry === undefined) throw new Error("the generated template is in the catalog");
      expect(entry.template.secrets).toEqual([AGENT_TOKEN]);
      const result = generate(entry.template, entry.files, entry.sampleInputs, {
        commit: "0".repeat(40),
      });
      if (!result.ok) throw new Error(JSON.stringify(result.problems));
      expect(declaredApp(result.generation.declared).app.env).toContainEqual({
        name: "GAMESRV_AGENT_TOKEN",
        secret: true,
      });
      expect(result.generation.variables).not.toHaveProperty("GAMESRV_AGENT_TOKEN");
      expect(result.generation.agentSecrets).toEqual([
        { env: "GAMESRV_AGENT_TOKEN", module: "gamesrv" },
      ]);
      expect(result.generation.generatedSecrets).toEqual([]);
      expect(files.get("templates/game-tg/sample-inputs.yaml")).not.toContain("agent-token");
      expect(
        (files.get("templates/game-tg/template.yaml") ?? "").replace(/\n\s*# /g, " "),
      ).toContain("the member's browser makes a token of the project's agents for GameSrv");
    });

    it("says GameSrv fills in the agent's address and server id", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      // The comment above the address's setting, its wrapped lines joined.
      const text = (files.get("templates/game-tg/template.yaml") ?? "").replace(/\n\s*# /g, " ");
      expect(text).toMatch(
        /GameSrv fills in both when a member creates the game server in its tab\.\n\s*- key: agent-gamesrv-url/,
      );
    });
  });

  describe("a game whose terms the operator must accept", () => {
    const eula = {
      url: "https://game.example.com/terms",
      label: "The server operator accepts Test Game's terms",
      source: ["terms"],
    };
    const withEula = new Map([["overlays/games/tg.yaml", stringify(overlay({ eula }))]]);

    it("asks the member for the acceptance: a required setting with no default", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays: withEula,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const template = parse(files.get("templates/game-tg/template.yaml") ?? "");
      const setting = template.settings.find((s: { key: string }) => s.key === "eula");
      expect(setting).toEqual({
        key: "eula",
        label: "The server operator accepts Test Game's terms (https://game.example.com/terms)",
        env: "EULA",
        type: "enum",
        values: ["true"],
        required: true,
      });
      expect(files.get("templates/game-tg/template.yaml")).toContain("[terms]: the terms the");
    });

    it("won't generate until the member accepts; the sample inputs accept", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays: withEula,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const [entry] = checked(files);
      if (entry === undefined) throw new Error("the generated template is in the catalog");
      expect(entry.sampleInputs.settings).toEqual({ eula: "true", ...SAMPLE_AGENT_SETTINGS });
      const accepted = generate(entry.template, entry.files, entry.sampleInputs, {
        commit: "0".repeat(40),
      });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.problems));
      expect(accepted.generation.variables).toEqual({
        UPDATE_CHECK: "0",
        UPDATE_ON_START: "false",
        EULA: "true",
        ...AGENT_VARIABLES,
      });
      const silent = generate(
        entry.template,
        entry.files,
        { settings: {} },
        {
          commit: "0".repeat(40),
        },
      );
      expect(silent.ok).toBe(false);
      const declined = generate(
        entry.template,
        entry.files,
        { settings: { eula: "false" } },
        {
          commit: "0".repeat(40),
        },
      );
      expect(declined.ok).toBe(false);
    });

    it("refuses terms that cite a source the overlay doesn't list", () => {
      const result = OverlaySchema.safeParse(overlay({ eula: { ...eula, source: ["nowhere"] } }));
      expect(result.error?.issues.map((issue) => issue.message)).toContain(
        "cites `nowhere`, which `sources` doesn't list",
      );
    });
  });

  describe("a game with a secret the member gives", () => {
    const secret = {
      key: "license-key",
      label: "Test Game's server license key",
      env: "TG_LICENSE_KEY",
      source: ["guide"],
    };
    const withSecret = new Map([
      ["overlays/games/tg.yaml", stringify(overlay({ secrets: [secret] }))],
    ]);

    it("declares it as a reference the vault fills, cited, never a value", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays: withSecret,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const text = files.get("templates/game-tg/template.yaml") ?? "";
      expect(parse(text).secrets).toEqual([
        {
          key: "license-key",
          label: "Test Game's server license key",
          env: "TG_LICENSE_KEY",
          source: "user",
        },
        AGENT_TOKEN,
      ]);
      expect(text).toContain("[guide]: the member gives it; the vault fills TG_LICENSE_KEY");
      expect(files.get("templates/game-tg/sample-inputs.yaml")).not.toContain("license");
    });

    it("declares one OpsCrew generates as generated", async () => {
      const made = { ...secret, key: "admin-password", env: "TG_ADMIN_PASSWORD", generated: true };
      const files = await generateGames({
        tag: TAG,
        overlays: new Map([["overlays/games/tg.yaml", stringify(overlay({ secrets: [made] }))]]),
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const text = files.get("templates/game-tg/template.yaml") ?? "";
      expect(parse(text).secrets[0]).toEqual({
        key: "admin-password",
        label: "Test Game's server license key",
        env: "TG_ADMIN_PASSWORD",
        source: "generated",
      });
      expect(text).toContain("[guide]: OpsCrew generates it; the vault fills TG_ADMIN_PASSWORD");
    });

    it("generates with the secret as the app's variable, with no value", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays: withSecret,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const [entry] = checked(files);
      if (entry === undefined) throw new Error("the generated template is in the catalog");
      const result = generate(entry.template, entry.files, entry.sampleInputs, {
        commit: "0".repeat(40),
      });
      if (!result.ok) throw new Error(JSON.stringify(result.problems));
      expect(declaredApp(result.generation.declared).app.env).toContainEqual({
        name: "TG_LICENSE_KEY",
        secret: true,
      });
      expect(result.generation.variables).not.toHaveProperty("TG_LICENSE_KEY");
      expect(coreCheck(result.generation.declared)).toEqual({ ok: true });
    });

    it("refuses a secret that cites a source the overlay doesn't list, or is listed twice", () => {
      const unknown = OverlaySchema.safeParse(
        overlay({ secrets: [{ ...secret, source: ["nowhere"] }] }),
      );
      expect(unknown.error?.issues.map((issue) => issue.message)).toContain(
        "cites `nowhere`, which `sources` doesn't list",
      );
      const twice = OverlaySchema.safeParse(
        overlay({ secrets: [secret, { ...secret, key: "other-key" }] }),
      );
      expect(twice.error?.issues.map((issue) => issue.message)).toEqual([
        "lists `TG_LICENSE_KEY` twice",
      ]);
    });
  });

  describe("the mod install script", () => {
    it("is a starter that installs and writes nothing, and says GameSrv replaces it", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const script = files.get("templates/game-tg/files/gamesrv-mods.sh") ?? "";
      expect(script).toBe(starterModsScript("tg"));
      expect(script.split("\n")[0]).toBe("#!/bin/sh");
      expect(script).toContain("GameSrv replaces this file");
      expect(script).toContain("opscrew/game/tg/mods.yaml");

      // Run as the image runs it: no output, no file written, success.
      const folder = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "starter-mods-"));
      try {
        writeFileSync(join(folder, "mods.sh"), script);
        const result = spawnSync(SH, ["mods.sh"], { cwd: folder, encoding: "utf8" });
        expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
        expect(readdirSync(folder)).toEqual(["mods.sh"]);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });

    it("is baked into the image, owned by root, outside /data", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const dockerfile = files.get("templates/game-tg/files/Dockerfile") ?? "";
      expect(dockerfile.split("\n")).toContain(MODS_COPY);
      const [entry] = checked(files);
      if (entry === undefined) throw new Error("the generated template is in the catalog");
      expect(entry.files["gamesrv-mods.sh"]).toBe(starterModsScript("tg"));
    });

    it("cites in the template's notes why it sits at the root and runs after the install", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      const text = files.get("templates/game-tg/template.yaml") ?? "";
      expect(text).toContain(
        "# [core-deploys] https://github.com/opscrew-hub/opscrew/blob/ebe17a77346e02369fd2e4e83410f421d8f58a83/docs/guide/when-deploys-run.md",
      );
      expect(text).toContain(
        "# [base-user] https://github.com/GameServerManagers/docker-linuxgsm/blob/4addc532d418f03e93b6620de1f17a069bb3a6ea/entrypoint-user.sh",
      );
      const note = text.slice(text.indexOf("# Note: Mods:"));
      expect(note.indexOf("[core-deploys]")).toBeGreaterThan(0);
      expect(note.indexOf("[base-user]")).toBeGreaterThan(0);
    });
  });

  describe("a game with a start step of its own", () => {
    const STEP =
      '#!/bin/sh\n# Test Game\'s start step.\nexec /usr/local/bin/opscrew-game-entrypoint.sh "$@"\n';

    it("copies the step, owned by root, and starts through it", async () => {
      const files = await generateGames({
        tag: TAG,
        overlays,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
        startSteps: new Map([["tg", STEP]]),
      });
      expect(files.get("templates/game-tg/files/opscrew-game-start-step.sh")).toBe(STEP);
      expect(files.get("templates/game-tg/files/opscrew-game-entrypoint.sh")).toBe(ENTRYPOINT);
      const dockerfile = files.get("templates/game-tg/files/Dockerfile") ?? "";
      expect(dockerfile.split("\n").filter((line) => line !== "" && !line.startsWith("#"))).toEqual(
        [
          "FROM {{image:app}}",
          ...AGENT_LINES,
          "COPY --chown=root:root --chmod=0755 opscrew-game-entrypoint.sh /usr/local/bin/",
          "COPY --chown=root:root --chmod=0755 opscrew-game-start-step.sh /usr/local/bin/",
          ...BASH_ENV_LINES,
          MODS_COPY,
          "ENTRYPOINT []",
          'CMD ["/usr/local/bin/opscrew-game-start-step.sh"]',
          "WORKDIR /",
        ],
      );
      expect(dockerfile).toContain("opscrew-game-start-step.sh, the game's own start step");
      const [entry] = checked(files);
      if (entry === undefined) throw new Error("the generated template is in the catalog");
      expect(entry.files["opscrew-game-start-step.sh"]).toBe(STEP);
    });

    it("starts the game process through the step when the overlay says so", async () => {
      const through = new Map([
        ["overlays/games/tg.yaml", stringify(overlay({ launchThroughStep: true }))],
      ]);
      const input = {
        tag: TAG,
        overlays: through,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      };
      const files = await generateGames({ ...input, startSteps: new Map([["tg", STEP]]) });
      expect(files.get("templates/game-tg/files/Dockerfile")).toContain(
        '\nENV preexecutable="/usr/local/bin/opscrew-game-start-step.sh --launch-game"\n',
      );
      await expect(generateGames(input)).rejects.toThrow(
        "overlays/games/tg.yaml: `launchThroughStep` needs the game's start step",
      );
    });

    it("gives FOWNER only to a game whose overlay says why its start step needs it", async () => {
      const fownerFor = "the step sets the mode of the game's settings file.";
      const files = async (
        facts: Record<string, unknown>,
        steps: [string, string][] = [["tg", STEP]],
      ) =>
        generateGames({
          tag: TAG,
          overlays: new Map([["overlays/games/tg.yaml", stringify(overlay(facts))]]),
          fetch: fakeFetch(),
          entrypoint: ENTRYPOINT,
          agent: AGENT,
          startSteps: new Map(steps),
        });
      const template = (made: Map<string, string>) =>
        made.get("templates/game-tg/template.yaml") ?? "";
      const given = template(await files({ fownerFor }));
      expect(parse(given).app.capAdd).toContain("FOWNER");
      expect(given.replace(/\n# /g, " ")).toContain(`\`FOWNER\`: ${fownerFor}`);
      expect(template(await files({}))).not.toContain("FOWNER");
      await expect(files({ fownerFor }, [])).rejects.toThrow(
        "overlays/games/tg.yaml: `fownerFor` needs the game's start step",
      );
    });

    it("asks for the overlay's choices as settings the start step reads", async () => {
      const choice = {
        key: "players",
        label: "Who can join: friends or all",
        env: "GAME_PLAYERS",
        values: ["friends", "all"],
        default: "friends",
      };
      const input = {
        tag: TAG,
        overlays: new Map([
          [
            "overlays/games/tg.yaml",
            stringify(overlay({ choices: [{ ...choice, source: ["guide"] }] })),
          ],
        ]),
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      };
      const files = await generateGames({ ...input, startSteps: new Map([["tg", STEP]]) });
      expect(parse(files.get("templates/game-tg/template.yaml") ?? "").settings).toContainEqual({
        ...choice,
        type: "enum",
        required: true,
      });
      await expect(generateGames(input)).rejects.toThrow(
        "overlays/games/tg.yaml: `choices` needs the game's start step",
      );
      const wrong = stringify(
        overlay({ choices: [{ ...choice, default: "none", source: ["guide"] }] }),
      );
      await expect(
        generateGames({
          ...input,
          overlays: new Map([["overlays/games/tg.yaml", wrong]]),
          startSteps: new Map([["tg", STEP]]),
        }),
      ).rejects.toThrow("must be one of `values`");
    });

    it("copies the overlay's upgrade note", async () => {
      const upgradeNote = "The admin password is now a setting of the project.";
      const files = await generateGames({
        tag: TAG,
        overlays: new Map([["overlays/games/tg.yaml", stringify(overlay({ upgradeNote }))]]),
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      });
      expect(parse(files.get("templates/game-tg/template.yaml") ?? "").upgradeNote).toBe(
        upgradeNote,
      );
    });

    it("refuses a start step for a game without an overlay", async () => {
      await expect(
        generateGames({
          tag: TAG,
          overlays,
          fetch: fakeFetch(),
          entrypoint: ENTRYPOINT,
          agent: AGENT,
          startSteps: new Map([["zz", STEP]]),
        }),
      ).rejects.toThrow(/scripts\/games\/start-steps\/zz.sh: no overlay names the game `zz`/);
    });
  });

  it("refuses an overlay for a game LinuxGSM's list doesn't have", async () => {
    const missing = new Map([["overlays/games/zz.yaml", stringify(overlay({ shortname: "zz" }))]]);
    await expect(
      generateGames({
        tag: TAG,
        overlays: missing,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      }),
    ).rejects.toThrow(/`zz` isn't in LinuxGSM v26.6.0's game list/);
  });

  it("refuses an overlay whose file isn't named after its shortname", async () => {
    const misnamed = new Map([["overlays/games/og.yaml", stringify(overlay())]]);
    await expect(
      generateGames({
        tag: TAG,
        overlays: misnamed,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      }),
    ).rejects.toThrow(/overlays\/games\/og.yaml: its shortname is `tg`/);
  });

  it("reports every problem in an overlay with its file", async () => {
    const bad = new Map([["overlays/games/tg.yaml", stringify(overlay({ ports: [] }))]]);
    await expect(
      generateGames({
        tag: TAG,
        overlays: bad,
        fetch: fakeFetch(),
        entrypoint: ENTRYPOINT,
        agent: AGENT,
      }),
    ).rejects.toThrow(/overlays\/games\/tg.yaml: ports:/);
  });
});

describe("the game's save and broadcast commands", () => {
  /** A test game whose guide names a save command, how long it takes, and a broadcast command. */
  const commands = {
    saveCommand: { command: "save", source: ["guide"] },
    saveSettleSeconds: { value: 30, source: ["guide"] },
    broadcastCommand: { command: 'say "{message}"', source: ["guide", "sizes"] },
  };
  const issues = (changes: Record<string, unknown>) =>
    OverlaySchema.safeParse(overlay(changes)).error?.issues ?? [];

  it("are optional in an overlay: none by default", () => {
    const parsed = OverlaySchema.parse(overlay());
    expect(parsed.saveCommand).toBeUndefined();
    expect(parsed.saveSettleSeconds).toBeUndefined();
    expect(parsed.broadcastCommand).toBeUndefined();
    expect(OverlaySchema.parse(overlay(commands))).toMatchObject(commands);
  });

  it("refuses a command that isn't one trimmed line of at most 120 printable characters", () => {
    const longest = `say ${"x".repeat(116)}`;
    expect(issues({ saveCommand: { command: longest, source: ["guide"] } })).toEqual([]);
    for (const command of ["", " ", " save", "save "]) {
      expect(
        issues({ saveCommand: { command, source: ["guide"] } }).length,
        JSON.stringify(command),
      ).toBeGreaterThan(0);
    }
    for (const command of [" say {message}", "say {message} "]) {
      expect(
        issues({ broadcastCommand: { command, source: ["guide"] } }).length,
        JSON.stringify(command),
      ).toBeGreaterThan(0);
    }
    for (const command of [
      `${longest}x`,
      "save\nstop",
      "save\rstop",
      "save\tall",
      "s\u00e4ve",
      "save\x1b[2J",
      "save\x7f",
    ]) {
      expect(
        issues({ saveCommand: { command, source: ["guide"] } }).length,
        JSON.stringify(command),
      ).toBeGreaterThan(0);
      expect(
        issues({ broadcastCommand: { command: `${command} {message}`, source: ["guide"] } }).length,
        JSON.stringify(command),
      ).toBeGreaterThan(0);
    }
  });

  it("needs `{message}` exactly once in the broadcast command", () => {
    expect(issues({ broadcastCommand: { command: "say {message}", source: ["guide"] } })).toEqual(
      [],
    );
    for (const command of ["say hello", "say {message} {message}", "say {Message}", "say {msg}"]) {
      expect(
        issues({ broadcastCommand: { command, source: ["guide"] } }).map((i) => i.message),
        command,
      ).toEqual(["must hold `{message}` exactly once, where GameSrv's message goes"]);
    }
  });

  it("takes the save's 5 to 60 whole seconds, and only with a save command", () => {
    for (const value of [5, 60]) {
      expect(issues({ ...commands, saveSettleSeconds: { value, source: ["guide"] } })).toEqual([]);
    }
    for (const value of [4, 61, 7.5, 0]) {
      expect(
        issues({ ...commands, saveSettleSeconds: { value, source: ["guide"] } }).length,
        String(value),
      ).toBeGreaterThan(0);
    }
    expect(
      issues({ saveSettleSeconds: commands.saveSettleSeconds }).map((issue) => issue.message),
    ).toEqual(["is only for a game with a `saveCommand`: it is how long that save takes"]);
  });

  it("refuses a command that cites a source the overlay doesn't list", () => {
    for (const field of ["saveCommand", "saveSettleSeconds", "broadcastCommand"] as const) {
      const cited = { ...commands, [field]: { ...commands[field], source: ["nowhere"] } };
      expect(issues(cited).map((issue) => issue.message)).toEqual([
        "cites `nowhere`, which `sources` doesn't list",
      ]);
    }
  });

  it("are written into the gamesrv block, each citing its sources", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays: new Map([["overlays/games/tg.yaml", stringify(overlay(commands))]]),
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const [entry] = checked(files);
    expect(entry?.template.extensions?.gamesrv).toMatchObject({
      saveCommand: "save",
      saveSettleSeconds: 30,
      broadcastCommand: 'say "{message}"',
    });
    const text = (files.get("templates/game-tg/template.yaml") ?? "").replace(/\n\s*# /g, " ");
    expect(text).toMatch(
      / \[guide\]: the console command that saves [^\n]*\n\s*saveCommand: save /,
    );
    expect(text).toMatch(/ \[guide\]: how long the save takes[^\n]*\n\s*saveSettleSeconds: 30 /);
    expect(text).toMatch(
      / \[guide\], \[sizes\]: the console command that tells every player [^\n]*\n\s*broadcastCommand: /,
    );
  });

  it("leave out the save's seconds the sources don't give: GameSrv waits its default", async () => {
    const { saveSettleSeconds: _, ...rest } = commands;
    const files = await generateGames({
      tag: TAG,
      overlays: new Map([["overlays/games/tg.yaml", stringify(overlay(rest))]]),
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const [entry] = checked(files);
    expect(entry?.template.extensions?.gamesrv).toMatchObject({ saveCommand: "save" });
    expect(entry?.template.extensions?.gamesrv).not.toHaveProperty("saveSettleSeconds");
    expect((files.get("templates/game-tg/template.yaml") ?? "").replace(/\n\s*# /g, " ")).toMatch(
      /No `saveSettleSeconds`: no source says how long the save takes, so GameSrv waits its default\./,
    );
  });

  it("are none for a game whose sources document none: it backs up stopped, with no countdown", async () => {
    const files = await generateGames({
      tag: TAG,
      overlays: new Map([["overlays/games/tg.yaml", stringify(overlay())]]),
      fetch: fakeFetch(),
      entrypoint: ENTRYPOINT,
      agent: AGENT,
    });
    const [entry] = checked(files);
    const block = entry?.template.extensions?.gamesrv ?? {};
    for (const field of ["saveCommand", "saveSettleSeconds", "broadcastCommand"]) {
      expect(block).not.toHaveProperty(field);
    }
    expect((files.get("templates/game-tg/template.yaml") ?? "").replace(/\n\s*# /g, " ")).toMatch(
      /No `saveCommand`: the overlay's sources document no safe running save \(or no way to pause autosave during the copy\), so a backup stops the game first\. No `broadcastCommand`: they document none that tells every player a message, so GameSrv gives no countdown\.\n\s*allowedActions:/,
    );
  });
});
