# ADR 0010 — Permissions on the server

Status: accepted · 15/12/2026 · task B-10

## Context

PLANNER_DEV §4: permissions are enforced on the server, per module (view / edit / export), from the role matrix (`role_permissions`, BACKEND §2, §7). After B-08 the panel had a real sign-in, but the pages did not ask for it: a page loaded its data on the server and only the browser hid it from a role (the Phase A `SectionGate`), so the data was already in the page sent to anyone. The demo role picker still decided who was looking. ADR 0008 left for B-10: guard every request through `getCurrentSession`, treat a lookup error as signed out, read the role from the session, refuse the demo in production.

## Decision

**Two gates, called first.** `src/server/access/` has `guardPage(rule)` for pages and layouts and `authorize(module, action)` for route handlers and server actions. Both read the request once (`requestAccess`, React `cache`): the session (`getCurrentSession`, which also slides the 12 h deadline and refuses deactivated people), then the matrix. A page calls the gate before it reads any data; a unit test (`routes.test.ts`) walks `src/app` and fails a page, layout, route handler or server action without a gate (or with the gate after `repositories()`), apart from the public list.

**Rules.** A page names a module of the matrix (view by default; `orders/new` needs edit), `ownerOnly` for the owner's screens inside a shared module (the Planner plan and the Friday review), `installerApp` for `/m` (installers and the owner), or `signedIn` (the shell frame, the developer pages). Signed out: redirect to `/login` (an API answers 401). Not allowed: redirect to the person's home (the role's usual home if still allowed, else the first module it may open; installers `/m`), or 404 when there is none, so a redirect never loops; an API answers 403. Public without sign-in: `/login`, `/login/2fa`, `/reset`, `/reset/new`, `/invite` (B-12a), `/offline`, `/sw.js`, the manifest and icons, and the sign-in and language server actions.

**The matrix comes from the database on every request** (65 rows at most), so an edit in Settings (B-12) applies at once. Migration `0011_default_role_permissions.sql` inserts the defaults of `rolePermissionRows()` (PLANNER_DEV §4, manager narrowed in A-28b) and keeps rows that exist; the seed adds missing rows only; an integration test checks the rows equal the code. A missing row is no access. Two rules sit above the rows: the owner has every right (no edit can lock the owner out) and Settings is the owner's (BACKEND §16). Quote pricing (B-15) now checks Orders edit in the matrix instead of a fixed role list.

**The browser gets the person from the server.** The `(shell)` and `/m` layouts pass the signed-in person to a `ViewerProvider`; `useDemoRole` and `useDemoViewer` return that person, the role picker, the footer's «Демо-данные» menu and the installer's «В панель владельца (демо)» link disappear. Screens keep hiding what a role should not see, but that is now presentation only.

**Demo only where it cannot leak.** The demo has no sign-in. It is refused with `CP_DATA_SOURCE=db` (real data) whatever `CP_AUTH_MODE` says, and on a production build unless asked for by name: `CP_AUTH_MODE=demo` (the Playwright smoke run) or `VERCEL=1` (the Phase A phone preview, which Vercel sets itself; the VPS never has it). A server whose `.env` lost its sign-in settings stops with an error instead of opening the panel.

**Redirects while streaming.** The root layout wraps everything in `<Suspense>` (the language cookie), so a page's redirect arrives as part of a streamed 200 response that the browser follows; the response carries no data of the page. Route handlers answer real 401/403 codes.

## Not in B-10

- Row-level access (an installer's own jobs, a contractor's own campaigns and posts, own tasks for the manager): repository filter and Postgres RLS, B-11. Contractor work (ads / content) has no column yet, so a signed-in contractor does not see Social until B-11/B-12 adds it.
- Margin and other owner-only fields inside a module (B-19 uses `guardPage`'s person with `canSeeMargin`), partner terms (B-42).
- B-12c: the owner edits the matrix in Settings → «Пользователи и права», but only to narrow a cell below the defaults of PLANNER_DEV §4 and to give it back (`setPermission`, `restoreDefaultPermissions`, journalled); never to widen it, because the row-level rules (B-11) are fixed per role. The owner's column and Settings stay fixed. The dock and the bottom bar follow the stored rows (`pagesOf` → `Viewer.pages`). Buttons inside a screen still hide by the role defaults; the server is the check for edit and export.
- The 2FA code (B-09): until then a session exists right after the password; B-09 adds the pending-2FA state the gates must refuse.
- No journal entry for a refused request yet (a flood would flood the journal); B-32 can alert on repeated 403s.

## Consequences

- Every page with the sign-in now renders per request (it reads the session); in the demo the pages also render per request, because the mode is read per request, not at build time.
- New rule for every new screen: call `guardPage` (or `authorize`) first; CI fails otherwise.
- No new `.env` variables. `CP_AUTH_MODE=demo` must be set wherever a production build should run the demo outside Vercel.

## Later changes to the defaults

- C-01 (27/12/2026, Phase C plan approved by the owner): the manager may edit Marketing, to create and close ad campaigns. Migration `0045_campaigns.sql` sets `can_edit` on that row; a manager whose view of Marketing the owner took away stays without it. The owner can switch it off in Settings → «Пользователи и права».
