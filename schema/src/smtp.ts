/**
 * Shared SMTP: how a template maps the shared mail settings to its own variables
 * ({@link SmtpUseSchema}), and the settings a member gives at generation ({@link SmtpSettingsSchema}).
 * The core's rules for variable names and ports, and the rule for values a member gives, live
 * here, the lowest module, and `template.ts` reuses them.
 */
import { z } from "zod";

/** An environment variable's name, never its value: the core's `EnvVarNameSchema` (0.2.13). */
export const EnvVarNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, {
  message: "must be an environment variable name such as `DATABASE_URL` (never a value)",
});

/** A TCP or UDP port number: the core's `PortSchema`. */
export const PortSchema = z.int().min(1).max(65535);

/** The longest a value a member gives may be. */
const MAX_VALUE_LENGTH = 4096;

/** Why `text` can't be a value a member gives, or undefined: at most 4096 characters, no control characters. */
export function plainTextProblem(text: string): string | undefined {
  if (text.length > MAX_VALUE_LENGTH) return `must be at most ${MAX_VALUE_LENGTH} characters`;
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      return "must not hold control characters such as line breaks or tabs";
    }
    // Half of a surrogate pair on its own (iterating by code point leaves it alone): not text, and
    // PostgreSQL's jsonb refuses it where the dashboard records the inputs.
    if (character.length === 1 && code >= 0xd800 && code <= 0xdfff) {
      return "must be valid text: it holds half of a character pair";
    }
  }
  return undefined;
}

/** A value a member gives, such as a setting's or a login's: one line of at most 4096 characters. */
export const PlainTextSchema = z.string().superRefine((text, ctx) => {
  const problem = plainTextProblem(text);
  if (problem !== undefined) ctx.addIssue({ code: "custom", message: problem });
});

/** How the app's connection to the SMTP server is encrypted. */
export const SmtpTlsSchema = z.enum(["starttls", "implicit", "none"]);

/** How a template's app takes SMTP: whether it needs it, and the variables it reads it from. */
export const SmtpUseSchema = z.strictObject({
  /** `required`: the app can't run without SMTP; `optional`: it runs, but sends no mail. */
  need: z.enum(["required", "optional"]),
  /** The app's variable for each shared setting. */
  env: z
    .strictObject({
      /** The variable the app reads the SMTP server's host name from. */
      host: EnvVarNameSchema,
      /** The variable for the server's port. */
      port: EnvVarNameSchema,
      /** The variable for the TLS mode, holding the matching value of `tlsValues`. */
      tls: EnvVarNameSchema,
      /** The variable for the sender's address. */
      from: EnvVarNameSchema,
      /**
       * The variable for the login's user name, when the app takes a login: a secret reference the
       * vault fills too, as some relays take an API token as the user name.
       */
      username: EnvVarNameSchema.optional(),
      /** The variable for the login's password: a secret reference the vault fills. */
      password: EnvVarNameSchema.optional(),
    })
    .refine((env) => env.password === undefined || env.username !== undefined, {
      path: ["password"],
      message: "needs `username` beside it: a password is only ever sent with a login",
    }),
  /** What the app expects in its TLS variable for each mode, such as `tls`, `ssl` and an empty value. */
  tlsValues: z.strictObject({
    /** The value for STARTTLS (usually port 587). */
    starttls: z.string(),
    /** The value for implicit TLS (usually port 465). */
    implicit: z.string(),
    /** The value for no encryption. */
    none: z.string(),
  }),
});
export type SmtpUse = z.infer<typeof SmtpUseSchema>;

/**
 * The SMTP server a member's app sends through: a mail server deployed from a template or a relay
 * the member already uses. A generation input that holds no password: the login's password is the
 * template's `smtp.env.password` variable, which the vault fills. The login's user name may be an
 * API token, so generation treats it as a secret too: it goes to the vault, never into a
 * generation's output, record or hash.
 */
export const SmtpSettingsSchema = z
  .strictObject({
    /** The server's host name or address, such as `smtp.example.com`. */
    host: z.hostname({ message: "must be a host name such as `smtp.example.com`" }),
    /** The server's port, such as 587 for STARTTLS or 465 for implicit TLS. */
    port: PortSchema,
    /** How the connection is encrypted. */
    tls: SmtpTlsSchema,
    /** The address the app's mail comes from. */
    from: z.email({ message: "must be an email address such as `site@example.com`" }),
    /** The login, when the server asks for one. Its password comes from the vault, never from here. */
    login: z
      .strictObject({
        /** The login's user name, for the vault only: generation records it nowhere. */
        username: PlainTextSchema.min(1),
      })
      .optional(),
  })
  .refine((settings) => settings.tls !== "none" || settings.login === undefined, {
    path: ["login"],
    message:
      "can't be used with `tls: none`: the password would cross the network unencrypted; choose `starttls` or `implicit`",
  });
export type SmtpSettings = z.infer<typeof SmtpSettingsSchema>;
