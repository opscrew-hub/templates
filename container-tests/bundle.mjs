import { createRequire } from "node:module";
import { readdirSync, existsSync } from "node:fs";
const core = process.env.CORE;
const pnpm = `${core}/node_modules/.pnpm`;
const at = (name) => `${pnpm}/${readdirSync(pnpm).filter((d) => d.startsWith(`${name}@`)).sort().at(-1)}/node_modules`;
const require = createRequire(`${at("esbuild")}/esbuild/package.json`);
const esbuild = require("esbuild");
const root = `${core}/packages`;
const map = {};
const walk = (d, depth) => { for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory() && e.name !== "node_modules") { const p = `${d}/${e.name}`; if (existsSync(`${p}/package.json`)) { const j = require(`${p}/package.json`); map[j.name] = [p, j.exports ?? { ".": "./src/index.ts" }]; } if (depth < 2) walk(p, depth + 1); } };
walk(root, 0);
await esbuild.build({ entryPoints: [`${import.meta.dirname}/render.mts`], outfile: `${process.env.T}/render.mjs`, bundle: true, platform: "node", format: "esm", alias: { "@core": root }, nodePaths: [`${pnpm}/node_modules`, at("zod"), at("yaml")], logLevel: "error",
  loader: { ".hcl": "text", ".tf": "text", ".node": "empty" },
  banner: { js: 'import{createRequire as __c}from"node:module";const require=__c(import.meta.url);' },
  plugins: [{ name: "ws", setup(b) { b.onResolve({ filter: /^@opscrew\// }, (a) => { const [s, n, ...r] = a.path.split("/"); const [p, ex] = map[`${s}/${n}`] ?? []; if (!p) return { external: true }; const t = ex[r.length ? `./${r.join("/")}` : "."]; const f = typeof t === "string" ? t : t.import ?? t.default; return { path: `${p}/${f}` }; }); } }] });
