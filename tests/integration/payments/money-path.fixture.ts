/**
 * The money path worked out by hand (B-47, docs/reviews/money-path-b.md).
 * Every figure below was calculated on paper from docs/BACKEND.md §3, §4.2,
 * §4.4 and §4.5, never copied from the app's output. Integer centavos, rates in
 * basis points, each component rounded once, half away from zero.
 *
 * Inputs
 *   Services: TV R$ 380,13 (consumables 12,00), blind R$ 150,06 (consumables 3,50)
 *   Price step +20 % (12000 bp) and the list price (10000 bp)
 *   High ceiling 30 % of the items, porcelain R$ 80,00 a point
 *   Travel in the city: fee R$ 50,00, cost R$ 35,00; tax estimate 1,5 %
 *   Installer 1: 40 % of the job; installer 2: 33,33 % of the job
 *   Partner of clients A and C: 7,5 % of the money received
 *
 * Order A: TV × 1 + blind × 3 at +20 %, high ceiling, 2 porcelain points
 *   TV unit      38013 × 1,2 = 45615,6   → 45616
 *   blind unit   15006 × 1,2 = 18007,2   → 18007, × 3 = 54021
 *   items        45616 + 54021           =  99637
 *   high ceiling 99637 × 30 % = 29891,1  →  29891
 *   porcelain    2 × 8000                =  16000
 *   total        99637 + 29891 + 16000 + 5000 travel = 150528
 *   paid         30000 cash before the job + 120528 Pix after it
 *   installer 1  150528 × 40 % × 60 % = 36126,72        → 36127
 *   installer 2  150528 × 33,33 % × 40 % = 20068,39…    → 20068
 *   commission   150528 × 7,5 % = 11289,6               → 11290
 *   margin       150528 − 56195 − 2250 − 3500 − 2258 (2257,92) = 86325 (57,35 %)
 *
 * Order B: blind × 1 at the list price, no partner
 *   total        15006 + 5000 = 20006
 *   paid         12000 Pix (its webhook lost, found by the reconcile) + 8006 Pix with no charge
 *   installer 1  20006 × 40 % = 8002,4                  →  8002
 *   margin       20006 − 8002 − 350 − 3500 − 300 (300,09) = 7854 (39,26 %)
 *
 * Order C: TV × 1 at +20 %, marked paid by hand with money missing
 *   total        45616 + 5000 = 50616
 *   paid         20001 transfer, the owner's mark, 10007 cash, 20608 Pix with no charge
 *   installer 1  50616 × 40 % = 20246,4                 → 20246 (on the full amount, at the mark)
 *   commission   20001 × 7,5 % = 1500,075 → 1500 at the mark
 *                30008 × 7,5 % = 2250,6   → 2251, top-up 751
 *                50616 × 7,5 % = 3796,2   → 3796, top-up 1545
 *                the owner's correction −296 → 3500
 *   margin       50616 − 20246 − 1200 − 3500 − 759 (759,24) = 24911 (49,22 %)
 *
 * Order D: an advance of 5000 by card, then the client wants to cancel
 * Order E: a sent quote the client refuses: no money at all
 * And 777 by Pix for a charge the panel never made: stays in the inbox
 */
export const PRICES = {
  tv: { base: 38_013, consumables: 1_200 },
  blind: { base: 15_006, consumables: 350 },
  highCeilingBp: 3_000,
  porcelainPerPoint: 8_000,
  travelFee: 5_000,
  travelCost: 3_500,
  taxBp: 150,
  installer1Bp: 4_000,
  installer2Bp: 3_333,
  partnerBp: 750,
} as const;

export const ORDER_A = {
  total: 150_528,
  advance: 30_000,
  pix: 120_528,
  installer1: 36_127,
  installer2: 20_068,
  commission: 11_290,
  margin: { revenue: 150_528, margin: 86_325, bp: 5_735 },
} as const;

export const ORDER_B = {
  total: 20_006,
  firstPix: 12_000,
  rest: 8_006,
  installer1: 8_002,
  margin: { revenue: 20_006, margin: 7_854, bp: 3_926 },
} as const;

export const ORDER_C = {
  total: 50_616,
  transfer: 20_001,
  cash: 10_007,
  pix: 20_608,
  installer1: 20_246,
  commissionAtMark: 1_500,
  topUp1: 751,
  topUp2: 1_545,
  correction: -296,
  commission: 3_500,
  margin: { revenue: 50_616, margin: 24_911, bp: 4_922 },
} as const;

export const ORDER_D = { total: 20_006, advance: 5_000 } as const;
export const UNKNOWN_PIX = 777;
/** Typed by hand in Операции. */
export const EXPENSE = 3_333;
export const INVESTMENT = 10_000;
export const OPENING_CASH = 100_000;

/** The books at the end, all added up by hand from the lines above. */
export const BOOKS = {
  /** 120528 (A) + 12000 + 8006 (B) + 20608 (C) + 777 */
  pix: 161_919,
  /** 30000 (A) + 10007 (C) */
  cash: 40_007,
  /** 20001 (C) */
  transfer: 20_001,
  /** 5000 (D) */
  card: 5_000,
  /** 161919 + 40007 + 20001 + 5000 = 150528 + 20006 + 50616 + 5000 + 777 */
  income: 226_927,
  /** 11290 (A) + 3500 (C) */
  partnerPayout: 14_790,
  /** 14790 + 3333 */
  expense: 18_123,
  /** 226927 − 18123 */
  profit: 208_804,
  /** 226927 − 18123 − 10000: what the ledger CSV's amount column adds up to */
  cashChange: 198_804,
  /** 100000 + 198804 */
  cashBalance: 298_804,
  /** A + B + C: 150528 + 20006 + 50616 */
  paidOrders: 221_150,
  /** 221150 / 3 = 73716,67 */
  averageTicket: 73_717,
  /** 86325 + 7854 + 24911 */
  grossMargin: 119_090,
  /** 36127 + 8002 + 20246 */
  installer1Due: 64_375,
  installer2Due: 20_068,
} as const;
