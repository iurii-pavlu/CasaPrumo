# ADR 0016 — Erasing a client at their request

Status: proposed · 28/12/2026 · task C-30 (owner's yes to the task on 27/12/2026: he alone erases, with a journal entry, no paid service)

## Context

BACKEND §1 said: soft delete for business records, hard delete only for an LGPD erasure through a dedicated, logged procedure. Nothing did it yet: «Удалить по запросу» only showed a window, while a manager could set `clients.deleted_at` in the database. Personal data of one client is in about 24 places, some in the file storage, some in texts that explain money. C-27 showed a way that cannot be forgotten: a trigger on `deleted_at`.

## Decision

1. **Marking a client deleted is the erasure.** The app never needed a «hidden but recoverable» client. `clients.deleted_at` may be set once; a trigger empties the row, a second one (`SECURITY DEFINER`) empties every linked row in the same transaction. The check `clients_erased_empty` makes an erased row that still holds something, or a deletion taken back, impossible.
2. **The row stays, empty.** This deviates from «hard delete» of BACKEND §1. Orders, payments, payouts and the ledger must stay for the tax duty and point to a client; an empty row keeps the foreign keys, the counts and the sums as they were. What LGPD asks for is that the person is gone, not the row.
3. **The phone becomes empty, not a hash.** A hash of a phone number is found by trying all numbers, so it would still be personal data. The same person coming back is a new client.
4. **The active owner only, checked three times:** the action (role matrix), the service (the person's role read again), the database (`app_scope_is_owner()` in the trigger). The app's login loses `DELETE` on `clients`. The tables' owner (migrations, the console) is not checked, as everywhere (ADR 0011).
5. **Texts that explain money are cleaned, not emptied:** the words of the name and the phone are taken out.
6. **Files after the commit.** The storage takes no part in a database transaction. The transaction writes down the folders (`client_erasures.file_prefixes`); the action empties them right after the commit and the job `client_files_erase` retries every hour. Whole folders, because an upload that failed half-way leaves a file no table knows.
7. **Refused while something is open:** an open order or an unresolved case. Money that does not match is the owner's to confirm.
8. **The journal is not touched.** It is append-only and chained (BACKEND §8); it never held the name or the full phone.

## Alternatives

- **Delete the rows.** Breaks the books or needs orders without a client everywhere.
- **Erase in the service code.** The next feature that erases or adds a table would forget a place; a manager could still mark the row.
- **Hide now, erase after five years** (a possible claim under CDC art. 27). Lawful as well, but it needs a second state, a restricted screen and a job, and the client hears that their data stays. Left to the owner: he can wait before he presses the button.
- **Encrypt each client with their own key and throw the key away.** Would also cover the backups, but every search, sort and unique check on the phone would go through decryption. Too much for this size.

## Consequences

- A new linked table or text column fails an integration test until someone decides about it (`docs/LGPD.md`).
- After a restore from an older copy the erasures have to be repeated, and the offsite copies of the files have to go: part 2 below.
- `clients.phone_e164` can be null in the code; only for an erased client.

## Part 2 — backups, restores and QR codes (C-30b)

9. **The list of erasures is in the offsite bucket,** one object per client, because a restore must find it when the server is gone, and the bucket is what a restore needs anyway. Not in the repository (public), not only on the server's disk (lost with it), not in the journal's daily files (no folders there, and a format of their own).
10. **It is not encrypted.** Everything else offsite is encrypted to the owner's key, which the server does not have. Then neither the restore's last step nor the hourly check could read the list. It holds random ids, which are readable in the names of the offsite files already, and a time. Who can write to the bucket could add a client's id and have them erased at the next restore; the same person could delete the backups themselves. An entry made by mistake is another matter: decision 15.
11. **The restore repeats the erasures itself,** as its last step, not the owner from a checklist. It runs as the owner of the tables, so nobody is asked again, and it does not wait for open orders: the person is already entitled to it. Alternatives: a step of the runbook (forgotten once is enough); the worker at start-up (its login may not erase, by design, and the panel would already show the person).
12. **Database backups are not rewritten.** They expire, at most about 11 months after the erasure, after a restore too (ADR 0013, decision 13). Rewriting would mean the private key on the server.
13. **The files' offsite copies are deleted,** the one exception to «add only» (ADR 0013, decision 17). Only folders of `client_erasures`, only `jobs/<id>/` and `quotes/<id>/`.
14. **QR codes after the commit,** with the function that withdraws every other one. In the transaction, a bank that does not answer would stop an erasure the law asks for.
15. **Only a certain erasure is repeated.** It cannot be undone, and a copy of the database on a PC holds the same client ids: a client erased there for practice must not vanish on the server. So an entry names its panel, by PostgreSQL's system identifier (the same in every copy restored from these backups) and a hash of the host of `APP_BASE_URL` (what tells the copies apart; `local` for a PC), and it is repeated only on that panel, and only when the journal shows a restore after the erasure. A PC goes by the server's entries, never the other way round, and writes nothing to the bucket's list once the server has compared it. Everything else is reported by id and order numbers. Not chosen: a tie to the last `restore` entry of the journal, because a second restore, to a moment before the first one, loses that entry and would refuse genuine erasures. After a change of the panel's address the worker adds the new one to every entry within the hour.
16. **The list proves that it is there.** An empty folder looks the same as «nobody was erased», and a new bucket receives old backups but no old erasures. So the worker compares the list with the database every hour, puts back what is missing and writes the time next to it; without that note, or with one older than the backup, the restore ends with an error.
