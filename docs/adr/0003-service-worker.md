# ADR 0003 — Own small service worker, offline page only

Status: accepted · 13/12/2026 · task A-35

## Context

The app is a PWA (ADR 0001). A-35 adds the offline page (S-30) and the install prompt. The data on almost every screen is personal or financial (clients, phones, addresses, Pix, payouts), and phones get lost. PWA libraries (next-pwa, Serwist) cache pages and API responses by default and add build plugins.

## Decision

- One hand-written file, `public/sw.js`, no library and no build step. Registered from the root layout (`src/features/pwa/service-worker-register.tsx`) in production builds only; in dev any old worker is removed.
- It stores only: the `/offline` page, the hashed `/_next/static/*` files that page references, and the two app icons. Cache name `cp-offline-v1`; older `cp-*` caches are deleted on activate, and files no longer used by `/offline` are dropped on each refresh.
- A redirected answer for `/offline` (for example to a sign-in page once real auth exists) is never kept. Icons are not hashed, so they load network-first and come from the cache only without network.
- Page navigations go to the network; only when the network fails does the worker answer with the cached `/offline`. Nothing else is intercepted: no API, RSC, Server Action, POST or other-origin request, and no response is ever written to the cache from a fetch.
- `/offline` is rendered outside the shell and shows no data. The only things kept in `localStorage` for it are the time of the last load with network and the install-prompt dismissal time.
- `/sw.js` is served with `Cache-Control: no-cache, no-store, must-revalidate`, so a new version reaches phones on the next visit.
- The install prompt uses Chrome's `beforeinstallprompt` where offered, a Share → «На экран „Домой“» hint on iOS, and hides for 14 days after «Не сейчас».
- `src/features/pwa/service-worker.test.ts` runs the worker in a fake scope and fails if it stores or answers anything outside that list.

## Consequences

- Without network the panel shows «Нет сети» instead of the browser's error, never stale client or money data.
- Real offline work for the installer (cached «Hoje» with today's jobs, queued actions) is `LATER` (Phase B or later) and will need its own decision: what is cached, encrypted or not, and how it is wiped on sign-out.
- Browsers register service workers only on HTTPS or `localhost`. Over plain `http://` on home Wi-Fi (`npm run preview:lan`) there is no worker and no install dialog; both work on the VPS with HTTPS.
