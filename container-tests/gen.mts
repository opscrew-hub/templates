// gen.mts <worktree> <template id> <out dir>: writes the generated files of a template's sample inputs.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
const [tree, id, out] = process.argv.slice(2) as [string, string, string];
const root = tree;
const { generate, validateCatalog } = await import(pathToFileURL(join(root, "schema/src/index.ts")).href);
const { readTree } = await import(pathToFileURL(join(root, "scripts/read-tree.ts")).href);
const v = validateCatalog(await readTree(tree, ["catalog.yaml", `templates/${id}`]));
if (!v.ok) throw new Error(JSON.stringify(v.problems, null, 2));
const e = v.templates[0];
const inputs = { ...e.sampleInputs };
delete inputs.smtp;
inputs.settings = { ...inputs.settings, ...JSON.parse(process.env.TPL_SETTINGS || "{}") };
const g = generate(e.template, e.files, inputs, { commit: "0".repeat(40), coreVersion: "0.2.17" });
if (!g.ok) throw new Error(JSON.stringify(g.problems, null, 2));
console.log("blockers", JSON.stringify(g.generation.blockers));
for (const [p, c] of Object.entries(g.generation.files)) {
  mkdirSync(dirname(join(out, p)), { recursive: true });
  writeFileSync(join(out, p), c as string);
}
writeFileSync(join(out, "../" + id + ".vars.json"), JSON.stringify({ variables: g.generation.variables, secrets: g.generation.generatedSecrets, user: g.generation.declared.app.env.filter((v: any) => v.secret && !g.generation.generatedSecrets.includes(v.name) && !/SMTP|MAIL_USER|MAIL_PASS|STALWART_KEY/.test(v.name)).map((v: any) => v.name) }, null, 1));
