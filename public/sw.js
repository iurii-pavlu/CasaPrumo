/*
 * Casa Prumo service worker (A-35, docs/adr/0003-service-worker.md).
 *
 * Deliberately small and hand-written, no PWA library. It does exactly two things:
 *  1. When a page navigation fails because there is no network, it answers with
 *     the cached `/offline` page.
 *  2. It keeps the files that `/offline` itself needs (hashed `/_next/static/*`
 *     files and the app icons) so that page renders without network.
 *
 * Safety rule: nothing else is ever cached. No app page, no API or RSC response,
 * no Server Action, nothing with client, money or personal data. `/offline` is
 * rendered outside the shell and contains no data. Every other request goes to
 * the network untouched.
 */
const VERSION = "v1";
const CACHE = `cp-offline-${VERSION}`;
const OFFLINE_URL = "/offline";
const ICONS = ["/icons/icon-192.png", "/icons/icon-512.png"];
const STATIC_PREFIX = "/_next/static/";

/** Same-origin `/_next/static/` URLs referenced by the offline page's HTML. */
function staticAssets(html) {
  const found = new Set();
  const pattern = /["'(](\/_next\/static\/[^"'()\s]+)/g;
  let match;
  while ((match = pattern.exec(html))) found.add(match[1].replace(/&amp;/g, "&"));
  return [...found];
}

/** Fetches `/offline` and its files and replaces the cache contents with them. */
async function cacheOfflinePage() {
  const response = await fetch(OFFLINE_URL, { cache: "reload", credentials: "same-origin" });
  const type = response.headers.get("content-type") ?? "";
  // A redirect (e.g. to a sign-in page once real auth exists) is never kept as `/offline`.
  if (!response.ok || response.redirected || !type.includes("text/html")) {
    throw new Error(`offline page: ${response.status}`);
  }
  const html = await response.clone().text();
  const assets = staticAssets(html);
  const cache = await caches.open(CACHE);
  const keep = new Set([OFFLINE_URL, ...ICONS, ...assets].map((p) => new URL(p, self.location.origin).href));
  await Promise.allSettled(
    [...ICONS, ...assets].map(async (path) => {
      // Hashed build files never change, so a kept copy is reused; icons are not hashed and are fetched again.
      if (path.startsWith(STATIC_PREFIX) && (await cache.match(path))) return;
      const res = await fetch(path, { credentials: "same-origin" });
      if (res.ok) await cache.put(path, res);
    }),
  );
  await cache.put(OFFLINE_URL, response);
  // Drop files of older builds so the cache never grows.
  for (const request of await cache.keys()) {
    if (!keep.has(request.url)) await cache.delete(request);
  }
}

/** Last resort when even the cached page is missing: bilingual plain text. */
function bareOfflineResponse() {
  const body =
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Casa Prumo</title><body style="font-family:system-ui;padding:24px;color:#24302C">' +
    "<h1>Нет сети · Sem conexão</h1><p>Проверьте интернет и обновите страницу.<br>Verifique a internet e atualize a página.</p>";
  return new Response(body, { status: 503, headers: { "content-type": "text/html; charset=utf-8" } });
}

async function offlineResponse() {
  const cached = await caches.match(OFFLINE_URL, { cacheName: CACHE });
  return cached ?? bareOfflineResponse();
}

self.addEventListener("install", (event) => {
  // A failed first fetch must not block the install; the page asks again later.
  event.waitUntil(
    cacheOfflinePage()
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("cp-") && name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

// The page asks to refresh the cached `/offline` (first load, language switch).
self.addEventListener("message", (event) => {
  if (event.data?.type !== "cache-offline") return;
  event.waitUntil(
    cacheOfflinePage()
      .then(() => event.source?.postMessage({ type: "offline-cached" }))
      .catch(() => undefined),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    // Network only; the response is never stored.
    event.respondWith(fetch(request).catch(() => offlineResponse()));
    return;
  }

  if (ICONS.includes(url.pathname)) {
    // Icons are not hashed: network first, the kept copy only without network.
    event.respondWith(
      fetch(request).catch(() =>
        caches
          .match(request, { cacheName: CACHE })
          .then((hit) => hit ?? Promise.reject(new TypeError("offline"))),
      ),
    );
    return;
  }

  if (url.pathname.startsWith(STATIC_PREFIX)) {
    // Only hashed files already kept for `/offline` come from the cache.
    event.respondWith(caches.match(request, { cacheName: CACHE }).then((hit) => hit ?? fetch(request)));
  }
});
