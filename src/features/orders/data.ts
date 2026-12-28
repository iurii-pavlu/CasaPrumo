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
import type { CampaignRef } from "@/features/marketing/campaign-logic";
import type { PhotoConsent } from "@/features/photo-consent/consent";
import type { ClientPlace } from "./client-place";

/**
 * Money an order may still take (B-27c): an accepted order not yet paid in
 * full. `advance` while its job is not finished (the money is an advance and
 * Finish bills only the rest); `due` once it waits for its payment; `late`
 * for an order the owner marked paid by hand while money is still missing
 * (B-42e: it stays paid and takes the rest).
 */
export interface OrderPaymentState {
  /** The order's id, which the server action names. */
  orderId: string;
  stage: "advance" | "due" | "late";
  finalCents: number;
  /** Confirmed payments so far (Pix and recorded by hand). */
  confirmedCents: number;
  /** Final amount less confirmed payments; what «Оплата получена» may take at most. */
  dueCents: number;
}

/**
 * What the client agreed to (B1b, BACKEND §4.4 «Agreement»), for «Клиент
 * согласился» and the changes after it. Only with the database, only for
 * the owner and a manager, and only for open orders.
 */
export interface OrderAgreement {
  /** The order's agreed amount; null until «Клиент согласился». */
  agreedCents: number | null;
  /** The newest sent quote: the default amount, named back to the server. */
  quote: { id: string; totalCents: number } | null;
  /** The order's open visit: the time the screen shows, named back to the server. */
  visit: { jobId: string; at: string | null; started: boolean } | null;
  /** The installers on the order, the lead (the visit's installer) first. */
  team: { userId: string; shareBp: number }[];
  /** The amount may still change: agreed, waiting for the work, no visit finished. */
  amountChangeable: boolean;
  /** «Клиент согласился» may be taken: no amount and no visit yet, the order still open. */
  agreeable: boolean;
}

/** A person who can take a visit: an active installer or the owner. */
export interface VisitPerson {
  id: string;
  name: string;
}

export interface OrdersData {
  clients: readonly Client[];
  /** Every order of the pipeline, newest first as the board shows them. */
  orders: readonly Order[];
  /** The order the desktop drawer opens on; null opens none. */
  defaultOrderNumber: string | null;
  /** Drawer details by client id (address, access, source, note…). */
  clientProfiles: Readonly<Record<string, ClientProfile>>;
  /** Where each client is, field by field, for «Адрес клиента» (MAP-1); absent in the demo. */
  clientPlaces?: Readonly<Record<string, ClientPlace>>;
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
  /** Ad campaigns, closed ones too: the lead form names the source of a code (C-01). */
  campaigns: readonly CampaignRef[];
  /** People named on the screen (case owners). */
  people: readonly Person[];
  /** True with the database: «Оплата получена» saves on the server (B-27c); false in the demo. */
  onServer: boolean;
  /** Payable orders by number (B-27c); empty in the demo, where the screen works from the board. */
  payments: Readonly<Record<string, OrderPaymentState>>;
  /** The fuel by distance (B-49): absent in the demo, which saves nothing. */
  travel?: OrdersTravel;
  /** Agreements by order number (B1b); empty in the demo and for roles that cannot edit orders. */
  agreements?: Readonly<Record<string, OrderAgreement>>;
  /**
   * The client's answer about job photos in marketing (C-03) by order number, for
   * the owner and a manager; an order that is absent was not asked, which is «no».
   */
  photoConsents?: Readonly<Record<string, PhotoConsent>>;
  /** Who can take a visit (B1b); empty in the demo. */
  visitPeople?: readonly VisitPerson[];
}

/** What the order's distance field needs (B-49b). */
export interface OrdersTravel {
  /** Where distances are measured from (`travel.fuel` → `origin`). */
  origin: string;
  /**
   * By order number: the one-way distance in metres (null until entered), the
   * client's address for the map, and whether the order is paid (then only the
   * owner changes the distance).
   */
  orders: Readonly<Record<string, { metres: number | null; destination: string | null; paid: boolean }>>;
}
