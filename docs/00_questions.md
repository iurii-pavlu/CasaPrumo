# 00 — Open questions for the owner

> **Кратко (RU).** Это 14 вопросов к Iurii перед планированием, самые важные первыми.
> У каждого вопроса есть вариант по умолчанию: если ответа нет, планирование идёт с ним.
> Вопросы 1–5 влияют на объём и сроки Phase A и на то, успеет ли панель помочь текущему 60-дневному спринту.
> Вопросы 6–9 закрывают противоречия в документах (путь к репозиторию, XP/unlock, нумерация разделов, цвета логотипа).
> Вопросы 10–14 нужны позже (хостинг, домен, ClickUp, ревью), но дешевле решить их сейчас.
> Iurii ответил 07/12/2026: Phase A делим на A1/A2, сроков нет, ClickUp не переносим, язык — постоянный переключатель RU/PT,
> разработка локально, VPS в Бразилии позже. Ответы и решения — в разделе «Answers» в конце файла.

Status: **answered by the owner on 2026-12-07** (see "Answers" at the end).

How to answer: reply with the question number and an option letter, or "ok" to accept the default.

---

## A. Scope and timing (affect the roadmap most)

### Q1. Phase A size vs the sales sprint
`PLANNER_DEV.md` §8 asks for a clickable prototype of **all** screens, **every role**, mobile + desktop, RU + PT-BR. That is roughly 35–45 screens and, at ≤ 1 day per task, likely 4–6 weeks of evenings to review. The priority features that help the sprint (quote calculator, review requests, follow-ups) only arrive in Phase B.

- **A.** Phase A in two slices. **A1** (first, ~2 weeks): shell + Goals, Orders + Quote, Jobs (installer phone), Metrics, Marketing — the screens that serve the OKRs and already have mockups. **A2** (later, can overlap with Phase B): Finance, Team, Partners, Mailing, Social, Settings, Reports, contractor and accountant panels, in plain-view quality.
- **B.** Full Phase A as written before any Phase B work.
- **C.** Minimal Phase A (shell + installer phone + Orders/Quote only), then straight to Phase B.

**Default: A.** The phone-test gate is reached sooner, and the rest is still prototyped before it is built.

### Q2. When must something real be usable?
The sprint is 60 days (day 12 on 07/12/2026 in the mockups → started ~26/11/2026, ends ~24/01/2027). Is it acceptable that the panel is used for real orders only **after** this sprint, or do you want one priority feature (e.g. the quote calculator with PDF) live before ~mid-January, even before the full Phase B core?

- **A.** After the sprint is fine; follow phases A → B in order.
- **B.** Ship the quote calculator (PDF + wa.me, no login beyond the owner, no DB beyond quotes) as an early slice of Phase B right after A1.

**Default: A**, and the exact sprint start date is taken as 26/11/2026 (please correct it).

### Q3. Screens with no mockup
Mockups exist for Goals, Orders, Quote, Marketing, Metrics, installer phone (+ chat), Reports (journal/backups), Settings (AI/Telegram/notifications), Server. There are none for: Jobs schedule (desktop), Finance, Team, Partners, Mailing, Social, contractor panel, accountant view, login/2FA, "More" menu on mobile.

- **A.** I design them in `03_screens.md` using the same components and the existing demo data; you review the spec, not pictures.
- **B.** You will add canvas mockups for them first.

**Default: A.**

### Q4. Who tests the prototype on a phone, and in which language?
The installer app is PT-BR by default. Your installer today is your father.

- Which phone (Android model / approximate year) and browser will he use? This sets the performance budget.
- Should his app default to **RU** with a PT-BR switch, or PT-BR as the spec says?

**Default:** a mid-range Android from ~2020 with Chrome; installer UI defaults to the user's `locale` setting, seeded as PT-BR, with the RU/PT switch available.

### Q5. Mockup runtime (`support.js`)
All `docs/mockups/*.dc.html` load `./support.js`, which is not in the repo, so they do not render. Can you add the file (or PNG screenshots of each mockup at 390 and 1440 px)?

- **A.** I'll add `support.js` / screenshots.
- **B.** Not needed; read the markup as a spec.

**Default: B** (markup is enough to plan; screenshots would make the Phase A review faster).

---

## B. Contradictions in the docs (I propose fixes in the planning PR)

### Q6. Repository path on Windows
`CLAUDE.md` says the repo is at `D:\PRUMO`; `PLANNER_DEV.md` §7 says `C:\dev\casa-prumo` (outside OneDrive).

**Default:** `D:\PRUMO` is correct (it is the newer file and matches your local folder). I update §7 and keep the "outside OneDrive" note. Please confirm `D:\PRUMO` is not inside a OneDrive / Google Drive synced folder.

### Q7. "XP rules, unlock rules" in Settings
§5.1 lists "XP rules, unlock rules" in Settings, but §3 forbids game language (no XP, no "unlocking").

**Default:** replace them with **grade and target rules** (§5.6) and **city launch rules** (§3.2). No XP concept anywhere in the product.

### Q8. Section numbering and counts
- `PLANNER_DEV.md` §5 goes 5.12 → 5.16 → 5.17 → 5.13 → 5.14 → 5.15.
- `BACKEND.md` has no section 15 (14 → 16).
- §3.3 says "10 section icons", but §3.1 and the mockup dock have **11** sections (Goals, Orders, Jobs, Finance, Team, Marketing, Social, Partners, Mailing, Metrics, Reports).

