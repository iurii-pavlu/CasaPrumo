# Changelog

All notable changes, written for the owner first (what changed for the business), then for developers.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow SemVer.

## [Unreleased]

### Changed

- Top bar and text colour now use the logo ink #24302C and the logo sky blue #C1E5FF is available as a tint (owner decision Q9).

### Added

- A-09: try the prototype on a phone over home Wi-Fi: `npm run preview:lan` prints the address to open. The app has the Casa Prumo icon and can be added to the phone's home screen. See `docs/adr/0001-phone-testing.md`.
- A-08: the AI chat knows which screen it is on. It shows a context line ("Контекст: Заказы и клиенты · спринт 1, день 12"), a ready answer with its source for that screen (Goals, Orders, Finance; a general one elsewhere) and follow-up chips. Any number or row can get a «Обсудить с ИИ» action that opens the chat with that topic. Opens with the button or F2, closes with ✕ or Esc. On phones it is a bottom sheet. Answers are canned until the real assistant (Phase E).
- A-07: shared building blocks for all screens: KPI tiles, key-result progress bars with the OKR score, event cards (new lead, Pix received, risk, complaint, 5★ review), sortable tables with totals and a footnote, status chips, masked phones and keys, a side drawer and toasts. Percentages always show their counts and turn grey when there is too little data. Every screen can show loading, empty and error states; add `?state=loading|empty|error` to a URL to see them. Developers see everything at `/dev/blocks`.
- A-06: the dashboard on a phone. A bottom bar with Цели, Заказы, Монтажи, Финансы and «Ещё» (other sections, Settings, language and a demo role switcher); the chat becomes a round button. Each role sees only its sections: the manager has no Finance, cash, Team, Reports or Settings; the accountant sees Finance and Reports; the contractor sees Goals; the installer goes to the phone app. One permissions table (`src/lib/permissions.ts`) drives all of it.
- A-05: the dashboard frame from the mockups. Blurred coast map behind a light window; dark top bar with the section name, 11 section icons, cash R$ 8.430 (+R$ 980 today), "Пн 07/12 · спринт, день 12 из 60", clock and a gear for Settings; city tabs where Itajaí and Itapema are locked with their launch condition; footer shortcuts and the "Обсудить цифры" chat with demo answers. Keyboard: F1 help, F2 chat, V plain view (no map, remembered), Esc closes the chat and then returns to Goals. Sections show a "в работе" card until their screens are built.
- A-04: one set of invented demo data for every prototype screen, anchored at Mon 07/12/2026 17:42, sprint day 12 of 60: cash R$ 8.430, 7 paid orders with an average ticket of R$ 812, the Orders pipeline, the 7-day funnel, the week's finances, the four sprint objectives and the installer's day. A test makes sure the numbers agree on every screen. No real names, phones or addresses.
- A-03: Russian and Brazilian Portuguese. One RU/PT switch, remembered on the device; Russian by default for everyone. Money shows as R$ 1.180,00, dates as 07/12/2026, time in 24 h São Paulo time. A check in CI stops any text that exists in only one language. Decision recorded in `docs/adr/0002-locale-in-cookie.md`.
- A-02: Casa Prumo look and feel as design tokens: dark top bar, light window, white cards, accent blue #1F5FAE (replaceable in one file once the logo colours are final), Inter font with Cyrillic, and the base UI pieces (buttons, cards, tabs, tables, drawers, dialogs, tooltips, toasts). Developers can see them all at `/dev/tokens` (not available in production). Text colours pass the WCAG AA contrast check; the success green is slightly darker than in the mockups for that reason.
- A-01: project scaffold for the Phase A prototype. Next.js 16 (App Router) with TypeScript strict, Tailwind CSS 4, ESLint and Prettier, Vitest unit tests, Playwright smoke tests at 390 px and 1440 px, and GitHub Actions CI that runs all checks on every pull request. Nothing visible for the business yet: a placeholder page only.
