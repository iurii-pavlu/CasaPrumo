/**
 * Lets plain Node run app modules from scripts (B-04, `npm run db:seed`):
 * resolves the `@/` alias to src/ and extensionless relative imports to their
 * `.ts` file, as the bundler does for the app. Node strips the types itself
 * (Node ≥ 22.18). Used as `node --import ./scripts/ts-paths.mts <script>`.
 * No dependency; works on Windows.
 */
import { statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const src = new URL("../src/", import.meta.url);

function isFile(url: string): boolean {
  try {
    return statSync(fileURLToPath(url)).isFile();
  } catch {
    return false;
  }
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    let base: string | null = null;
    if (specifier.startsWith("@/")) base = new URL(specifier.slice(2), src).href;
    // Only our own TypeScript: packages in node_modules resolve as usual (a CommonJS package such
    // as grammy cannot take the file: URL this would hand it).
    else if (/^\.{1,2}\//.test(specifier) && context.parentURL?.startsWith(src.href))
      base = new URL(specifier, context.parentURL).href;
    if (base) {
      const found = [base, `${base}.ts`, `${base}/index.ts`].find(isFile);
      if (found) return nextResolve(found, context);
    }
    return nextResolve(specifier, context);
  },
  // App files are ES modules in TypeScript; saying so spares Node a guess and a warning.
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".ts"))
      return nextLoad(url, { ...context, format: "module-typescript" });
    return nextLoad(url, context);
  },
});
