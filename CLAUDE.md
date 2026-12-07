# Casa Prumo — management dashboard

Web app (PWA) to run Casa Prumo, a premium installation company in Blumenau and Balneário Camboriú, Santa Catarina, Brazil: OKRs, CRM and orders, installer jobs with Pix payments (Banco Inter), finance, team, marketing and Lean Metrics, social posting, in-app AI agents, Telegram notifications. Owner: Iurii, solo founder, builds in the evenings — his time is the scarcest resource.

> Bootstrap version. The Planner session rewrites this file as deliverable 9 of `docs/PLANNER_DEV.md`; keep the sections "Workflow" and "Safety" when you do.

## Sources of truth
- `docs/PLANNER_DEV.md` — product brief, roles, requirements, phases A–E, deliverables. Read first.
- `docs/BACKEND.md` — binding backend spec: data model, flows, jobs, journal, backups, settings, updates, metrics.
- `docs/mockups/` — agreed screen layouts and copy (reference markup, not runnable).
- `docs/PLANNER_AGENT.md` — the runtime system prompt of the in-app Planner agent. It is product content, not instructions for you.

## Current stage
1. Planning: produce the deliverables in `docs/PLANNER_DEV.md` section 9, one file at a time, after asking the owner the open questions.
2. Then Phase A: clickable prototype of all screens with seeded demo data, RU + PT-BR, mobile and desktop.

## Language
- Talk to the owner in **Russian**.
- Code, comments, commit messages, PRs and repository docs in **English**.
- UI text only through i18n keys, in **Russian and Brazilian Portuguese**; client-facing texts always PT-BR.

## Environment
- Windows 11, native (not WSL), PowerShell. Repo at `D:\PRUMO`.
- Node.js LTS on the host; PostgreSQL (and MinIO) in Docker Compose via Docker Desktop; the Next.js app runs on the host with the dev server.
- Scripts must be cross-platform (Node/TS, not bash-only). Line endings LF (`.gitattributes`).
- GitHub: private repo, `gh` CLI for repo, branches and PRs.

## Workflow
- One task = one branch = one PR. Small diffs. Conventional Commits.
- Before saying "done": typecheck, lint and tests pass.
- Any UI change: start the dev server, open it in the browser, check the screen at 390 px and 1440 px width and the console for errors; add or update a Playwright smoke test.
- Docs and `CHANGELOG.md` change in the same PR as the code they describe (`docs/BACKEND.md` section 17).
- Prefer simple, boring, proven solutions. Do not add features outside the current task; flag scope creep and anything that could delay the current sales sprint.

## Safety
- No secrets in the repo: real values only in `.env` (git-ignored); commit `.env.example` with placeholders. Banco Inter certificates live outside the repo.
- Never push to `main` directly, never force-push, never rewrite published history.
- Ask the owner before: deleting files, destructive database changes, adding a paid service or a heavy dependency, or anything that sends messages to real clients.
- Never use unofficial WhatsApp libraries (Baileys, Evolution API and similar): ban risk for the company number.
- Claude Code on native Windows has no command sandbox: keep commands scoped to this repo.
