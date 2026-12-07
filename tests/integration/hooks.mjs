// Loader for the integration suites (node --import ./hooks.mjs <suite>).
// - Resolves the app's "@/..." imports and extensionless relative imports to
//   the TypeScript sources (Node strips the types itself).
// - Replaces web-push and the Supabase client with in-process fakes, so no
//   suite reaches the network or a real database.
// - Sets APP_ROOT (the repo root) and ROOT_URL (its file: URL) for the suites.
import { registerHooks } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.env.APP_ROOT || resolve(fileURLToPath(new URL("../..", import.meta.url)));
process.env.APP_ROOT = ROOT;
globalThis.ROOT_URL = pathToFileURL(ROOT).href;

const MOCK_PUSH = new URL("./mock-web-push.mjs", import.meta.url).href;
const FAKE = new URL("./fake-supabase.mjs", import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "web-push") return { url: MOCK_PUSH, shortCircuit: true };
    if (spec === "@/lib/supabase") return { url: FAKE, shortCircuit: true };
    if (spec === "next/server") return next("next/server.js", ctx);
    let base = null;
    if (spec.startsWith("@/")) base = ROOT + "/src/" + spec.slice(2);
    else if (spec.startsWith(".") && ctx.parentURL?.includes("/src/")) base = fileURLToPath(new URL(spec, ctx.parentURL));
    if (base) {
      if (base.endsWith(".json") && existsSync(base)) return { url: pathToFileURL(base).href, shortCircuit: true };
      for (const ext of [".ts", ".tsx", "/index.ts"]) if (existsSync(base + ext)) return { url: pathToFileURL(base + ext).href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
  // App code imports JSON without import attributes (the bundler allows it);
  // serve app JSON as an ES module so plain Node can load it.
  load(url, ctx, next) {
    if (url.startsWith("file:") && url.endsWith(".json") && url.includes("/src/")) {
      const json = readFileSync(fileURLToPath(url), "utf8");
      return { format: "module", source: `export default ${json};`, shortCircuit: true };
    }
    return next(url, ctx);
  },
});
