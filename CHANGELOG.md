# Changelog

All notable changes, written for the owner first (what changed for the business), then for developers.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow SemVer.

## [Unreleased]

### Added

- A-04: one set of invented demo data for every prototype screen, anchored at Mon 07/12/2026 17:42, sprint day 12 of 60: cash R$ 8.430, 7 paid orders with an average ticket of R$ 812, the Orders pipeline, the 7-day funnel, the week's finances, the four sprint objectives and the installer's day. A test makes sure the numbers agree on every screen. No real names, phones or addresses.
- A-03: Russian and Brazilian Portuguese. One RU/PT switch, remembered on the device; Russian by default for everyone. Money shows as R$ 1.180,00, dates as 07/12/2026, time in 24 h São Paulo time. A check in CI stops any text that exists in only one language. Decision recorded in `docs/adr/0002-locale-in-cookie.md`.
- A-02: Casa Prumo look and feel as design tokens: dark top bar, light window, white cards, accent blue #1F5FAE (replaceable in one file once the logo colours are final), Inter font with Cyrillic, and the base UI pieces (buttons, cards, tabs, tables, drawers, dialogs, tooltips, toasts). Developers can see them all at `/dev/tokens` (not available in production). Text colours pass the WCAG AA contrast check; the success green is slightly darker than in the mockups for that reason.
- A-01: project scaffold for the Phase A prototype. Next.js 16 (App Router) with TypeScript strict, Tailwind CSS 4, ESLint and Prettier, Vitest unit tests, Playwright smoke tests at 390 px and 1440 px, and GitHub Actions CI that runs all checks on every pull request. Nothing visible for the business yet: a placeholder page only.
