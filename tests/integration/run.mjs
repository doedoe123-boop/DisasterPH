// Runs the integration suites: npm run test:integration [-- name ...]
//
// Each *-test.mjs is a plain Node script (node:assert) run in its own process
// with ./hooks.mjs, against the app's TypeScript sources, saved fixtures and
// in-process fakes (no network, no real database). A suite fails if it exits
// non-zero. Pass names (or parts of names) to run only those suites.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`Node ${process.versions.node}: the integration suites need Node 22.18 or later (module hooks and TypeScript type stripping).`);
  process.exit(1);
}

const DIR = fileURLToPath(new URL(".", import.meta.url));
const TIMEOUT_MS = 180_000;
const PARALLEL = 4;
const filters = process.argv.slice(2);
const suites = readdirSync(DIR)
  .filter((f) => f.endsWith("-test.mjs"))
  .filter((f) => filters.length === 0 || filters.some((p) => f.includes(p)))
  .sort();
if (suites.length === 0) {
  console.error(`No suite matches ${filters.join(", ")}`);
  process.exit(1);
}

function run(file) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(
      process.execPath,
      ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--disable-warning=ExperimentalWarning", "--import", "./hooks.mjs", file],
      { cwd: DIR, env: { ...process.env, TZ: process.env.TZ ?? "UTC" }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => {
      out += `\nTimed out after ${TIMEOUT_MS / 1000} s`;
      child.kill();
    }, TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ file, ok: code === 0, out, ms: Date.now() - started });
    });
  });
}

const results = [];
const queue = [...suites];
await Promise.all(
  Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
    while (queue.length) {
      const r = await run(queue.shift());
      results.push(r);
      const passes = (r.out.match(/^PASS /gm) ?? []).length;
      console.log(`${r.ok ? "ok  " : "FAIL"} ${r.file} (${passes} checks, ${(r.ms / 1000).toFixed(1)} s)`);
    }
  }),
);

const failed = results.filter((r) => !r.ok);
for (const r of failed) console.log(`\n── ${r.file} ──\n${r.out.trim()}`);
console.log(`\n${results.length - failed.length}/${results.length} suites passed`);
process.exit(failed.length ? 1 : 0);
