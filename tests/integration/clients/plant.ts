/**
 * A client with something personal written in every place docs/LGPD.md lists
 * (C-30): invented words that must be nowhere after the erasure. Plain SQL, so
 * the same statements can be run by hand on a scratch database.
 *
 * The client is the one of the demo's order #0125 (paid, with a quote, a
 * payment and a case).
 */

/** Words and a phone no demo row holds. Any of them left anywhere is a leak. */
export const PLANTED = {
  name: "Zuleide Quartzo",
  phone: "+5547988887777",
  leaks: ["zuleide", "quartzo", "marcador", "88887777", "8888-7777"],
} as const;

const client = "(select client_id from orders where number = 125)";
const order = "(select id from orders where number = 125)";
const quote = `(select id from quotes where order_id = ${order} order by created_at limit 1)`;
const payment = `(select id from payments where order_id = ${order} order by created_at limit 1)`;
const job = `(select id from jobs where order_id = ${order} limit 1)`;
const owner = "(select id from users where role = 'owner' and status = 'active' order by email limit 1)";
const installer = `(select user_id from order_installers where order_id = ${order} limit 1)`;
const measured = `(select id from measurement_sets where order_id = ${order} limit 1)`;
const strayPix = "(select id from payments where txid = 'PLANTEDC3000000000000000000001')";
const measuredPhoto = "00000000-0000-7000-8000-00000000c301";

