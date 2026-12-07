# ADR 0002 — Language stored in a cookie, no locale in the URL

Status: accepted · 07/12/2026 · task A-03

## Context

The UI exists in Russian and Brazilian Portuguese. The owner and the installer both work in Russian; client-facing texts are always PT-BR. The owner asked for one RU/PT switch that remembers the choice (answer Q4 in `docs/00_questions.md`).

## Decision

- next-intl **without i18n routing**: URLs stay `/goals`, `/m`, … with no `/ru` or `/pt-BR` prefix.
- The switch writes the `NEXT_LOCALE` cookie (one year, `SameSite=Lax`) through a server action and refreshes the page; there is no full reload.
- No cookie yet → Russian, for every role and screen.
- Catalogs live in `src/i18n/messages/<locale>/<namespace>.json`, one namespace per screen task, merged in `src/i18n/messages/index.ts`. `npm run i18n:check` (in CI) fails on keys missing in either locale or unused in `src/`.
- Next.js 16 Cache Components stay on. Reading the cookie makes rendering request-time, so the root layout wraps the app in one `<Suspense>`. Acceptable for a dashboard behind a login.

## Consequences

- Links never need a locale; sharing a link does not force a language on the recipient.
- In Phase B the language moves to the user profile (`users.locale`) and the cookie becomes a cache of it.
- Pages are not statically prerendered per language; not needed for this app.
