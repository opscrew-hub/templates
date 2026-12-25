/**
 * OpsCrew's own list of the games whose RCON it sets up on a server without Docker, and its reason
 * for each of the others, by LinuxGSM shortname: a copy of
 * `packages/plan-schema/src/linuxgsm-rcon.ts` in opscrew-hub/opscrew. Written by
 * `pnpm rcon:sync`; never edit it by hand (docs/game-consoles.md).
 */
import type { CoreRconGame } from "./game-consoles";

/** The commit of opscrew-hub/opscrew it was copied from. */
export const CORE_RCON_COMMIT = "e64e476e8b171f18c0ef4195b1d6769c8f1ad469";

/** The RCON protocols OpsCrew's agent speaks, each with its transport. */
export const CORE_RCON_PROTOCOLS = {
  source: "tcp",
  bercon: "udp",
} as const;

/** The games whose RCON OpsCrew sets up, each with the first release that does. */
export const CORE_RCON_GAMES: Readonly<Record<string, CoreRconGame>> = {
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
    emptyIsOff: true,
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
  ahl: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  armar:
    "on bare metal its RCON serves only controls, with console: linuxgsm and rcon.dialect: arma-reforger",
  ats: "OpsCrew has no confirmed RCON settings for it",
  bb: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  bd: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  bf1942: "OpsCrew has no confirmed RCON settings for it",
  bfe: "OpsCrew has no confirmed RCON settings for it",
  bfv: "OpsCrew has no confirmed RCON settings for it",
  bo: "OpsCrew has no confirmed RCON settings for it",
  bt: "OpsCrew has no confirmed RCON settings for it",
  ck: "OpsCrew has no confirmed RCON settings for it",
  cmw: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  cod: "no source confirms that its remote console speaks a protocol OpsCrew does",
  cod2: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
  coduo: "no source confirms that its remote console speaks a protocol OpsCrew does",
  codwaw: "no source confirms that its remote console speaks a protocol OpsCrew does",
  col: "no source confirms that its remote console speaks a protocol OpsCrew does",
  cs: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  cscz: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  cswon: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  ct: "OpsCrew has no confirmed RCON settings for it",
  dab: "no source confirms that its remote console speaks a protocol OpsCrew does",
  dmc: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  dod: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  dodr: "OpsCrew has no confirmed RCON settings for it",
  dst: "OpsCrew has no confirmed RCON settings for it",
  etl: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
  ets2: "OpsCrew has no confirmed RCON settings for it",
  fivem: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  hcu: "OpsCrew has no confirmed RCON settings for it",
  hldm: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  hlwon: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  hw: "OpsCrew has no confirmed RCON settings for it",
  hyt: "OpsCrew has no confirmed RCON settings for it",
  jc2: "OpsCrew has no confirmed RCON settings for it",
  jc3: "OpsCrew has no confirmed RCON settings for it",
  jk2: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
  jk3: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
  kf: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  kf2: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  luanti: "OpsCrew has no confirmed RCON settings for it",
  mcb: "it has no remote console",
  mohaa: "no source confirms that its remote console speaks a protocol OpsCrew does",
  mta: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  nec: "OpsCrew has no confirmed RCON settings for it",
  ns: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  ns2: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  ns2c: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  opfor: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  orar: "OpsCrew has no confirmed RCON settings for it",
  pc: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  pc2: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  pvr: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  q2: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
  q3: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
  q4: "no source confirms that its remote console speaks a protocol OpsCrew does",
  ql: "its RCON runs over ZeroMQ, which OpsCrew doesn't speak",
  qw: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
  ricochet: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  ro: "its remote console is a web page or web service, which OpsCrew doesn't speak",
  rsdw: "OpsCrew has no confirmed RCON settings for it",
  rtcw: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
  rust: "its RCON runs over WebSocket, which OpsCrew doesn't speak yet",
  rw: "no source confirms that its remote console speaks a protocol OpsCrew does",
  rwr: "OpsCrew has no confirmed RCON settings for it",
  samp: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  sbots: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  scpsl: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  sdtd: "its console is Telnet, which OpsCrew doesn't speak",
  sf: "its console is an HTTPS service, which OpsCrew doesn't speak",
  sm: "no source confirms that its remote console speaks a protocol OpsCrew does",
  sof2: "no source confirms that its remote console speaks a protocol OpsCrew does",
  sol: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  st: "OpsCrew has no confirmed RCON settings for it",
  stn: "OpsCrew has no confirmed RCON settings for it",
  sven: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  terraria: "it has no remote console",
  tf: "OpsCrew has no confirmed RCON settings for it",
  tfc: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  ti: "its remote console has a protocol of its own, which OpsCrew doesn't speak",
  ts: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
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
  vs: "its remote console is GoldSrc's over UDP, which OpsCrew doesn't speak",
  wet: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
  wf: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
  wmc: "OpsCrew has no confirmed RCON settings for it",
  wurm: "OpsCrew has no confirmed RCON settings for it",
  xnt: "its remote console is Quake's over UDP, which OpsCrew doesn't speak",
};
