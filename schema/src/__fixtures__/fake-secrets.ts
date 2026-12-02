/**
 * Secret-shaped values for the tests, assembled at runtime from pieces so that the repository never
 * holds one (GitHub push protection refuses them). Each holds `FAKE` where its alphabet allows, so a
 * person can tell it is synthetic.
 */
export const FAKE_SECRET_KINDS = [
  "private-key",
  "github-token",
  "github-pat",
  "slack-token",
  "slack-webhook",
  "aws-access-key",
  "stripe-key",
  "sk-key",
  "password-assignment",
  "pgp-private-key",
  "url-credentials",
  "gitlab-token",
  "google-api-key",
  "npm-token",
] as const;
export type FakeSecretKind = (typeof FAKE_SECRET_KINDS)[number];

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const UPPER_ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const BASE64 = `${ALNUM}+/`;
const DIGITS = "0123456789";

/** `length` characters of `alphabet`, starting with `FAKE` when it can, the same for one seed. */
function filler(length: number, seed: string, alphabet = ALNUM): string {
  let state = [...seed].reduce((hash, c) => (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0, 7);
  let out = [..."FAKE"].every((c) => alphabet.includes(c)) ? "FAKE" : "";
  while (out.length < length) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    out += alphabet[state % alphabet.length];
  }
  return out.slice(0, length);
}

/** A fake value of `kind`, shaped like the real thing. Same kind and seed give the same value. */
export function fakeSecret(kind: FakeSecretKind, seed = "catalog"): string {
  const s = `${kind}:${seed}`;
  switch (kind) {
    case "private-key": {
      const marker = ["PRIVATE", "KEY-----"].join(" ");
      return [`-----BEGIN ${marker}`, filler(64, s, BASE64), `-----END ${marker}`].join("\n");
    }
    case "github-token":
      return ["gh", "p_", filler(36, s)].join("");
    case "github-pat":
      return ["github", "_pat_", filler(48, s)].join("");
    case "slack-token":
      return ["xox", "b-", filler(12, `${s}:a`, DIGITS), "-", filler(24, `${s}:b`)].join("");
    case "slack-webhook":
      return [
        "https://",
        ["hooks", "slack", "com"].join("."),
        "/services/T",
        filler(10, `${s}:a`, UPPER_ALNUM),
        "/B",
        filler(10, `${s}:b`, UPPER_ALNUM),
        "/",
        filler(24, `${s}:c`),
      ].join("");
    case "aws-access-key":
      return ["AK", "IA", filler(16, s, UPPER_ALNUM)].join("");
    case "stripe-key":
      return ["sk", "live", filler(24, s)].join("_");
    case "sk-key":
      return ["sk", "proj", filler(48, s)].join("-");
    case "password-assignment":
      return [["DB", "PASSWORD"].join("_"), filler(16, s)].join("=");
    case "pgp-private-key": {
      const marker = ["PGP PRIVATE", "KEY BLOCK-----"].join(" ");
      return [`-----BEGIN ${marker}`, filler(64, s, BASE64), `-----END ${marker}`].join("\n");
    }
    case "url-credentials":
      return ["https://deploy:", filler(20, s), "@git.example.com/app.git"].join("");
    case "gitlab-token":
      return ["gl", "pat-", filler(20, s)].join("");
    case "google-api-key":
      return ["AI", "za", filler(35, s)].join("");
    case "npm-token":
      return ["np", "m_", filler(36, s)].join("");
  }
}
