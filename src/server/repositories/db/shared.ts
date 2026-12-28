/**
 * Mapping helpers shared by the database repositories (B-06a): rows in
 * PostgreSQL to the Phase A view models the screens read.
 */
import { asc } from "drizzle-orm";
import * as schema from "@/db/schema";
import { leadSources } from "@/demo/leads";
import type { CityId, LocalizedText, Person } from "@/demo/types";
import type { DbExecutor } from "@/server/audit/types";

/** São Paulo has no daylight saving time since 2019: local time is UTC−3 (as the seed). */
const SAO_PAULO_OFFSET_MS = -3 * 3_600_000;

const local = (instant: Date) => new Date(instant.getTime() + SAO_PAULO_OFFSET_MS).toISOString();

/** Local date "2026-12-07" of an instant. */
export const localDate = (instant: Date): string => local(instant).slice(0, 10);

/** Local time "09:00" of an instant. */
export const localTime = (instant: Date): string => local(instant).slice(11, 16);

/** The instant as the demo writes it: "2026-12-05T18:00:00-03:00". */
export const localInstant = (instant: Date): string => `${local(instant).slice(0, 19)}-03:00`;

/**
 * Text kept in one language in the database (typed by the owner) shown in
 * both: the screens read `LocalizedText`, the database stores what was typed.
 */
export const typed = (text: string): LocalizedText => ({ ru: text, "pt-BR": text });

/** "#0142" from the order number 142. */
export const orderNumber = (n: number): string => `#${String(n).padStart(4, "0")}`;

/**
 * A phone as the screens show it, with the middle hidden: "+5547900004410" →
 * "+55 47 9····-4410". The full number never leaves the server (LGPD).
 * An erased client has none.
 */
export function displayPhone(e164: string | null): string {
  if (e164 === null) return "····";
  const digits = e164.replace(/\D/g, "");
  if (digits.length < 9) return "····";
  return `+${digits.slice(0, 2)} ${digits.slice(2, 4)} ${digits[4]}····-${digits.slice(-4)}`;
}

type LeadSourceKey = (typeof schema.leadSource.enumValues)[number];

/** The card's source line: "IG реклама · IG03". */
export function sourceLabel(source: LeadSourceKey, campaignCode: string | null): LocalizedText {
  const label: LocalizedText = leadSources[source as keyof typeof leadSources] ?? leadSources.other;
  if (!campaignCode) return label;
  return { ru: `${label.ru} · ${campaignCode}`, "pt-BR": `${label["pt-BR"]} · ${campaignCode}` };
}

/** City slugs by id. */
export async function citySlugs(db: DbExecutor): Promise<Map<string, CityId>> {
  const rows = await db.select({ id: schema.cities.id, slug: schema.cities.slug }).from(schema.cities);
  return new Map(rows.map((c) => [c.id, c.slug as CityId]));
}

/** Everyone in `users` as the screens name people. */
export async function peopleOf(db: DbExecutor): Promise<Person[]> {
  const rows = await db
    .select({ id: schema.users.id, name: schema.users.name, role: schema.users.role })
    .from(schema.users)
    .orderBy(asc(schema.users.createdAt), asc(schema.users.name));
  return rows.map((u) => ({ id: u.id, role: u.role, displayName: typed(u.name) }));
}
