/**
 * Generation inputs: what a member gives to generate a template's files and plan parts. Never a
 * secret's value: secrets are the template's variables, which the vault fills. An SMTP login's user
 * name is the one exception the inputs carry, for the vault: generation records it nowhere.
 */
import { z } from "zod";
import { SmtpSettingsSchema } from "./smtp";
import { SettingValueSchema, settingValueProblem, type Template } from "./template";

/** A lower-case domain name such as `app.example.com` (the core's `FqdnSchema`). */
const FqdnSchema = z
  .string()
  .regex(
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/,
    { message: "must be a lower-case domain name such as `app.example.com`" },
  );

/** The inputs of one generation, before they are checked against a template. */
export const GenerationInputsSchema = z.strictObject({
  /** The app's domain; settings with `fill` take their value from it. */
  domain: FqdnSchema.optional(),
  /** Setting values by the template's setting keys. */
  settings: z.record(
    z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/, { message: "must be one of this template's setting keys" }),
    SettingValueSchema,
  ),
  /** The SMTP server the app sends through, for a template that takes SMTP. */
  smtp: SmtpSettingsSchema.optional(),
});
export type GenerationInputs = z.infer<typeof GenerationInputsSchema>;

/**
 * {@link GenerationInputsSchema} checked against `template` too, so generation and the API share
 * one check:
 * - every key is one of its settings, every value fits its setting's type, and every required
 *   setting has a value, a default, or a fill and a domain to fill it from;
 * - SMTP settings only for a template that takes SMTP, a login only for one whose app takes it, and
 *   SMTP settings always for one whose app needs them.
 */
export function inputsSchemaFor(template: Template) {
  const settings = new Map((template.settings ?? []).map((setting) => [setting.key, setting]));
  return GenerationInputsSchema.superRefine((inputs, ctx) => {
    for (const [key, value] of Object.entries(inputs.settings)) {
      const setting = settings.get(key);
      const message =
        setting === undefined
          ? "is not one of this template's settings; remove it"
          : settingValueProblem(setting, value);
      if (message !== undefined) ctx.addIssue({ code: "custom", path: ["settings", key], message });
    }
    for (const setting of settings.values()) {
      if (!setting.required || Object.hasOwn(inputs.settings, setting.key)) continue;
      if (setting.default !== undefined) continue;
      if (setting.fill !== undefined && inputs.domain !== undefined) continue;
      ctx.addIssue({
        code: "custom",
        path: ["settings", setting.key],
        message:
          setting.fill === undefined
            ? "is required: give it a value"
            : "is required: give it a value, or a domain to fill it from",
      });
    }
    const smtp = template.smtp;
    if (smtp === undefined && inputs.smtp !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["smtp"],
        message: `is not taken: ${template.name}'s app sends no mail through SMTP; remove it`,
      });
    } else if (smtp?.need === "required" && inputs.smtp === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["smtp"],
        message: `is required: ${template.name} can't run without an SMTP server to send mail through; give its host, port, TLS mode and sender address`,
      });
    } else if (smtp?.env.username === undefined && inputs.smtp?.login !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["smtp", "login"],
        message: `is not taken: ${template.name}'s app takes no SMTP login; remove it`,
      });
    }
  });
}
