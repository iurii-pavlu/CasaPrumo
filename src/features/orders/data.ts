/**
 * What the Orders screen reads (B-06a): one bundle the server loads from a
 * repository (`src/server/repositories`), the demo set or the database, and
 * hands to the screen. The shapes are the Phase A view models, so the screens
 * did not change when the data moved to PostgreSQL.
 */
import type { ServiceCase } from "@/demo/cases";
import type { ClientRecord, ServiceKind } from "@/demo/clients";
import type { FollowUp } from "@/demo/leads";
import type { CardLine, ClientProfile, RefusalReason } from "@/demo/orders-board";
import type { PriceStepId } from "@/demo/pricing";
import type { Client, Order, Person } from "@/demo/types";

export interface OrdersData {
  clients: readonly Client[];
  /** Every order of the pipeline, newest first as the board shows them. */
  orders: readonly Order[];
  /** The order the desktop drawer opens on; null opens none. */
  defaultOrderNumber: string | null;
  /** Drawer details by client id (address, access, source, note…). */
  clientProfiles: Readonly<Record<string, ClientProfile>>;
  /** Consent, birthday and tags by client id (Clients tab segments). */
  clientRecords: Readonly<Record<string, ClientRecord>>;
  /** Service kinds of each order, by order number (segments). */
  orderServices: Readonly<Record<string, readonly ServiceKind[]>>;
  cases: readonly ServiceCase[];
  followUps: readonly FollowUp[];
  /** Price step each sent quote was priced at, by order number (Price test). */
  quoteStepByOrder: Readonly<Record<string, PriceStepId>>;
  /** Refusal reason of each lost order, by order number. */
  refusalReasons: Readonly<Record<string, RefusalReason>>;
  /** "Next step" line under a card, by order number. */
  cardLines: Readonly<Record<string, CardLine>>;
  /** People named on the screen (case owners). */
  people: readonly Person[];
}
