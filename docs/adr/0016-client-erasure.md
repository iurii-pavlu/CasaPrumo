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
- After a restore from an older copy the erasures have to be repeated, and the offsite copies of the files stay: C-30b.
- `clients.phone_e164` can be null in the code; only for an erased client.
