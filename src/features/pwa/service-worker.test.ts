/**
 * Runs public/sw.js in a fake worker scope and checks the safety rule of
 * A-35: the service worker stores only `/offline`, its static files and the
 * icons, and never stores or answers app pages, API, RSC or Server Action calls.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";

const ORIGIN = "http://localhost:3100";
const source = readFileSync(join(process.cwd(), "public", "sw.js"), "utf8");

const OFFLINE_HTML =
  '<!doctype html><html><head><link rel="stylesheet" href="/_next/static/chunks/app.css"/>' +
  '<link rel="preload" href="/_next/static/media/inter.woff2" as="font"/></head>' +
  '<body><script src="/_next/static/chunks/main.js" async=""></script>Нет сети</body></html>';

type Listener = (event: unknown) => void;

function setup(options: { network?: boolean; offlineRedirects?: boolean } = {}) {
  let online = options.network ?? true;
  const listeners = new Map<string, Listener>();
  const stores = new Map<string, Map<string, Response>>();
  const fetched: string[] = [];
  const key = (input: string | Request) =>
    new URL(typeof input === "string" ? input : input.url, ORIGIN).href;

  const openStore = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    return {
      match: async (input: string | Request) => store.get(key(input))?.clone(),
      put: async (input: string | Request, res: Response) => void store.set(key(input), res),
      keys: async () => [...store.keys()].map((url) => new Request(url)),
      delete: async (input: string | Request) => store.delete(key(input)),
    };
  };

  const scope = {
    self: {} as Record<string, unknown>,
    caches: {
      open: async (name: string) => openStore(name),
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
      match: async (input: string | Request, opts?: { cacheName?: string }) =>
        opts?.cacheName ? openStore(opts.cacheName).match(input) : undefined,
    },
    fetch: async (input: string | Request) => {
      const url = key(input);
      fetched.push(url);
      if (!online) throw new TypeError("Failed to fetch");
      if (url.endsWith("/offline")) {
        const res = new Response(OFFLINE_HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
        // A browser sets `redirected` when fetch followed a redirect (e.g. to a sign-in page).
        if (options.offlineRedirects) Object.defineProperty(res, "redirected", { value: true });
        return res;
      }
      return new Response(`body of ${url}`, { headers: { "content-type": "text/plain" } });
    },
    URL,
    Request,
    Response,
    Set,
    Promise,
    TypeError,
    Error,
  };
  scope.self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  runInNewContext(source, scope);

  async function dispatch(type: string, extra: Record<string, unknown> = {}) {
    const waits: Promise<unknown>[] = [];
    let responded: Promise<Response> | null = null;
    listeners.get(type)!({
      ...extra,
      waitUntil: (p: Promise<unknown>) => waits.push(p),
      respondWith: (p: Promise<Response>) => (responded = p),
    });
    await Promise.all(waits);
    return responded as Promise<Response> | null;
  }

  const fetchEvent = (
    url: string,
    init: { mode?: RequestMode; method?: string; headers?: HeadersInit } = {},
  ) => {
    const request = new Request(new URL(url, ORIGIN), {
      method: init.method ?? "GET",
      headers: init.headers,
    });
    // `mode` cannot be set to "navigate" through the constructor; expose it like a browser does.
    Object.defineProperty(request, "mode", { value: init.mode ?? "cors" });
    return dispatch("fetch", { request });
  };

  const storedUrls = () => [...stores.values()].flatMap((s) => [...s.keys()]).sort();

  /** Puts a file in the cache as an older build would have left it. */
  const seed = async (path: string) =>
    (await openStore("cp-offline-v1")).put(path, new Response("old build"));

  return {
    seed,
    dispatch,
    fetchEvent,
    storedUrls,
    fetched,
    goOffline: () => (online = false),
  };
}

describe("service worker (public/sw.js)", () => {
  let sw: ReturnType<typeof setup>;

  beforeEach(async () => {
    sw = setup();
    await sw.dispatch("install");
    await sw.dispatch("activate");
  });

  it("stores only /offline, its static files and the icons", () => {
    expect(sw.storedUrls()).toEqual(
      [
        `${ORIGIN}/_next/static/chunks/app.css`,
        `${ORIGIN}/_next/static/chunks/main.js`,
        `${ORIGIN}/_next/static/media/inter.woff2`,
        `${ORIGIN}/icons/icon-192.png`,
        `${ORIGIN}/icons/icon-512.png`,
        `${ORIGIN}/offline`,
      ].sort(),
    );
  });

  it("passes app pages through the network when online and stores nothing", async () => {
    const before = sw.storedUrls();
    const res = await sw.fetchEvent("/finance", { mode: "navigate" });
    expect(await res!.text()).toBe(`body of ${ORIGIN}/finance`);
    expect(sw.storedUrls()).toEqual(before);
  });

  it("answers a navigation with the cached /offline page when there is no network", async () => {
    sw.goOffline();
    const res = await sw.fetchEvent("/goals", { mode: "navigate" });
    expect(await res!.text()).toContain("Нет сети");
  });

  it("never touches API, RSC, Server Action or other-origin requests", async () => {
    expect(await sw.fetchEvent("/api/orders")).toBeNull();
    expect(await sw.fetchEvent("/finance?_rsc=abc", { headers: { RSC: "1" } })).toBeNull();
    expect(await sw.fetchEvent("/orders", { method: "POST", mode: "navigate" })).toBeNull();
    expect(await sw.fetchEvent("https://example.com/x.js")).toBeNull();
  });

  it("serves static files from the cache only when /offline needs them", async () => {
    sw.goOffline();
    const hit = await sw.fetchEvent("/_next/static/chunks/main.js");
    expect(await hit!.text()).toBe(`body of ${ORIGIN}/_next/static/chunks/main.js`);
    await expect(sw.fetchEvent("/_next/static/chunks/other.js")).rejects.toThrow();
  });

  it("refreshes /offline on request and drops files the page no longer uses", async () => {
    await sw.seed("/_next/static/chunks/old-build.js");
    expect(sw.storedUrls()).toContain(`${ORIGIN}/_next/static/chunks/old-build.js`);
    await sw.dispatch("message", {
      data: { type: "cache-offline" },
      source: { postMessage: () => undefined },
    });
    expect(sw.storedUrls()).not.toContain(`${ORIGIN}/_next/static/chunks/old-build.js`);
  });

  it("never keeps a redirected answer as /offline", async () => {
    const redirected = setup({ offlineRedirects: true });
    await redirected.dispatch("install");
    expect(redirected.storedUrls()).not.toContain(`${ORIGIN}/offline`);
  });

  it("loads icons from the network first and from the cache only without network", async () => {
    const online = await sw.fetchEvent("/icons/icon-192.png");
    expect(await online!.text()).toBe(`body of ${ORIGIN}/icons/icon-192.png`);
    const fetchedBefore = sw.fetched.length;
    sw.goOffline();
    const offline = await sw.fetchEvent("/icons/icon-192.png");
    expect(sw.fetched.length).toBe(fetchedBefore + 1);
    expect(await offline!.text()).toBe(`body of ${ORIGIN}/icons/icon-192.png`);
  });

  it("falls back to a bilingual page when nothing was cached", async () => {
    const cold = setup({ network: false });
    await cold.dispatch("install");
    const res = await cold.fetchEvent("/m", { mode: "navigate" });
    expect(res!.status).toBe(503);
    expect(await res!.text()).toContain("Sem conexão");
  });
});