**Default:** reorder `PLANNER_DEV.md` §5 into numeric order **without** renumbering (other docs cite 5.16/5.17); keep `BACKEND.md` numbers and add "15. Reserved" so cross-references stay valid; change "10" to "11 section icons". These edits go into the planning PR as a separate commit.

### Q9. Brand colours
The spec uses accent `#1F5FAE` "until the logo colours are provided". The logo uses dark slate-green ink **`#24302C`** on light sky blue **`#C1E5FF`**; there is no strong accent colour in it.

- **A.** Top bar and text ink = `#24302C` (logo ink, close to the mockups' `#26313B`); light tint = `#C1E5FF`; keep `#1F5FAE` as the action/link accent (it sits well with the sky blue).
- **B.** Keep the mockup palette exactly (`#26313B`, `#1F5FAE`) and use the logo only as an image.
- **C.** You will provide a brand palette.

**Default: A.** Also: the logo file is named `green white new business logo-1.png`; I propose to keep it and later copy it to `public/brand/logo.png` (no deletion) in the scaffold task.

---

## C. Infrastructure and process (needed later, cheap to decide now)

### Q10. Testing the prototype on your phone
Phase A is static (no backend), so it can be shown without a server.

- **A.** Your phone on the same Wi-Fi opens the dev server on your PC (`http://<pc-ip>:3000`). Free, nothing to set up, works only at home.
- **B.** A free static host for a private preview link: Cloudflare Pages (free tier allows commercial use) behind Cloudflare Access (free tier, email login). `UNVERIFIED` — limits to be checked in `05_architecture.md`.
- **C.** Vercel Hobby — not recommended: its free plan is for non-commercial use (`UNVERIFIED`, check terms).

**Default: A** for development; I will ask again before setting up B.

### Q11. Production VPS and domain (Phase B)
- Domain: is the panel on a subdomain of your current site (GoDaddy Airo), e.g. `painel.<your-domain>`?
- VPS region: São Paulo (lower latency, usually pricier) or Europe/US (cheaper)? Any provider you already pay for?

**Default:** a subdomain of the current domain; `05_architecture.md` compares 2–3 VPS options with São Paulo latency and monthly price, and nothing is bought without your approval.

### Q12. ClickUp data
Appendix A gives the schema. Can you export the two lists (CSV/JSON) and keep it locally for the Phase B migration dry run? It contains real client data (LGPD), so it must never be committed.

**Default:** plan the mapping from Appendix A only; the real export is used later, locally, from a git-ignored folder.

### Q13. Price list for the quote calculator
The calculator and demo data need services with base prices, units and modifiers (high ceiling, porcelain, urgent, travel fee by city/day). Is there a current price table you can share (numbers only, no client data)?

**Default:** demo prices are derived from the `Quote.dc.html` mockup and marked as demo; real prices are entered in Settings in Phase B.

### Q14. How you review the planning deliverables
The brief asks for one PR "docs: planning deliverables" with ~12 files (≈ 3–5 hours of reading).

- **A.** One PR, one commit per file, with a 3–5 line RU summary in the thread after each file; you can comment per file.
- **B.** Two PRs: (1) `00`–`03` product and screens — enough to start Phase A after `06_roadmap.md`; (2) `04`–`07`, runbooks, repo setup.

**Default: A** (as you asked), but `06_roadmap.md` is written right after `03_screens.md` so you can approve Phase A earlier.

---

## Answers

Owner's answers, 2026-12-07. These decisions override the defaults above.

| # | Decision |
|---|---|
| 1 | **A.** Phase A in two slices: A1 (shell, Goals, Orders + Quote, installer phone, Metrics, Marketing), then A2 (remaining sections, plain-view quality, may overlap with Phase B). |
| 2 | No deadline tied to the sprint. Goal: finish the product; it is connected to the real business later. Phases run in order A → B → … |
| 3 | OK: screens without mockups are designed in `03_screens.md` from the existing components and demo data. |
| 4 | The installer (father) uses **RU**. Every role, installer included, gets a **permanent RU/PT switch**; the choice is saved per user (`users.locale`) and kept. Seed locale for installers: PT-BR. Phone model not given: assume a mid-range Android (~2020) with Chrome. |
| 5 | The owner provided a PDF render of the mockups (11 pages: Goals, Orders, Quote, Marketing + AI chat, installer phone, installer chat, Reports, Settings AI/Telegram/notifications, Settings server, Metrics ×2). Kept outside git in the project files as `planning/mockups.pdf`; the `.dc.html` markup stays the source of copy and data. |
| 6 | `D:\PRUMO` is correct. Fixed in `PLANNER_DEV.md` §7. |
| 7 | Remove all game concepts. Only the interface style comes from the game; the product is a real business tool. "XP rules, unlock rules" replaced in §5.1. |
| 8 | OK. `PLANNER_DEV.md` §5 put in numeric order (5.16, 5.17 moved after 5.15); "11 section icons"; `BACKEND.md` got "15. Reserved". |
| 9 | OK, option A: ink/top bar `#24302C`, tint `#C1E5FF`, action accent `#1F5FAE`. |
| 10 | **A.** Phone testing over home Wi-Fi from the dev server. Hosting with a domain comes later, for the finished dashboard. |
| 11 | Build and run locally for now. Later the owner buys a VPS in Brazil and deploys there. |
| 12 | **ClickUp is dropped entirely:** no migration. `PLANNER_DEV.md` §5.15, Phase B and deliverable 5 updated; Appendix A stays as a reference for statuses and fields only. |
| 13 | Yes: demo prices come from the `Quote` mockup. |
| 14 | OK, option A: one PR, one commit per file; `06_roadmap.md` written right after `03_screens.md`. |
