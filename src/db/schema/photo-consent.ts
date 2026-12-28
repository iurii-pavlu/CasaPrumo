/**
 * The client's answer about the photos of an order in marketing (C-03,
 * docs/BACKEND.md §10): may the company show them in its portfolio and on
 * social media. One row per order with the answer in force, who recorded it,
 * when and how the client gave it; earlier answers stay in the journal. No row
 * means nobody asked, which counts as «no» (LGPD: consent is never assumed). A
 * «no» with a `via` of the office is changed only by the owner or a manager.
 *
 * Nothing reads this table to pick a photo except the gate
 * `src/server/photo-consent/gate.ts`.
 */
import { pgTable, uuid } from "drizzle-orm/pg-core";
import { createdAt, instant, updatedAt } from "./columns";
import { photoConsentAnswer, photoConsentVia } from "./enums";
import { orders } from "./orders";
import { users } from "./people";

export const orderPhotoConsents = pgTable("order_photo_consents", {
  orderId: uuid("order_id")
    .primaryKey()
    .references(() => orders.id, { onDelete: "restrict" }),
  answer: photoConsentAnswer("answer").notNull(),
  via: photoConsentVia("via").notNull(),
  answeredAt: instant("answered_at").notNull(),
  /** Who recorded the client's answer: the installer on site, or the owner or a manager. */
  recordedBy: uuid("recorded_by")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
