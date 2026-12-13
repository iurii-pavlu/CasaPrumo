import type { City, CompanySnapshot, FinanceWeek, Funnel, Person } from "./types";

/** Header numbers of every desktop mockup (docs/03_screens.md §9). */
export const company: CompanySnapshot = {
  now: "2026-12-07T17:42:00-03:00",
  today: "2026-12-07",
  cashCents: 843_000,
  cashChangeTodayCents: 98_000,
  sprint: { number: 1, startDate: "2026-11-26", day: 12, length: 60 },
};

export const cities: readonly City[] = [
  { id: "blumenau", code: "BLU", status: "active" },
  { id: "balneario-camboriu", code: "BC", status: "active" },
  { id: "itajai", code: "ITJ", status: "locked", launchConditionKey: "okrAndProfit" },
  { id: "itapema", code: "ITP", status: "locked", launchConditionKey: "okrAndProfit" },
  { id: "florianopolis", code: "FLN", status: "locked", launchConditionKey: "later" },
];

export const people: readonly Person[] = [
  { id: "owner", role: "owner", displayName: { ru: "Iurii", "pt-BR": "Iurii" } },
  { id: "installer-1", role: "installer", displayName: { ru: "Мастер 1", "pt-BR": "Mestre" } },
  {
    id: "contractor-ads",
    role: "contractor",
    displayName: { ru: "Фрилансер по рекламе", "pt-BR": "Freelancer de anúncios" },
    work: ["ads"],
  },
  {
    id: "contractor-content",
    role: "contractor",
    displayName: { ru: "Фрилансер по контенту", "pt-BR": "Freelancer de conteúdo" },
    work: ["content"],
  },
  { id: "accountant", role: "accountant", displayName: { ru: "Бухгалтер", "pt-BR": "Contador" } },
];

/** Goals → "Финансы · неделя 30/11–06/12". */
export const financeWeek: FinanceWeek = {
  from: "2026-11-30",
  to: "2026-12-06",
  revenueCents: 487_000,
  costsCents: 175_000,
};

/** Profit since the sprint started (launch condition on Goals). */
export const sprintProfitCents = 564_000;

/** Metrics → funnel, last 7 days, all cities. */
export const funnel7d: Funnel = { dialogs: 31, leads: 14, quotes: 11, agreed: 5, paid: 4, reviews: 3 };

/** Orders → KPI strip "Лиды за неделю 14, +3 к прошлой". */
export const leadsThisWeek = { count: 14, changeVsLastWeek: 3 };
