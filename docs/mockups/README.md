# Mock-ups (reference only)

These files come from the owner's design canvas. They are the agreed look and content of the dashboard: layout, components, copy (Russian UI, Portuguese installer app) and consistent demo data. They use the canvas runtime (`<x-dc>`, `{{ }}` bindings, `<sc-for>`, `<sc-if>`), so they do not run as plain pages. Read them as a spec; build the real screens in Next.js.

| File | Screen |
|---|---|
| `Main.dc.html` | Goals — OKRs and weekly tasks (owner home) |
| `Market.dc.html` | Orders — KPI strip, pipeline, client drawer |
| `Quote.dc.html` | Quote calculator with margin and low-ticket warning |
| `Billboard.dc.html` | Marketing — city card, events feed, channels |
| `Metrics.dc.html` | Metrics — Lean Metrics, AI visibility card |
| `Workshop.dc.html` | Installer phone app (PT-BR): job → start → Pix → paid |
| `WorkshopChat.dc.html` | Same, with the work-only AI chat open |
| `Log.dc.html` | Reports — activity journal and backups |
| `Settings.dc.html` | Settings — AI connections, Telegram, notification rules |
| `Server.dc.html` | Settings — server health and in-app updates |

Shared shell on every desktop screen: blurred map background, app window with dark header (#26313B), section dock, cash and sprint day, city tabs (future cities locked), footer shortcuts and the bottom-right "Обсудить цифры" chat button.
