import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * B-10: "role_permissions checked on every route and action". Every page,
 * route handler and server action of the app either calls a gate
 * (`guardPage`, `authorize`) or is on the short public list below. A new
 * screen without a gate fails here before it can ship.
 */

const APP = join(process.cwd(), "src", "app");
const SRC = join(process.cwd(), "src");

/** Open without signing in (docs/plans/phase-b.md B-10); /sw.js and the icons are static files. */
const PUBLIC_PAGES = new Set([
  "login/page.tsx",
  "login/2fa/page.tsx",
  "reset/page.tsx",
  "reset/new/page.tsx",
  "invite/page.tsx",
  "offline/page.tsx",
]);

/** Server actions that must work signed out: sign-in, reset, sign-out, and the language cookie. */
const PUBLIC_ACTION_FILES = new Set(["features/auth/actions.ts", "i18n/actions.ts"]);

/**
 * Route handlers open without signing in. `q/[token]`: the quote PDF link a
 * client opens (B-16); the token is an HMAC-signed, expiring capability.
 * `api/webhooks/inter/[secret]/pix`: Banco Inter's Pix notice (B-24b); the
 * shared secret in the path, the proxy's mTLS check and the bank's own record
 * of each Pix decide, never a session. `api/webhooks/manychat`: the Instagram
 * bot's steps (C-09); the shared secret in the Authorization header decides.
 * `api/health`: the container check, the
 * reverse proxy and the uptime monitor (B-38a); it answers one word, ok or
 * unavailable, and reads nothing but `select 1`.
 */
const PUBLIC_ROUTES = new Set([
  "q/[token]/route.ts",
  "api/webhooks/inter/[secret]/pix/route.ts",
  "api/webhooks/manychat/route.ts",
  "api/health/route.ts",
]);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

const rel = (root: string, file: string) => relative(root, file).split(sep).join("/");
/** Route groups like `(shell)` do not change the address. */
const route = (file: string) => rel(APP, file).replace(/\([^)]+\)\//g, "");

describe("every route and action has a gate (B-10)", () => {
  const files = walk(APP);

  it("pages and layouts call guardPage, unless public", () => {
    const pages = files.filter((f) => /\/(page|layout)\.tsx$/.test(f));
    expect(pages.length).toBeGreaterThan(30);
    const open = pages.filter((f) => {
      const path = route(f);
      if (path === "layout.tsx" || PUBLIC_PAGES.has(path)) return false;
      return !/await guardPage\(/.test(readFileSync(f, "utf8"));
    });
    expect(open.map(route)).toEqual([]);
  });

  it("the guard runs before the page reads any data", () => {
    const late = files
      .filter((f) => /\/page\.tsx$/.test(f))
      .filter((f) => {
        const source = readFileSync(f, "utf8");
        const guard = source.indexOf("await guardPage(");
        const data = source.indexOf("repositories()");
        return data !== -1 && (guard === -1 || guard > data);
      });
    expect(late.map(route)).toEqual([]);
  });

  it("route handlers call authorize", () => {
    const handlers = files.filter((f) => /\/route\.ts$/.test(f));
    const open = handlers.filter(
      (f) => !PUBLIC_ROUTES.has(route(f)) && !/await authorize(Route)?\(/.test(readFileSync(f, "utf8")),
    );
    expect(open.map(route)).toEqual([]);
  });

  it("server actions call authorize, unless public", () => {
    const actions = walk(SRC).filter(
      (f) => /\.tsx?$/.test(f) && /^["']use server["'];?/m.test(readFileSync(f, "utf8")),
    );
    const open = actions.filter(
      (f) =>
        !PUBLIC_ACTION_FILES.has(rel(SRC, f)) && !/await authorize(Route)?\(/.test(readFileSync(f, "utf8")),
    );
    expect(open.map((f) => rel(SRC, f))).toEqual([]);
  });
});
