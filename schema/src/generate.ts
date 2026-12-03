/**
 * Generation: a template and a member's inputs into the starter files, the parts of the core's
 * `opscrew/plan.yaml` the template decides (with the core's own field names, OpsCrew 0.2.13), the
 * blockers the core can't express yet, and the requirements kept for a later preflight. Pure and
 * deterministic: the same template, files and inputs give the same bytes and the same SHA-256.
 */
import { type GenerationInputs, inputsSchemaFor } from "./inputs";
import { IMAGE_PLACEHOLDERS, relativeToWorkdir, type Template } from "./template";
import { fieldName, instructions } from "./validate";

/** The `Dockerfile` a template without its own gets. */
const DEFAULT_DOCKERFILE = "FROM {{image:app}}\n";

/** An image placeholder as a Dockerfile's `--from=` or a mount's `from=` value, quoted or not. */
const FROM_OPTION_IMAGE = /(?<![A-Za-z0-9_])from=["']?\{\{image:([a-z][a-z0-9-]*)\}\}/gi;

/** One of the template's images, pinned by its digest. */
export type ImagePin = Template["images"][string];

/**
 * What the core's plan can't express yet (spec, "The core's plan and these templates"): G1 no
 * declared app as design input, G3 no public port but the web one, G4 one persistent folder only,
 * G6 no container from another image, G7 no app without a web process.
 */
export type Blocker =
  | {
      code: "G1" | "G3" | "G7";
      /** A plain sentence naming what the core lacks. */
      message: string;
    }
  | {
      code: "G4";
      message: string;
      /** The template's persistent folders, in its order. */
      folders: string[];
    }
  | {
      code: "G6";
      message: string;
      /** The images that would each run as a container of their own, in name order. */
      images: string[];
    };

/** One of `plan.app.env`: a variable's name and where its value comes from, never the value. */
export interface PlanEnvEntry {
  name: string;
  secret: boolean;
  source: "user" | "generated";
  /**
   * True when provision may leave it unset: a setting that isn't required and has no value, and an
   * SMTP login's variables (a relay without a login needs neither).
   */
  optional?: true;
}

/** The parts of the core's `opscrew/plan.yaml` a template decides. */
export interface PlanFragment {
  app: {
    port?: number;
    healthPath?: string;
    maxBodyMb?: number;
    memoryMb: number;
    env: PlanEnvEntry[];
    build: {
      builder: "own-dockerfile";
      chosen: "user";
      reason: string;
      runtime: { language: "other" };
      probe: "none";
      /** The app image's working folder, which `storage.files.dir` is relative to. */
      workdir: string;
    };
    releaseCommand?: string;
  };
  processes: {
    workers: { name: string; command: string; source: "user"; memoryMb?: number }[];
  };
  services: { kind: string; version: string; memoryMb: number; reason: string; licence: string }[];
  storage?: { files: { dir: string } };
}

/** One generation's output. */
export interface Generation {
  /** The catalog commit and the template it comes from. */
  source: { commit: string; template: string; version: string };
  /** The starter files by path, images pinned, with LF line ends; always a `Dockerfile`. */
  files: Record<string, string>;
  /** The parts of the core's plan the template decides. */
  plan: PlanFragment;
  /** The value of each non-secret variable that has one, by name: settings and SMTP. */
  variables: Record<string, string>;
  /** What the core can't express yet, by code. */
  blockers: Blocker[];
  /** What the template needs, unchanged, for a later preflight. */
  requirements: Pick<Template, "ports" | "mail" | "resources" | "provides">;
  /** The template's images. */
  pins: Record<string, ImagePin>;
  /** The inputs it was generated with, less the SMTP login (its user name may be a token). */
  inputsRecorded: GenerationInputs;
  /** The SHA-256, as hex, of the rest of this output as JSON with sorted keys. */
  sha256: string;
}

/** A generation, or every problem with the inputs and the starter files. */
export type GenerationResult =
  | { ok: true; generation: Generation }
  | { ok: false; problems: { path: string; message: string }[] };

/**
 * Generates `template` with `inputs` (checked here with {@link inputsSchemaFor}). `files` are its
 * starter files by path under `files/`, as `validateCatalog` returns them; `catalog` names the
 * revision they come from. A placeholder naming an image the template lacks is a problem.
 */
export function generate(
  template: Template,
  files: Readonly<Record<string, string>>,
  inputs: unknown,
  catalog: { commit: string },
): GenerationResult {
  const parsed = inputsSchemaFor(template).safeParse(inputs);
  const problems = [
    ...(parsed.error?.issues ?? []).map((issue) => ({
      path: fieldName(issue.path),
      message: issue.message,
    })),
    ...unknownImages(template, files),
  ];
  if (!parsed.success || problems.length > 0) return { ok: false, problems };
  const given = parsed.data;

  const { env, variables } = environment(template, given);
  const output: Omit<Generation, "sha256"> = {
    source: { commit: catalog.commit, template: template.id, version: template.version },
    files: starterFiles(template, files),
    plan: plan(template, env),
    variables,
    blockers: blockers(template, files),
    requirements: {
      ...(template.ports && { ports: template.ports }),
      ...(template.mail && { mail: template.mail }),
      resources: template.resources,
      ...(template.provides && { provides: template.provides }),
    },
    pins: template.images,
    inputsRecorded: withoutLogin(given),
  };
  const canonical = sortKeys(output) as Omit<Generation, "sha256">;
  return {
    ok: true,
    generation: { ...canonical, sha256: sha256Hex(JSON.stringify(canonical)) },
  };
}

/** `inputs` without the SMTP login: its user name goes to the vault, never into a record. */
function withoutLogin(inputs: GenerationInputs): GenerationInputs {
  if (inputs.smtp === undefined) return inputs;
  const { login: _login, ...smtp } = inputs.smtp;
  return { ...inputs, smtp };
}

/** Every placeholder in a starter file naming an image the template lacks, with its line. */
function unknownImages(
  template: Template,
  files: Readonly<Record<string, string>>,
): { path: string; message: string }[] {
  const problems: { path: string; message: string }[] = [];
  for (const path of Object.keys(files).sort()) {
    for (const [index, line] of (files[path] ?? "").split(/\r?\n/).entries()) {
      for (const [, name = ""] of line.matchAll(IMAGE_PLACEHOLDERS)) {
        if (Object.hasOwn(template.images, name)) continue;
        problems.push({
          path: `files/${path}`,
          message: `line ${index + 1}: names the image \`${name}\`, which the template's \`images\` lacks`,
        });
      }
    }
  }
  return problems;
}

/** The starter files with every placeholder pinned and LF line ends, plus a `Dockerfile` if none. */
function starterFiles(
  template: Template,
  files: Readonly<Record<string, string>>,
): Record<string, string> {
  const pin = (text: string) =>
    text.replace(/\r\n?/g, "\n").replace(IMAGE_PLACEHOLDERS, (placeholder, name: string) => {
      // Every name is one of the template's images: `unknownImages` refused the rest.
      const image = Object.hasOwn(template.images, name) ? template.images[name] : undefined;
      return image === undefined ? placeholder : `${image.repository}@${image.digest}`;
    });
  const entries = Object.keys(files).map((path) => [path, pin(files[path] ?? "")]);
  if (!Object.hasOwn(files, "Dockerfile")) entries.push(["Dockerfile", pin(DEFAULT_DOCKERFILE)]);
  return Object.fromEntries(entries);
}

/** `plan.app.env` and the values of the non-secret variables. */
function environment(
  template: Template,
  inputs: GenerationInputs,
): { env: PlanEnvEntry[]; variables: Record<string, string> } {
  const env: PlanEnvEntry[] = [];
  const variables: [string, string][] = [];
  const user = (name: string, value: string | undefined) => {
    env.push({
      name,
      secret: false,
      source: "user",
      ...(value === undefined && { optional: true }),
    });
    if (value !== undefined) variables.push([name, value]);
  };

  for (const setting of template.settings ?? []) {
    const value = Object.hasOwn(inputs.settings, setting.key)
      ? inputs.settings[setting.key]
      : setting.fill !== undefined && inputs.domain !== undefined
        ? setting.fill === "url"
          ? `https://${inputs.domain}`
          : inputs.domain
        : setting.default;
    user(setting.env, value === undefined ? undefined : String(value));
  }
  for (const secret of template.secrets ?? []) {
    env.push({ name: secret.env, secret: true, source: secret.source });
  }
  const smtp = template.smtp;
  if (smtp !== undefined && inputs.smtp !== undefined) {
    user(smtp.env.host, inputs.smtp.host);
    user(smtp.env.port, String(inputs.smtp.port));
    user(smtp.env.tls, smtp.tlsValues[inputs.smtp.tls]);
    user(smtp.env.from, inputs.smtp.from);
    // The login's user name may be an API token, so it is a secret like the password: both go to
    // the vault. They are listed whether or not the inputs have a login, so a record, which keeps
    // no login, regenerates to the same bytes.
    for (const name of [smtp.env.username, smtp.env.password]) {
      if (name !== undefined) env.push({ name, secret: true, source: "user", optional: true });
    }
  }
  return { env, variables: Object.fromEntries(variables) };
}

/** The parts of the core's plan the template decides. */
function plan(template: Template, env: PlanEnvEntry[]): PlanFragment {
  const [storage] = template.storage ?? [];
  const dir = storage && relativeToWorkdir(template.workdir, storage.path);
  return {
    app: {
      ...(template.web && { port: template.web.port, healthPath: template.web.healthPath }),
      ...(template.web?.maxBodyMb !== undefined && { maxBodyMb: template.web.maxBodyMb }),
      memoryMb: template.resources.memoryMb.recommended,
      env,
      build: {
        builder: "own-dockerfile",
        chosen: "user",
        reason: `The ${template.name} template (${template.id} ${template.version}) runs its pinned image from this starter Dockerfile.`,
        runtime: { language: "other" },
        probe: "none",
        workdir: template.workdir,
      },
      ...(template.releaseCommand !== undefined && { releaseCommand: template.releaseCommand }),
    },
    processes: {
      workers: (template.workers ?? []).map((worker) => ({
        name: worker.name,
        command: worker.command,
        source: "user",
        ...(worker.memoryMb !== undefined && { memoryMb: worker.memoryMb }),
      })),
    },
    services: (template.services ?? []).map((service) => ({
      kind: service.kind,
      version: service.version,
      memoryMb: service.memoryMb,
      reason: `${template.name} needs ${service.kind}.`,
      licence: service.licence,
    })),
    ...(dir !== undefined && { storage: { files: { dir } } }),
  };
}

/** What the core's plan can't express for `template`, by code. */
function blockers(template: Template, files: Readonly<Record<string, string>>): Blocker[] {
  const found: Blocker[] = [
    {
      code: "G1",
      message:
        "OpsCrew's guided setup can't take a declared app as design input yet: it designs a plan only by analysing a repository, so a generated plan can't be deployed until the core supports it.",
    },
  ];
  const ports = template.ports ?? [];
  if (ports.length > 0) {
    const list = ports.map((p) => `${p.port}/${p.protocol} (${p.purpose.replace(/\.$/, "")})`);
    found.push({
      code: "G3",
      message: `The core's plan serves one HTTP port behind the edge and publishes no other public port, TCP or UDP; this template needs ${list.join(", ")}.`,
    });
  }
  const storage = template.storage ?? [];
  if (storage.length > 1) {
    found.push({
      code: "G4",
      message: `The core's plan keeps one persistent folder per app; this template needs ${storage.length}: ${storage.map((s) => `\`${s.path}\``).join(", ")}.`,
      folders: storage.map((s) => s.path),
    });
  }
  // An image runs inside the app's image only when the root Dockerfile generation emits builds
  // with it: on a `FROM` line, or as a `--from=` or mount `from=` value. A mention anywhere else (a
  // compose file, another Dockerfile, a comment, a `RUN` line) means a container of its own.
  const dockerfile = Object.hasOwn(files, "Dockerfile")
    ? (files.Dockerfile ?? "")
    : DEFAULT_DOCKERFILE;
  const used = new Set<string>();
  for (const { text } of instructions(dockerfile.split(/\r?\n/))) {
    const pattern = /^FROM\s/i.test(text) ? IMAGE_PLACEHOLDERS : FROM_OPTION_IMAGE;
    for (const [, name = ""] of text.matchAll(pattern)) used.add(name);
  }
  const separate = Object.keys(template.images)
    .filter((name) => name !== "app" && !used.has(name))
    .sort();
  if (separate.length > 0) {
    found.push({
      code: "G6",
      message: `The core's plan runs no container from another image: workers run the app's image and backing services come only from its service catalog; this template's other image${separate.length > 1 ? "s" : ""} ${separate.map((name) => `\`${name}\``).join(", ")} would each run as a container of its own.`,
      images: separate,
    });
  }
  if (template.web === undefined) {
    found.push({
      code: "G7",
      message:
        "The core's plan needs a web process: every app has an HTTP port and a health route, and this template has no `web`.",
    });
  }
  return found;
}

