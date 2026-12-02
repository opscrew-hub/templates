/**
 * Generation inputs: what a member gives to generate a template's files and plan parts. Never a
 * secret: secrets are the template's variables, which the vault fills.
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
 * `path` relative to `workdir`, both absolute folders in the container: the folder the core's plan
 * names relative to the app (`storage.files.dir`). Undefined when `path` isn't inside `workdir`
 * (`workdir` itself included). Empty parts (`//`, a trailing `/`) don't count.
 */
export function relativeToWorkdir(workdir: string, path: string): string | undefined {
  const parts = (folder: string) => folder.split("/").filter((part) => part !== "");
  const base = parts(workdir);
  const inner = parts(path);
  if (inner.length <= base.length || base.some((part, i) => inner[i] !== part)) return undefined;
  return inner.slice(base.length).join("/");
}

/**
 * The SMTP and storage rules of {@link inputsSchemaFor}: SMTP settings only for a template that takes
 * SMTP, a login only for one whose app takes it, SMTP settings always for one whose app needs them;
 * every storage folder inside the template's `workdir`.
 */
function smtpAndStorageIssues(
  template: Template,
  inputs: GenerationInputs,
  ctx: z.RefinementCtx,
): void {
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
  for (const [i, { path }] of (template.storage ?? []).entries()) {
    if (relativeToWorkdir(template.workdir, path) !== undefined) continue;
    ctx.addIssue({
      code: "custom",
      path: [],
      message: `the template's \`storage[${i}].path\` (\`${path}\`) isn't inside its \`workdir\` (\`${template.workdir}\`): the core keeps a folder relative to the app, so put the folder under the working folder in template.yaml`,
    });
  }
}

/**
 * {@link GenerationInputsSchema} checked against `template` too, so generation and the API share
 * one check:
 * - every key is one of its settings, every value fits its setting's type, and every required
 *   setting has a value, a default, or a fill and a domain to fill it from;
 * - SMTP settings only for a template that takes SMTP, a login only for one whose app takes it, and
 *   SMTP settings always for one whose app needs them;
 * - every storage folder of the template is inside its `workdir`, as the core keeps a folder
 *   relative to the app; a template that breaks it can't be generated with any inputs.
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
    smtpAndStorageIssues(template, inputs, ctx);
  });
}
