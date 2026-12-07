# Phase A · slice A1 — phone check

Roadmap task A-18. Slice A1 is done when the owner has tried these screens on **both phones** over home Wi-Fi and listed the fixes at the end of this file. Everything is demo data; nothing is sent to anyone.

## 1. Start the prototype on the PC

1. In `D:\PRUMO`: `git pull`, then `npm ci` (first time or after a dependency change).
2. `npm run preview:lan`. It builds the app and prints addresses such as `http://192.168.0.12:3000`.
3. Windows may ask to allow Node.js through the firewall: allow it for **private networks** only (see `docs/adr/0001-phone-testing.md`).
4. On each phone, connected to the same Wi-Fi, open the printed address.
5. Optional: "Add to home screen" (Android: Chrome menu; iPhone: Safari share button). The app opens full-screen with the Casa Prumo icon.

Both phones start in **Russian**. Check Portuguese with the RU/PT switch at the end of each block.

## 2. Owner phone (Iurii)

Role: owner (default). Bottom bar: Цели, Заказы, Монтажи, Финансы, «Ещё».

### Цели `/goals`
- [ ] Sprint card: day 12 of 60, average OKR 0,53, launch conditions for Itajaí and Itapema.
- [ ] Four objectives with key results; tap a key result, record a check-in, see it saved.
- [ ] Tasks of the week: tap a task to move its status; «+ задача» adds one.

### Заказы `/orders`
- [ ] KPI tiles: leads 14, conversion 36% (5 из 14), average ticket R$ 812, paid 7 of 25.
- [ ] Pipeline: column selector on the phone; open a client; move an order with «Переместить в…».
- [ ] Moving to «Потерян» asks the reason; moving to «Сдано и оплачено» without Pix asks to confirm.
- [ ] Search by name or phone.

### Смета `/orders/quote/0151`
- [ ] Patrícia, R$ 530; the amber warning below R$ 750 with upsells; one tap adds them and recalculates.
- [ ] Toggle high ceiling / porcelain / urgent; the total changes.
- [ ] «PDF на португальском» opens the preview; «Отправить в WhatsApp» only shows the link.

### Маркетинг (`/marketing`, via «Ещё»)
- [ ] Switch the city tab to Блуменау: leads 9, CAC R$ 100, totals R$ 2.535, ROAS 8,5.
- [ ] The city stays selected after going to another section and back.
- [ ] «Открыть заявку» opens Marcos's record; tap «Meta Ads» in the table to see its campaigns.
- [ ] Tables scroll sideways on the phone.

### Метрики (`/metrics`, via «Ещё»)
- [ ] Main metric 36%, +7 p.p., the trend chart is readable.
- [ ] Three alerts; «Создать эксперимент» opens Эксперименты.
- [ ] Funnel 31 → 14 → 11 → 5 → 4 → 3 and the biggest-loss sentence.
- [ ] Tabs Каналы, Юнит-экономика, Тревоги и пороги (change the CAC Meta limit), Эксперименты (launch the experiment).

### Everywhere
- [ ] The round chat button opens the AI chat with an answer for that screen.
- [ ] «Ещё» → role switcher: Менеджер sees no cash and no Финансы; Подрядчик sees only Цели.
- [ ] RU/PT switch: every screen above reads correctly in Portuguese; switch back to RU.
- [ ] Nothing is cut off, overlaps or needs zooming; buttons are easy to tap.

## 3. Installer phone (father)

In «Ещё» → role «Монтажник» (or open `/m` directly). The installer phone stays in **Russian**.

### Сегодня `/m`
- [ ] Today: 3 jobs; Beatriz first, with «Проход согласован» and the work details.
- [ ] «Начать работу» → add 2 photos → tick «Фото до и после» → «Завершить работу».
- [ ] Pix screen → «Симулировать оплату» → paid summary with the time → «Следующий заказ» shows Cláudia.
- [ ] Optional: open `/m?pix=error` and try «Повторить Pix».

### Agenda, Склад, Профиль
- [ ] Agenda: the next 7 days, tomorrow 09:30 and 15:00.
- [ ] Склад: «Использовал 1» lowers the count; low items are marked «Мало».
- [ ] Профиль: R$ 2.420 to be paid on 05/01/2027; no company figures anywhere.

### Ассистент (round button)
- [ ] The three chips answer; a question about something else gets the polite refusal; the counter goes 8 → 9 → 10 of 20.

### For the installer himself
- [ ] Text is large enough to read without glasses (or note which screens are not).
- [ ] He understands each button without explanation (note the ones he asked about).
- [ ] PT/RU switch in the header works; leave it on RU.

## 4. Automated check (CI)

`tests/e2e/a1-check.spec.ts` opens every A1 screen in RU and PT-BR at 390 px and 1440 px and fails on console errors or raw message keys, and checks what each role may see. `npm run i18n:check` keeps RU and PT-BR keys in step.

## 5. Fixes found (owner fills in)

| # | Phone | Screen | What is wrong or confusing | Priority (now / A2 / later) |
|---|---|---|---|---|
| 1 | | | | |
| 2 | | | | |
| 3 | | | | |

Fixes marked "now" become small PRs before slice A2 starts; the rest go to the roadmap backlog.