/** `value` with every object's keys in sorted order, recursively; `__proto__` stays a plain key. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(object)
      .sort()
      .map((key) => [key, sortKeys(object[key])]),
  );
}

/** SHA-256's round constants. */
const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/**
 * The SHA-256 of `text`'s UTF-8 bytes, as lower-case hex (FIPS 180-4). Synchronous and without
 * I/O, so generation needs neither `node:crypto` nor the asynchronous Web Crypto API.
 */
export function sha256Hex(text: string): string {
  const data = new TextEncoder().encode(text);
  const blocks = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  blocks.set(data);
  blocks[data.length] = 0x80;
  const view = new DataView(blocks.buffer);
  view.setUint32(blocks.length - 8, Math.floor(data.length / 0x20000000));
  view.setUint32(blocks.length - 4, (data.length * 8) >>> 0);

  const hash = Uint32Array.from([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const at = (array: Uint32Array, i: number) => array[i] ?? 0;
  for (let offset = 0; offset < blocks.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = at(w, i - 15);
      const b = at(w, i - 2);
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = at(w, i - 16) + s0 + at(w, i - 7) + s1;
    }
    let [a, b, c, d, e, f, g, h] = [...hash] as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    for (let i = 0; i < 64; i++) {
      const t1 =
        (h +
          (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) +
          ((e & f) ^ (~e & g)) +
          at(K, i) +
          at(w, i)) |
        0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    for (const [i, value] of [a, b, c, d, e, f, g, h].entries()) hash[i] = at(hash, i) + value;
  }
  return [...hash].map((word) => word.toString(16).padStart(8, "0")).join("");
}
