# Casa Prumo — management dashboard

Web app (PWA) to run Casa Prumo, an installation company in Blumenau and Balneário Camboriú (SC, Brazil).
Current stage: **Phase A**, a clickable prototype with demo data. See `docs/06_roadmap.md` once merged, and `CLAUDE.md` for conventions.

## Requirements

- Node.js 24 LTS (`.nvmrc`; Node 22 also works) and npm
- Windows 11, macOS or Linux; all scripts are cross-platform (no bash needed)

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies |
| `npm run dev` | Dev server on http://localhost:3000 |
| `npm run preview:lan` | Build and serve on the home Wi-Fi; prints the address to open on a phone |
| `npm run dev:lan` | Dev server on the home Wi-Fi (live reload) |
| `npm run check` | Typecheck, lint, format check and unit tests (run before every PR) |
| `npm run test:e2e` | Build, start and run Playwright smoke tests at 390 px and 1440 px |
| `npm run format` | Format code with Prettier |
| `npm run i18n:check` | Fail on translation keys missing in RU or PT-BR, or unused |

The first `npm run test:e2e` on a new machine needs the browser: `npx playwright install chromium`.

## Test on a phone

1. Phone and PC on the same Wi-Fi.
2. `npm run preview:lan` and open the printed `http://192.168.x.x:3000` on the phone.
3. Windows asks once to allow Node.js on private networks: allow it.
4. Optional: browser menu → "Add to home screen" for an app icon.

Details: `docs/adr/0001-phone-testing.md`.

## Layout

```
src/app/          routes (Next.js App Router)
src/app/(shell)/   owner dashboard routes inside the shell
src/components/shell/  top bar, dock, city tabs, footer, chat panel
src/config/       section list (dock order, colours, icons)
src/components/blocks/  shared business blocks (KPI tile, KR bar, event card, table, states); see /dev/blocks
src/components/ui/  shadcn/ui primitives (added by hand from upstream; see components.json)
src/styles/       design-token helpers (contrast check)
src/i18n/         next-intl config, locale cookie, messages/<locale>/<namespace>.json
src/demo/         Phase A demo seed + selectors (single source of numbers)
src/lib/          shared helpers (money, dates)
tests/e2e/        Playwright smoke tests
docs/             product brief, backend spec, mockups, planning deliverables
```

Design tokens live in `src/app/globals.css` (`--cp-*`); open `/dev/tokens` and `/dev/blocks` in dev to see them (production builds hide `/dev/*` unless `CP_DEV_PAGES=1`, which only the Playwright server sets).

`AGENTS.md` is written by `next dev` with Next.js notes for coding agents; keep it committed.
