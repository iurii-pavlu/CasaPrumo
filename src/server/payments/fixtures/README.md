# Banco Inter Pix fixtures (B-22)

Payloads in the BCB API Pix format that Banco Inter uses, for the contract
tests in `../contract.test.ts` and the webhook tests of B-24. **All data is
invented** (LGPD): no real Pix key, payer, txid or EndToEndId. The bank ISPB
in the EndToEndIds is `99999999`, which no bank has.

They were written from the BCB API Pix specification, not captured from a
live account (there is no Banco Inter PJ account yet). At B-25b, record the
answers of one real R$ 1 Pix and compare them field by field with these files;
update the files if the bank sends something different.

| File | What it is |
|---|---|
| `webhook-paid.json` | One Pix paying charge `CP0148ORDER00000000000000001` in full (R$ 450,00) |
| `webhook-duplicate.json` | The same Pix twice in one delivery (the bank repeats on retry) |
| `webhook-unknown-txid.json` | A Pix for a txid we never created, and a Pix sent straight to the key (no txid) |
| `webhook-partial.json` | R$ 200,00 for the R$ 450,00 charge |
| `webhook-refund.json` | The paid Pix again, now with a refund (`devolucoes`) |
| `cob-active.json` | `PUT`/`GET /cob/{txid}` answer: charge waiting for payment |
| `cob-paid.json` | `GET /cob/{txid}` answer after payment (`CONCLUIDA`) |
| `pix-received.json` | `GET /pix/{e2eid}` answer for the paid Pix |
| `token.json` | `POST /oauth/v2/token` answer |
| `problem-400.json` | A refused request (BCB problem format) |
