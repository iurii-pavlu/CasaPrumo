# Erasing a client's personal data (LGPD)

How «Удалить по запросу» works (C-30, with the closed archive of C-30c), what happens to every place that holds something about a client, and why. The design is in [ADR 0016](adr/0016-client-erasure.md); the rule for new code is at the end.

This is an engineering record, not legal advice. Points marked **ask the accountant** or **ask a lawyer** were not settled by the texts read.

## In short

- Only the owner can erase a client, in the panel and in the database. Nobody can undo it.
- What describes the person is erased in one database transaction. Orders, payments, payouts and the ledger stay, without the person, because the tax records must stay complete.
- **Not everything is erased.** The photos of the visits and the messages sent to the client go into a closed archive for five years, for a claim, with the name and phone they belong to. Only the owner opens it, with a reason; on its day it deletes itself, copies included (see [Archive](#archive)). The owner's decision of 28/12/2026.
- The files leave their folders right after that, or within the hour when the storage does not answer: photos into the archive, quote PDFs for good. The old offsite copies go once the archive is offsite, usually within 5 minutes (Backblaze keeps a deleted file hidden for 7 more days).
- It is refused while an order is open or a case is unresolved. Money that does not match has to be confirmed as settled.
- Database backups keep the old data until they expire, at most about 11 months; a restore erases the client again (see [Backups](#backups)).
- Some things are outside the panel and the owner removes them by hand (see [By hand](#by-hand)).

## What the law asks

Read in the official texts on 27/12/2026:

| Question | Source | What it means here |
|---|---|---|
| Must we erase on request? | [Lei 13.709/2018 (LGPD)](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm), art. 18 VI (data processed with consent), art. 18 IV (data that is unnecessary, excessive or unlawful), art. 16 (erase when the processing ends) | Yes. The panel erases everything that has no reason to stay, consented or not |
| What may stay? | LGPD art. 16 I (a legal or regulatory duty), art. 16 IV (the controller's own use, no third-party access, **anonymised**); art. 5 XI and XIV, art. 12 | Money records stay for the tax duty. Order numbers, cities, sources and dates stay without the person |
| How long do tax records stay? | CTN ([Lei 5.172/1966](https://www.planalto.gov.br/ccivil_03/leis/l5172compilado.htm)) art. 173 and 174 (five years), art. 195, sole paragraph (books and proofs are kept until the tax claims are time-barred) | The ledger, payments and payouts are not erased. The panel sets no end date for them: **ask the accountant** |
| May photos and messages be kept for a dispute? | LGPD art. 7 VI and art. 11 II d (processing for the regular exercise of rights in court, administrative or arbitration cases), art. 6 I, III and VI (a stated purpose, no more than it needs, openness), art. 18 § 4 II (the answer to the client gives the reasons why something is not done); [Lei 8.078/1990 (CDC)](https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm) art. 26 (90 days for a visible fault of a durable service; for a hidden one from the day it shows), art. 27 (five years for damage, **counted from the day the client learns of it**), art. 6 VIII (the judge may make the company prove its side) | Yes, for that purpose only: closed, with an end date, and the client is told. See [Archive](#archive) for what the texts leave open |
| How fast? | LGPD art. 18 §§ 3 to 6, art. 19; [Resolução CD/ANPD 2/2022](https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/resolucao-cd-anpd-no-2-de-27-de-janeiro-de-2022) art. 14 (small agents, a MEI included, have double the time) | Free of charge for the client. Answer the client, also when something stays and why |
| Must we record it? | LGPD art. 37; Resolução 2/2022 art. 9 (a simplified record for small agents) | The journal keeps who, when and what was counted, never the name |

None of these texts says how to treat backups. What we do is written below and is a choice, not a rule found in the law.

## Every place

«Where» names the table and column. The database does all of it itself when `clients.deleted_at` is set (migration `0054_client_erasure`).

### Erased or replaced

| Place | What it held | After |
|---|---|---|
| `clients` | name, phone, district, condo, address, building access, birth date, notes, tags, consent to mailings and its date | the row stays empty: name «—», the rest nothing. The orders need a row to point to |
| `leads.utm` | parameters of the link the client came by | `{}` |
| `orders.title` | the task in the client's words | «—» |
| `quotes.client_message` | the edited message with the client's name | nothing |
| `quotes.pdf_file_id` and the PDF | the quote with the client's name | link removed, file deleted from the storage |
| `quote_items.note`, `pt_phrase` | words about the home | nothing |
| `message_queue` | every message to the client with the name, the wa.me link with the full phone | text «—», link without a number (since C-27). The texts are in the [archive](#archive) |
| `cases.description`, `resolution` | the complaint | «—» |
| `reviews.author_masked`, `external_id` | «Joana S.», the review's id at Google | nothing; the stars and the date stay |
| `jobs.start_geo` | the position at Start, that is, the client's home | nothing |
| `stock_movements.note` of the client's jobs | words typed at the job | nothing; the quantity stays |
| `measurement_sets`, `measurements` | rooms, sizes, notes, photos | rows deleted |
| `order_photo_consents` | the client's answer about the photos | row deleted. The journal keeps the answers |
| `files` and the job and measurement photos | pictures of the home | rows marked deleted, files moved into the [archive](#archive) |
| `bot_conversations` linked by a lead | Instagram name, contact id, first name, city, district, photo link | nothing; the steps stay for the funnel |
| `payments.payer_name_masked`, and the ledger text «Pix без заказа · Joana S.» | «Joana S.» from the bank, also of a Pix on one of the client's QR codes that is on no order | nothing; «Pix без заказа» |

### Kept, with the client's name and phone taken out of the text

`orders.paid_override_reason`, `payments.reversal_reason`, `payment_refunds.reason` and `reversal_reason`, `unmatched_payments.resolution_note`, `ledger_entries.description`, `partner_commissions.reason`, `overpayments.reason`, `payout_adjustments.reason`.

These texts explain money, so they stay. Each word of the client's name with three letters or more, and the phone however it is typed, becomes «—». A text that was only the name becomes «Удалено (LGPD)». **Limit:** another form of the name is not recognised («Анны» for «Анна», a nickname, a relative's name).

### Kept as it is

| Place | Why |
|---|---|
| amounts, dates, order numbers, statuses, payment methods, Pix `txid` and `e2e_id`, ledger rows, payouts, commissions, margins, quote totals and lines | the tax duty (LGPD art. 16 I), and the books must keep adding up. The bank ids lead to a person only at the bank |
| city, lead source, campaign code, B2C or B2B, partner, refusal reason, distance in km, photo counts, checklist ticks | anonymous without the person; the reports and the partner's commission are counted from them |
| `metric_events`, `bot_step_events`, `follow_ups`, `review_requests` | steps and times, no words |
| the journal (`audit_events`) and its daily files | it cannot be changed: every entry is chained to the one before. It holds the client's id and order numbers; names, phones and typed words are kept out or masked by rule. **What can remain:** the last four digits of a phone, a payer as «Joana S.», the reason typed for a correction of money |
| the Telegram queue (`notification_outbox`) | its texts hold no name or phone by rule |
| `client_erasures` | the client's id, when, who, and the folders emptied here and offsite: the proof that it was done |

### What the panel cannot find

A client's name typed where it does not belong and with no link to the client: a goal task, a check-in comment, a ledger row without an order. The owner looks for it with the search of that screen.

## Archive

The owner's decision of 28/12/2026, about the photos and the messages: «Архивируй на сервере и храни 5 лет» (keep them on the server for five years).

**What is kept.** The photos of the visits (before, after, and those of the measurements: everything under `jobs/<job id>/`), and the text of every message prepared for the client, with its date and whether it was marked sent. With them, because proof is worth nothing without knowing whose it is: the client's name, phone, and the numbers, dates and statuses of their orders. Not the address, the birthday or the notes. A client with no photos and no messages has no archive.

**Where.** In the file storage, folder `archive/<client id>/`, not in the database: so no database backup holds it, and none can cut it short or outlive its day. Every file is encrypted with `SECRETS_MASTER_KEY` and opens only in its own place. The database knows that there is an archive, until when, how much is in it and who opened it (`client_archives`, `client_archive_openings`, migration `0056_client_archives`). The panel's own search, exports, mailing, reports and the views the AI reads know nothing of it.

**How it is found.** By the number of an order: closed orders stay in the books with their number, date, city and amount. Settings → «Архив клиентов» lists the archives by them. The name is only inside.

**Who opens it.** The owner alone, checked in the action, the service and the database: the function `open_client_archive` answers only the active owner and writes down who, when and why before anything is read. The journal has the same entry. The reason is one of four, so that nobody writes a name there: a claim about the work, a dispute about payment, a request of a court, Procon or another authority, the client asking for their own data. An opening lets its person read for half an hour.

**When it ends.** Five years after the erasure, to the day; the database refuses any other date and any earlier or later end. The job `client_archives_expire` deletes the archive every night at 02:50, here and offsite, and writes it in the journal; one it cannot delete is reported to the owner. Backblaze keeps deleted files hidden for 7 more days. There is no button to delete an archive sooner or to keep one longer: what a running dispute needs, the owner saves before the day.

**Backups and restores.** The archive is copied to the offsite bucket within 5 minutes, encrypted once more to the owner's key, and only then are the old copies of the photos deleted there. The list of erased clients notes that there is an archive. After a restore to a moment before the erasure the client is erased again and their archive counts from the first erasure, so it ends on the same day. The archive made then is kept; only if it is nowhere is it made anew from the restored data. An archive whose day has come is neither copied nor restored. **The archive needs the same `SECRETS_MASTER_KEY`:** with a new one it opens for nobody.

**What the client is told.** Never that everything was erased. The window gives the owner the date and says so. A text to send, to adapt after a lawyer has read it:

> Olá! Atendemos ao seu pedido: seus dados pessoais foram excluídos do nosso sistema. Guardamos, em arquivo restrito, apenas as fotos do serviço e as mensagens que enviamos, com seu nome e telefone, até {data}, exclusivamente para a defesa em eventual reclamação ou processo (LGPD, art. 7º, VI); nessa data serão apagadas. Os valores e as datas dos pedidos permanecem na contabilidade, sem o seu nome, por obrigação fiscal. As cópias de segurança antigas expiram em até cerca de 11 meses. Se quiser ver o que ficou guardado, é só pedir.

(Without photos and messages, leave out the second sentence and the last one.)

**What the law's texts leave open. Ask a lawyer:**

1. Whether art. 7 VI is enough to refuse the erasure of photos and messages when no dispute is in sight. Art. 16, the list of what may stay after the processing ends, does not name it; its nearest item (IV) asks for anonymised data. The reading used here: keeping proof is a processing of its own, with its own purpose, that has not ended.
2. Whether five years from the erasure is the right count. CDC art. 27 counts from the day the client learns of the damage, and the Código Civil has other periods (art. 205: ten years; art. 206 § 3 V: three).
3. Whether what has a weak or no such ground should be erased at once. It is kept now, because the owner's answer covers all photos and messages; the proposal is to erase it:
   - everything of a client whose orders were all lost, where no work was done;
   - marketing messages (they could only prove that a mailing was sent; the consent itself is erased);
   - messages prepared and never sent.
4. The reverse: quote PDFs and texts, the words of a complaint and the measurements would be better proof than many photos, and are erased, because the owner was asked about photos and messages only.
5. The text to the client above.

**Ask the accountant:** nothing new. The archive holds no tax record; how long the ledger stays is still the open question above.

## By hand

The window reminds the owner. The panel does not reach these places:

- the WhatsApp chat and the contact in the phone (his, and the installers')
- photos already published, and posts that show the home
- the Instagram conversation and the contact in ManyChat
- Telegram messages already sent
- Banco Inter's own records and an issued NFS-e: kept by the bank and the city under their own duties

## Open orders, cases and money

- **Open order** (anything but «Оплачен» and «Потерян»): refused. The address, the phone and the measurements are still needed. Finish it, or mark it as lost.
- **Unresolved case:** refused, for the same reason.
- **Money that does not match** (less or more received than agreed on a paid order, money held on a lost order, a bank refund the owner has not decided on or one that does not fit its Pix, a Pix on the client's QR code still waiting in «Pix без заказа»): shown, and the owner confirms that it is settled. The sums stay, but nobody could be called about them.

Afterwards nothing new is written about the client: no message, no case, no reopened order. If the client later pays an old QR code, the money is booked as any other and waits for the owner in «Pix без заказа», without the payer's name. If the same person comes back, their number makes a new client.

## Backups

**The database copies.** They are not rewritten: a copy that could be edited would be no proof of anything, and the ones offsite cannot even be read on the server (the private key is the owner's). An erased client stays in the copies made before the erasure until those expire. The rule is 7 daily, 4 weekly and 12 monthly copies ([ADR 0013](adr/0013-backups-offsite.md), decision 12), and the last copy of a month goes when 12 newer months have one. So the last copy with the person in it is deleted **at most about 11 months after the erasure** (338 days in the worst case, with a copy made every night; a test holds the rule to it). The same holds for the change files (WAL) kept next to the copies, and after a restore too: what the replaced history leaves behind goes by the same rule (ADR 0013, decision 13; the test runs two years with a restore in them). At Backblaze B2 a deleted file stays hidden for 7 more days (the bucket's lifecycle rule). Three limits:

- The offsite copies are encrypted; the ones on the server's own disk are not. Nobody reads either: they are restored after a disaster and by the monthly test, which deletes its copy at once.
- A copy is made of the database's files, and PostgreSQL overwrites an erased row's old bytes only when it needs the room. A copy made soon after the erasure can still hold them. No query finds them, only somebody who takes the files apart.
- What a restore sets aside on the server does **not** expire: the decrypted copy (`/backups/offsite-restore`), the replaced database (`/backups/database-before-restore-…`) and its change files (`/backups/pg-before-restore-…`). The owner deletes them once the restored panel is checked, within a month at the latest (step 14 of `RUNBOOK_RESTORE.md`).

**The list of erased clients.** A copy older than an erasure does not know about it. So the list is kept outside the database, in the offsite bucket: `erasures/<client id>.json` with the client's random id, the random ids of their visits' and quotes' folders, and on which panel they were erased and when (the database's number and a hash of the panel's address). No name, phone or order number. It is the only thing there without encryption, because it must be readable without the owner's key; the ids alone lead to nobody. The worker writes it within 5 minutes of the erasure (`client_erasures_offsite`), as fast as the database's own changes are copied. Every hour it compares the whole list with the database, puts back what is missing (a new bucket, a deleted entry) and notes the time in `erasures/list-….json`. The list has no end date.

**After a restore** those clients are erased again by the restore command itself (step 8 of `RUNBOOK_RESTORE.md`), before the panel starts. It prints how many; when it could not do it, it ends with an error and the command to run again. If that is overlooked, the worker's hourly job finds that they are back and tells the owner in its own words. A restore back in time does not undo an erasure either.

- **A wrong entry never erases a live client.** An erasure is repeated only when it is certain: it was made on this same panel, and the journal shows a restore after it. A copy of the database on a PC has the same client ids, so somebody erased there for practice must not vanish on the server: such a copy writes nothing to the list and deletes nothing offsite, and an entry from it is not repeated. Anything not certain changes nothing; the command names the client's id and orders and ends with an error, for a person to decide.
- **A missing list is an error, not «nobody was erased».** The command also stops when the list was last compared more than 3 hours before the backup's last change, when the database knows an erasure the list lacks, or when an entry cannot be read. It still erases again everyone it is certain about.

- An order that the old copy shows open loses its client all the same. The command names such orders; the owner closes them again on the board (paid or lost; nothing else is possible).
- Without the offsite copy (the PC) there is no list, and the command says so: the owner erases again by hand.
- A restore of the database that was replaced, or decrypted copies left in `/backups` after a restore, hold the person too (above).

**The copies of the files** at the other provider are deleted by the same job, within 5 minutes while the provider answers, after the client's [archive](#archive) was copied there; at Backblaze they stay hidden for 7 more days, like the old backups. The nightly copy skips an erased client's folders and deletes what it still finds in them, and a restore of the files leaves them out. One exception: photos still offsite although there is an archive are photos that had not all reached it, so a restore brings them back and moves them there.

**Pix QR codes** of a lost order that can still be paid are withdrawn at the bank right after the erasure, and every hour if the bank did not answer. One that was paid meanwhile is booked as above.

## For developers

- One way to erase: `eraseClient` (`src/server/clients/erase.ts`), or, from the console, setting `clients.deleted_at`. Never delete the row.
- **A new table or text column linked to a client** fails `tests/integration/clients/erase.test.ts` until it is put on one of three lists: erased, cleaned, kept. Add it to `clients_erase_linked` in a new migration, to `tests/integration/clients/plant.ts` and to this page.
- **A new kind of file about a client** goes under `jobs/<job id>/` (archived for five years at the erasure) or `quotes/<quote id>/` (deleted). Any other folder needs its prefix in `client_erasures.file_prefixes` and in `ERASED_FOLDER` (`src/server/backups/erasure-list.ts`).
- **Instagram conversations (C-14):** once a lead of the client has the conversation (`bot_conversations.lead_id`), the erasure already covers it. Conversations that never became clients need their own time limit, which is C-14's. Chats that C-14 may store are not in the archive until `gatherArchive` (`src/server/clients/archive.ts`) reads them.
- `SECRETS_MASTER_KEY` cannot be changed while there are archives, unless every file under `archive/` is sealed anew with the new one. Nothing does that yet.
- The LGPD export of a client (`/api/exports/client-data`) is separate; measurements join it in C-10.
