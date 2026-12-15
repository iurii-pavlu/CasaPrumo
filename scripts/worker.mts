/**
 * Starts the background worker (B-07): `npm run worker`. Plain Node, works on Windows and Linux.
 *
 * Node runs the TypeScript in src/ directly (type stripping), but it does not know the `@/` alias
 * or imports without a file extension that the app uses (`./types`). The resolve hook below
 * maps both, so the worker needs no build step and no extra tool. The same code runs in the
 * app, the worker and the tests (vitest knows the alias from its config).
 */
import { registerHooks } from "node:module";

const srcUrl = new URL("../src/", import.meta.url);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const target = specifier.startsWith("@/") ? new URL(specifier.slice(2), srcUrl).href : specifier;
    const isPath = target.startsWith("file:") || target.startsWith("./") || target.startsWith("../");
    if (!isPath || /\.[cm]?[jt]sx?$/.test(target)) return nextResolve(target, context);
    for (const candidate of [`${target}.ts`, `${target}/index.ts`, target]) {
      try {
        return nextResolve(candidate, context);
      } catch (error) {
        if (candidate === target) throw error;
      }
    }
    return nextResolve(target, context);
  },
  // package.json has no "type": src/ is ES modules; saying so saves Node a reparse and a warning.
  load(url, context, nextLoad) {
    if (url.startsWith(srcUrl.href) && url.endsWith(".ts"))
      return nextLoad(url, { ...context, format: "module-typescript" });
    return nextLoad(url, context);
  },
});

// Loaded after the hooks are in place (a static import would be resolved before them).
await import(new URL("../src/server/jobs/main.ts", import.meta.url).href);
