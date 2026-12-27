/** Formatting helpers. Money is integer cents, shown in BRL with pt-BR digits. */

const brlWithCents = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  minimumFractionDigits: 2,
});

const brlWhole = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  maximumFractionDigits: 0,
});

/** Normalises the narrow no-break space Intl puts after "R$". */
function tidy(value: string): string {
  return value.replace(/ | /g, " ");
}

/** 98000 → "R$ 980,00" */
export function formatMoney(cents: number): string {
  return tidy(brlWithCents.format(cents / 100));
}

/** 843000 → "R$ 8.430". Whole reais, half away from zero (docs/BACKEND.md §4.2). */
export function formatMoneyWhole(cents: number): string {
  const reais = Math.round(Math.abs(cents) / 100);
  return tidy(brlWhole.format(cents < 0 && reais !== 0 ? -reais : reais));
}

/** 1200 → "R$ 12", 1440 → "R$ 14,40": whole reais only when there are no centavos to hide. */
export function formatMoneyShort(cents: number): string {
  return cents % 100 === 0 ? formatMoneyWhole(cents) : formatMoney(cents);
}

/** 98000 → "+R$ 980", -5000 → "−R$ 50" */
export function formatMoneyChange(cents: number): string {
  const sign = cents < 0 ? "−" : "+";
  return `${sign}${formatMoneyWhole(Math.abs(cents))}`;
}

/** Whole minutes between two instants, never negative. */
export function minutesBetween(from: Date, to: Date): number {
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));
}

/** Splits minutes into hours and minutes for "2 h 10 min" style labels. */
export function splitMinutes(total: number): { hours: number; minutes: number } {
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}