export const plantSql: readonly string[] = [
  `update clients set name = 'Zuleide Quartzo', phone_e164 = '+5547988887777', district = 'Bairro Marcador',
          condo = 'Edifício Marcador', address = 'Rua Marcador, 77', access_status = 'pending', birth_date = '1980-02-03',
          notes = 'marcador: cachorro bravo', tags = '{marcador}', marketing_consent = true, consent_at = now(),
          consent_source = 'leadForm'
    where id = ${client}`,
  `update orders set title = 'Cortina da Zuleide, marcador', paid_override_reason = null where number = 125`,
  // A second order that was lost, with a reason typed by hand on neither.
  `insert into orders (client_id, city_id, title, status, lost_reason)
   select client_id, city_id, 'Persiana marcador', 'lost', 'too_expensive' from orders where number = 125`,
  `insert into leads (client_id, source, first_message_at, status, utm)
   values (${client}, 'ig_ads', now(), 'open', '{"utm_term": "marcador"}')`,
  `insert into bot_conversations (manychat_contact_id, ig_username, first_name, city, district, photo_url, started_at,
                                  last_event_at, last_step, lead_id)
   select 'marcador-1', 'zuleide.quartzo', 'Zuleide', 'Marcador', 'Marcador', 'https://example.com/marcador.jpg', now(),
          now(), 'name', id from leads where client_id = ${client} order by created_at desc limit 1`,
  `update quotes set client_message = 'Olá, Zuleide! marcador' where order_id = ${order}`,
  `insert into quote_items (quote_id, service_id, position, qty, unit_price_cents, note, pt_phrase)
   select ${quote}, id, 90, 1, 0, 'marcador', 'marcador' from services limit 1`,
  `insert into files (s3_key, mime, size_bytes, entity_type, entity_id)
   select 'quotes/' || id || '/orcamento.pdf', 'application/pdf', 10, 'quote', id from quotes where id = ${quote}`,
  `update quotes set pdf_file_id = (select id from files where entity_type = 'quote' and entity_id = quotes.id limit 1) where id = ${quote}`,
  `insert into message_queue (client_id, order_id, kind, rendered_text, wa_link)
   values (${client}, ${order}, 'service', 'Olá, Zuleide!', 'https://wa.me/5547988887777?text=marcador')`,
  `update cases set description = 'marcador: risco na parede', status = 'resolved', resolved_at = coalesce(resolved_at, now()),
          resolution = 'marcador' where order_id = ${order}`,
  `insert into reviews (order_id, client_id, rating, author_masked, external_id, received_at)
   values (${order}, ${client}, 5, 'Zuleide Q.', 'marcador', now())`,
  `insert into jobs (order_id, installer_id, scheduled_at, started_at, finished_at, start_geo)
   values (${order}, ${installer}, now() - interval '3 days', now() - interval '3 days', now() - interval '70 hours',
           '{"lat": -26.9, "lng": -49.07, "accuracyM": 12, "at": "2026-12-20T12:00:00Z"}')`,
  `insert into files (s3_key, mime, size_bytes, entity_type, entity_id, kind)
   select 'jobs/' || id || '/after/1.webp', 'image/webp', 10, 'job', id, 'after' from jobs where id = ${job}`,
  `insert into stock_movements (item_id, qty, reason, job_id, note)
   select id, -1, 'job_use', ${job}, 'marcador' from inventory_items limit 1`,
  `insert into measurement_sets (order_id, job_id, job_type, place, taken_by, taken_at)
   values (${order}, ${job}, 'curtains_blinds', 'quarto da Zuleide', ${installer}, now())`,
  `insert into files (id, s3_key, mime, size_bytes, entity_type, entity_id, kind)
   values ('${measuredPhoto}', 'jobs/' || ${job} || '/measurements/2.webp', 'image/webp', 10, 'measurement', null, null)`,
  `insert into measurements (set_id, position, field, label_ru, label_pt, value_mm, unit, note, photo_file_id)
   values (${measured}, 1, 'width', 'Ширина', 'Largura', 1500, 'cm', 'marcador', '${measuredPhoto}')`,
  `insert into order_photo_consents (order_id, answer, via, answered_at, recorded_by)
   values (${order}, 'anonymous', 'whatsapp', now(), ${owner})`,
  `update payments set payer_name_masked = 'Zuleide Q.' where order_id = ${order}`,
  // A refund typed by mistake and cancelled: it counts for nothing, its texts stay.
  `insert into payment_refunds (payment_id, order_id, amount_cents, refunded_at, source, method, order_action, decided_by,
                                decided_at, reason, recorded_by, reversed_at, reversed_by, reversal_reason)
   values (${payment}, ${order}, 100, now(), 'owner', 'cash', 'reduce_amount', ${owner}, now(), 'Desconto para Zuleide Quartzo',
           ${owner}, now(), ${owner}, 'Zuleide')`,
  `insert into unmatched_payments (payment_id, reason, resolved_by, resolved_at, resolution_note)
   values (${payment}, 'no_txid', ${owner}, now(), 'Pix da ZULEIDE, tel. (47) 98888-7777')
   on conflict do nothing`,
  // A second Pix on the order's old QR code: on no order, tied to the client by its txid only.
  `insert into pix_charges (order_id, txid, amount_cents, expires_at, status)
   values (${order}, 'PLANTEDC3000000000000000000001', 5000, now() + interval '1 day', 'expired')`,
  `insert into payments (method, amount_cents, status, txid, e2e_id, paid_at, payer_name_masked)
   values ('pix', 5000, 'confirmed', 'PLANTEDC3000000000000000000001', 'E00000000202612201200abcdefghC30', now(), 'Zuleide Q.')`,
  `insert into unmatched_payments (payment_id, reason, resolved_by, resolved_at, resolution_note)
   values (${strayPix}, 'charge_closed', ${owner}, now(), 'Zuleide')`,
  `insert into ledger_entries (type, category, amount_cents, date, method, description, payment_id)
   values ('income', 'services', 5000, current_date, 'pix', 'Pix без заказа · Zuleide Q.', ${strayPix})`,
  `insert into ledger_entries (type, category, amount_cents, date, description, order_id)
   values ('expense', 'fuel', 1000, current_date, 'Бензин к Zuleide, 47 98888-7777, 20 км', ${order})`,
  `insert into partner_commissions (partner_id, order_id, base_cents, rate_bp, amount_cents, kind, reason)
   select id, ${order}, 0, 0, 100, 'correction', 'Zuleide indicou' from partners limit 1`,
  `insert into overpayments (order_id, kind, user_id, payment_id, paid_cents, amount_cents, status, decided_by, decided_at, reason)
   values (${order}, 'installer', ${installer}, ${payment}, 1000, 500, 'withheld', ${owner}, now(), 'Скидка для Zuleide')`,
  `insert into payout_adjustments (payout_id, user_id, overpayment_id, amount_cents, reason)
   select p.id, p.user_id, (select id from overpayments where order_id = ${order} limit 1), -500, 'Скидка для Zuleide'
     from payouts p limit 1`,
];
