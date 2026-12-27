# Payloads of the Instagram Direct bot (C-09)

What ManyChat sends to `POST /api/webhooks/manychat` at each step, as the stand-in for the real bot
until ManyChat Pro is connected (`docs/plans/phase-c.md` §4.1). Invented contact, no real person.

The body is ours: ManyChat's External Request sends the JSON the flow's author writes, with the
contact's fields put in as variables. In the real flow the values are those variables; here they are
already filled in. `docs/BACKEND.md` §21 lists the fields, the header and what is still UNVERIFIED.

| File | Step |
| --- | --- |
| `01-started.json` | The conversation starts |
| `02-city.json` … `05-photo.json` | City, district, service, photo |
| `06-wa-clicked.json` | «Continue on WhatsApp» |
| `human-requested.json` | «Talk to a person», after the city |
| `out-of-area.json` | A city we do not serve |
