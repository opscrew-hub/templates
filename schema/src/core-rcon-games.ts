/**
 * OpsCrew's own list of the games whose RCON it sets up on a server without Docker, and its reason
 * for each of the others, by LinuxGSM shortname: a copy of
 * `packages/plan-schema/src/linuxgsm-rcon.ts` in opscrew-hub/opscrew. Written by
 * `pnpm rcon:sync`; never edit it by hand (docs/game-consoles.md).
 */
import type { CoreRconGame } from "./game-consoles";

/** The commit of opscrew-hub/opscrew it was copied from. */
export const CORE_RCON_COMMIT = "dcd800607228ef4b5717bd7261f9e69c4ffe6e83";

/** The RCON protocols OpsCrew's agent speaks, each with its transport. */
export const CORE_RCON_PROTOCOLS = {
  source: "tcp",
  bercon: "udp",
  goldsrc: "udp",
  quake: "udp",
  fivem: "udp",
  quakeworld: "udp",
  webrcon: "tcp",
  telnet: "tcp",
  satisfactory: "tcp",
  darkplaces: "udp",
} as const;

/** The games whose RCON OpsCrew sets up, each with the first release that does. */
export const CORE_RCON_GAMES: Readonly<Record<string, CoreRconGame>> = {
  ahl: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "action/ahlserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  ahl2: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "ahl2/cfg/ahl2server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  ark: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "ShooterGame/Saved/Config/LinuxServer/GameUserSettings.ini",
        format: "ini",
        password: "/ServerSettings/ServerAdminPassword",
        port: "/ServerSettings/RCONPort",
        enabled: {
          pointer: "/ServerSettings/RCONEnabled",
          text: ["True", "False"],
        },
      },
    ],
    whenStopped: true,
    adminPassword: true,
  },
  arma3: {
    since: "0.2.18",
    protocol: "bercon",
    port: "own",
    writes: [
      {
        root: "data",
        file: "battleye/beserver_x64.cfg",
        format: "battleye",
        password: "/RConPassword",
        port: "/RConPort",
        address: "/RConIP",
        create: true,
      },
    ],
    whenStopped: true,
  },
  av: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "galaxy/avserver/server.ini",
        format: "ini",
        password: "/Networking/rconPassword",
        port: "/Networking/rconPort",
        address: "/Networking/rconIp",
      },
    ],
    whenStopped: true,
  },
  bb: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "brainbread/bbserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  bb2: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "brainbread2/cfg/bb2server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  bd: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "bdef/bdserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  bmdm: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "bms/cfg/bmdmserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  bs: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "berimbau/cfg/bsserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  cc: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "cure/cfg/ccserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  ce: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "ConanSandbox/Saved/Config/LinuxServer/Game.ini",
        format: "ini",
        password: "/RconPlugin/RconPassword",
        port: "/RconPlugin/RconPort",
        defaultPort: 25575,
        enabled: {
          pointer: "/RconPlugin/RconEnabled",
          text: ["1", "0"],
        },
        create: true,
      },
    ],
    whenStopped: true,
    zeroId: true,
  },
  cod: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "main/codserver.cfg",
        format: "cvars",
        password: "/rconpassword",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  cod2: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "main/cod2server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  cod4: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "main/cod4server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    alsoPublic: true,
    emptyIsOff: true,
  },
  coduo: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "uo/coduoserver.cfg",
        format: "cvars",
        password: "/rconpassword",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  codwaw: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "main/codwawserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  cs: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "cstrike/csserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  cs2: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "game/csgo/cfg/cs2server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  cscz: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "czero/csczserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  csgo: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "csgo/cfg/csgoserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  css: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "cstrike/cfg/cssserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  cswon: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "cstrike/cswonserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  dayz: {
    since: "0.2.18",
    protocol: "bercon",
    port: "own",
    writes: [
      {
        root: "data",
        file: "battleye/beserver_x64.cfg",
        format: "battleye",
        password: "/RConPassword",
        port: "/RConPort",
        address: "/RConIP",
        create: true,
      },
    ],
    whenStopped: true,
  },
  dmc: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "dmc/dmcserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  dod: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "dod/dodserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  dods: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "dod/cfg/dodsserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  doi: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "doi/cfg/doiserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  dys: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "dystopia/cfg/dysserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  eco: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "Configs/Network.eco",
        format: "json",
        password: "/RconPassword",
        port: "/RconServerPort",
        address: "/RconIPAddress",
      },
    ],
    whenStopped: true,
    emptyIsOff: true,
  },
  em: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "empires/cfg/emserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  etl: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "etmain/etlserver.cfg",
        format: "cvars",
        password: "/rconpassword",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  fctr: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "home",
        file: "lgsm/config-lgsm/fctrserver/secrets-fctrserver.cfg",
        format: "linuxgsm",
        password: "/rconpassword",
        port: "/rconport",
        create: true,
      },
    ],
    startParameter: true,
  },
  fivem: {
    since: "0.2.18",
    protocol: "fivem",
    port: "public",
    writes: [
      {
        root: "data",
        file: "server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    offAtFirst: true,
  },
  fof: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "fof/cfg/fofserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  gmod: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "garrysmod/cfg/gmodserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  hl2dm: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "hl2mp/cfg/hl2dmserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  hldm: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "valve/hldmserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  hldms: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "hl1mp/cfg/hldmsserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  hlwon: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "valve/hlwonserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  hz: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "HumanitZServer/GameServerSettings.ini",
        format: "ini",
        password: "/Host Settings/RCONPass",
        port: "/Host Settings/RConPort",
        enabled: {
          pointer: "/Host Settings/RCONEnabled",
          text: ["true", "false"],
        },
      },
    ],
    whenStopped: true,
    zeroId: true,
  },
  ins: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "insurgency/cfg/insserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  inss: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "home",
        file: "lgsm/config-lgsm/inssserver/secrets-inssserver.cfg",
        format: "linuxgsm",
        password: "/rconpassword",
        port: "/rconport",
        create: true,
      },
    ],
    startParameter: true,
  },
  ios: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "iosoccer/cfg/iosserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  jbep3: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "jbep3/cfg/jbep3server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  jk2: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "GameData/base/jk2server.cfg",
        format: "cvars",
        password: "/rconpassword",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  jk3: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "GameData/base/jk3server.cfg",
        format: "cvars",
        password: "/rconpassword",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  l4d: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "left4dead/cfg/server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  l4d2: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "left4dead2/cfg/l4d2server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  mc: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "server.properties",
        format: "properties",
        password: "/rcon.password",
        port: "/rcon.port",
        enabled: {
          pointer: "/enable-rcon",
          text: ["true", "false"],
        },
      },
    ],
    whenStopped: true,
  },
  mcv: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "vietnam/cfg/mcvserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  mh: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "Mordhau/Saved/Config/LinuxServer/Game.ini",
        format: "ini",
        password: "/~1Script~1Mordhau.MordhauGameSession/RconPassword",
        port: "/~1Script~1Mordhau.MordhauGameSession/RconPort",
      },
    ],
    whenStopped: true,
  },
  nd: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "nucleardawn/cfg/ndserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  nmrih: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "nmrih/cfg/nmrihserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  ns: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "ns/nsserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  ohd: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "HarshDoorstop/Saved/Config/LinuxServer/Game.ini",
        format: "ini",
        password: "/~1Script~1RCON.RCONServerSystem/Password",
        port: "/~1Script~1RCON.RCONServerSystem/ListenPort",
        enabled: {
          pointer: "/~1Script~1RCON.RCONServerSystem/bEnabled",
          text: ["True", "False"],
        },
      },
      {
        root: "home",
        file: "lgsm/config-lgsm/ohdserver/secrets-ohdserver.cfg",
        format: "linuxgsm",
        port: "/rconport",
        create: true,
      },
    ],
    whenStopped: true,
  },
  opfor: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "gearbox/opforserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  pmc: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "server.properties",
        format: "properties",
        password: "/rcon.password",
        port: "/rcon.port",
        enabled: {
          pointer: "/enable-rcon",
          text: ["true", "false"],
        },
      },
    ],
    whenStopped: true,
  },
  pvkii: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "pvkii/cfg/pvkiiserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  pw: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "Pal/Saved/Config/LinuxServer/PalWorldSettings.ini",
        format: "packed",
        password: "/~1Script~1Pal.PalGameWorldSettings/OptionSettings/AdminPassword",
        port: "/~1Script~1Pal.PalGameWorldSettings/OptionSettings/RCONPort",
        enabled: {
          pointer: "/~1Script~1Pal.PalGameWorldSettings/OptionSettings/RCONEnabled",
          text: ["True", "False"],
        },
      },
    ],
    whenStopped: true,
    adminPassword: true,
    deprecated: true,
    zeroId: true,
  },
  pz: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "home",
        file: "Zomboid/Server/pzserver.ini",
        format: "ini",
        password: "/RCONPassword",
        port: "/RCONPort",
      },
    ],
    whenStopped: true,
  },
  q2: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "baseq2/q2server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  q3: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "baseq3/q3server.cfg",
        format: "cvars",
        password: "/rconpassword",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  qw: {
    since: "0.2.18",
    protocol: "quakeworld",
    port: "public",
    writes: [
      {
        root: "data",
        file: "ktx/qwserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  ricochet: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "ricochet/ricochetserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  rtcw: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "main/rtcwserver.cfg",
        format: "cvars",
        password: "/rconpassword",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  rust: {
    since: "0.2.18",
    protocol: "webrcon",
    port: "own",
    writes: [
      {
        root: "home",
        file: "lgsm/config-lgsm/rustserver/secrets-rustserver.cfg",
        format: "linuxgsm",
        password: "/rconpassword",
        port: "/rconport",
        enabled: {
          pointer: "/rconweb",
          text: ["1", "1"],
        },
        create: true,
      },
    ],
    startParameter: true,
  },
  sb: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "storage/starbound_server.config",
        format: "json",
        password: "/rconServerPassword",
        port: "/rconServerPort",
        enabled: {
          pointer: "/runRconServer",
          text: ["true", "false"],
        },
        address: "/rconServerBind",
      },
    ],
    whenStopped: true,
  },
  sdtd: {
    since: "0.2.18",
    protocol: "telnet",
    port: "own",
    writes: [
      {
        root: "data",
        file: "sdtdserver.xml",
        format: "xml",
        password: "/ServerSettings/property[@name=TelnetPassword]/@value",
        port: "/ServerSettings/property[@name=TelnetPort]/@value",
        enabled: {
          pointer: "/ServerSettings/property[@name=TelnetEnabled]/@value",
          text: ["true", "true"],
        },
      },
    ],
    whenStopped: true,
  },
  sf: {
    since: "0.2.18",
    protocol: "satisfactory",
    port: "public",
    writes: [],
    token: true,
  },
  sfc: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "sfclassic/cfg/sfcserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  sof2: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "base/sof2server.cfg",
        format: "cvars",
        password: "/rconpassword",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  squad: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "SquadGame/ServerConfig/Rcon.cfg",
        format: "keyvalue",
        password: "/Password",
        port: "/Port",
        address: "/IP",
      },
    ],
    emptyIsOff: true,
  },
  squad44: {
    since: "0.2.18",
    protocol: "source",
    port: "own",
    writes: [
      {
        root: "data",
        file: "PostScriptum/ServerConfig/Rcon.cfg",
        format: "keyvalue",
        password: "/Password",
        port: "/Port",
        address: "/IP",
      },
    ],
    emptyIsOff: true,
  },
  sven: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "svencoop/svenserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  tf2: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "tf/cfg/tf2server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  tf2c: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "tf2classified/cfg/tf2cserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  tfc: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "tfc/tfcserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  ts: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "ts/tsserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  vs: {
    since: "0.2.18",
    protocol: "goldsrc",
    port: "public",
    writes: [
      {
        root: "data",
        file: "vs/vsserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
    logsPassword: true,
  },
  wet: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "etmain/wetserver.cfg",
        format: "cvars",
        password: "/rconpassword",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  wf: {
    since: "0.2.18",
    protocol: "quake",
    port: "public",
    writes: [
      {
        root: "data",
        file: "basewf/wfserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  xnt: {
    since: "0.2.18",
    protocol: "darkplaces",
    port: "public",
    writes: [
      {
        root: "data",
        file: "xntserver/data/server.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
    keepPassword: true,
  },
  zmr: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "zombie_master_reborn/cfg/zmrserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
  zps: {
    since: "0.2.18",
    protocol: "source",
    port: "game",
    writes: [
      {
        root: "data",
        file: "zps/cfg/zpsserver.cfg",
        format: "cvars",
        password: "/rcon_password",
      },
    ],
    emptyIsOff: true,
  },
};

/** Why OpsCrew sets up no RCON for the others, in words that follow the game's name. */
export const CORE_RCON_REFUSALS: Readonly<Record<string, string>> = {
  ac: "OpsCrew has no confirmed RCON settings for it",
  armar:
    "on bare metal its RCON serves only controls, with console: linuxgsm and rcon.dialect: arma-reforger",
  ats: "OpsCrew has no confirmed RCON settings for it",
  bf1942: "OpsCrew has no confirmed RCON settings for it",
  bfe: "OpsCrew has no confirmed RCON settings for it",
  bfv: "OpsCrew has no confirmed RCON settings for it",
  bo: "OpsCrew has no confirmed RCON settings for it",
  bt: "OpsCrew has no confirmed RCON settings for it",
  ck: "OpsCrew has no confirmed RCON settings for it",
  cmw: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  col: "no source confirms that its remote console speaks a protocol OpsCrew does",
  ct: "OpsCrew has no confirmed RCON settings for it",
  dab: "no source confirms that its remote console speaks a protocol OpsCrew does",
  dodr: "OpsCrew has no confirmed RCON settings for it",
  dst: "OpsCrew has no confirmed RCON settings for it",
  ets2: "OpsCrew has no confirmed RCON settings for it",
  hcu: "OpsCrew has no confirmed RCON settings for it",
  hw: "OpsCrew has no confirmed RCON settings for it",
  hyt: "OpsCrew has no confirmed RCON settings for it",
  jc2: "OpsCrew has no confirmed RCON settings for it",
  jc3: "OpsCrew has no confirmed RCON settings for it",
  kf: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  kf2: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  luanti: "OpsCrew has no confirmed RCON settings for it",
  mcb: "it has no remote console",
  mohaa: "no source confirms that its remote console speaks a protocol OpsCrew does",
  mta: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  nec: "OpsCrew has no confirmed RCON settings for it",
  ns2: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  ns2c: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  orar: "OpsCrew has no confirmed RCON settings for it",
  pc: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  pc2: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  pvr: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  q4: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  ql: "its RCON runs over ZeroMQ, which OpsCrew doesn't speak",
  ro: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  rsdw: "OpsCrew has no confirmed RCON settings for it",
  rw: "no source confirms that its remote console speaks a protocol OpsCrew does",
  rwr: "OpsCrew has no confirmed RCON settings for it",
  samp: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  sbots: "no source confirms that its remote console speaks a protocol OpsCrew does",
  scpsl: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  sm: "no source confirms that its remote console speaks a protocol OpsCrew does",
  sol: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  st: "OpsCrew has no confirmed RCON settings for it",
  stn: "OpsCrew has no confirmed RCON settings for it",
  terraria: "it has no remote console",
  tf: "OpsCrew has no confirmed RCON settings for it",
  ti: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  ts3: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  tu: "OpsCrew has no confirmed RCON settings for it",
  tw: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  unt: "OpsCrew has no confirmed RCON settings for it",
  ut: "no source confirms that its remote console speaks a protocol OpsCrew does",
  ut2k4: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  ut3: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  ut99: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  vh: "it has no remote console",
  vints: "OpsCrew has no confirmed RCON settings for it",
  vpmc: "OpsCrew has no confirmed RCON settings for it",
  wmc: "OpsCrew has no confirmed RCON settings for it",
  wurm: "OpsCrew has no confirmed RCON settings for it",
};
