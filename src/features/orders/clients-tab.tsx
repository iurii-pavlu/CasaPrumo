"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Check, Minus, SlidersHorizontal } from "lucide-react";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { StatusChip } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { clientTags, serviceKinds, type ServiceKind } from "@/demo/clients";
import { cities } from "@/demo/company";
import type { CityId } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  activeFilterCount,
  emptySegment,
  lastOrderMonths,
  matchesSegment,
  segmentSummary,
  segmentToParams,
  spendRanges,
  type ClientRow,
  type SegmentFilters,
  type SpendRange,
} from "./segments";

interface Props {
  /** All client rows after the city tab and the search. */
  rows: readonly ClientRow[];
  filters: SegmentFilters;
  onFiltersChange: (next: SegmentFilters) => void;
  /** Table instead of cards on phones. */
  table: boolean;
  selectedClientId: string | null;
  onOpen: (clientId: string) => void;
}

const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";
const activeCityIds = cities.filter((c) => c.status === "active").map((c) => c.id);

function monthName(month: number, locale: Locale, withYear?: number): string {
  return new Date(Date.UTC(withYear ?? 2026, month - 1, 1)).toLocaleDateString(locale, {
    month: "long",
    year: withYear ? "numeric" : undefined,
    timeZone: "UTC",
  });
}

/**
 * Orders → Клиенты (S-05): the segments builder over the clients table.
 * The segment may include clients without consent; the mailing count and the
 * hand-over to Mailing take consented clients only (LGPD).
 */
export function ClientsTab({ rows, filters, onFiltersChange, table, selectedClientId, onOpen }: Props) {
  const t = useTranslations("orders.clients");
  const tCities = useTranslations("cities");
  const locale = useLocale() as Locale;
  const [filtersOpen, setFiltersOpen] = useState(false);

  const months = useMemo(() => lastOrderMonths(rows), [rows]);
  const inSegment = useMemo(() => rows.filter((r) => matchesSegment(r, filters)), [rows, filters]);
  const summary = segmentSummary(inSegment);
  const active = activeFilterCount(filters);
  const set = (patch: Partial<SegmentFilters>) => onFiltersChange({ ...filters, ...patch });
  const mailingHref = `/mailing?${segmentToParams(filters).toString()}`;

  const cityCode = (id: CityId) => cities.find((c) => c.id === id)?.code ?? "";
  const lastOrder = (r: ClientRow) => (r.lastPaidAt ? formatDate(r.lastPaidAt) : "—");
  const consent = (r: ClientRow) =>
    r.consentSince ? (
      <StatusChip tone="green">
        <Check className="size-3" aria-hidden="true" />
        {t("consentYes")}
      </StatusChip>
    ) : (
      <StatusChip tone="neutral">
        <Minus className="size-3" aria-hidden="true" />
        {t("consentNo")}
      </StatusChip>
    );
  const tags = (r: ClientRow) =>
    r.tags.length ? (
      <span className="flex flex-wrap gap-1">
        {r.tags.map((tag) => (
          <span key={tag} className="rounded-full bg-surface px-2 py-0.5 text-[11.5px] text-ink-soft">
            {t(`tag.${tag}`)}
          </span>
        ))}
      </span>
    ) : (
      "—"
    );

  const columns: Column<ClientRow>[] = [
    {
      id: "name",
      header: t("col.name"),
      sortValue: (r) => r.client.firstName,
      cell: (r) => (
        <button
          type="button"
          onClick={() => onOpen(r.client.id)}
          aria-current={r.client.id === selectedClientId ? "true" : undefined}
          className={cn(
            "text-left font-semibold hover:underline",
            r.client.id === selectedClientId && "text-primary",
          )}
        >
          {r.client.firstName}
        </button>
      ),
    },
    {
      id: "city",
      header: t("col.city"),
      sortValue: (r) => r.client.cityId,
      cell: (r) => cityCode(r.client.cityId),
    },
    { id: "district", header: t("col.district"), cell: (r) => r.client.district ?? "—" },
    { id: "source", header: t("col.source"), cell: (r) => r.source?.[locale] ?? "—" },
    {
      id: "orders",
      header: t("col.orders"),
      align: "right",
      sortValue: (r) => r.orderCount,
      cell: (r) => r.orderCount,
    },
    {
      id: "ltv",
      header: t("col.ltv"),
      align: "right",
      sortValue: (r) => r.ltvCents,
      cell: (r) => (r.ltvCents ? formatMoneyWhole(r.ltvCents) : "—"),
    },
    { id: "lastOrder", header: t("col.lastOrder"), sortValue: (r) => r.lastPaidAt ?? "", cell: lastOrder },
    { id: "consent", header: t("col.consent"), sortValue: (r) => (r.consentSince ? 1 : 0), cell: consent },
    { id: "tags", header: t("col.tags"), cell: tags },
  ];

  const select = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    options: [string, string][],
  ) => (
    <label className="flex flex-col gap-1 text-[13px]">
      <span className="text-ink-soft">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={field}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="flex flex-col gap-3" data-testid="clients-tab">
      <Card className="gap-3 p-4" data-testid="segment-builder">
        <div className="flex items-center justify-between gap-2">
          <CardLabel>{t("segment")}</CardLabel>
          <div className="flex items-center gap-2">
            {active > 0 && (
              <Button variant="ghost" size="sm" onClick={() => onFiltersChange(emptySegment)}>
                {t("reset")}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 md:hidden"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen((o) => !o)}
            >
              <SlidersHorizontal aria-hidden="true" />
              {active ? t("filtersCount", { count: active }) : t("filters")}
            </Button>
          </div>
        </div>

        <div className={cn("flex-col gap-3 md:flex", filtersOpen ? "flex" : "hidden")}>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
            {select(t("f.city"), filters.city, (v) => set({ city: v as SegmentFilters["city"] }), [
              ["all", t("any")],
              ...activeCityIds.map((id): [string, string] => [id, tCities(id)]),
            ])}
            {select(t("f.lastOrder"), filters.lastOrder, (v) => set({ lastOrder: v }), [
              ["any", t("any")],
              ...months.map((m): [string, string] => [
                m,
                monthName(Number(m.slice(5)), locale, Number(m.slice(0, 4))),
              ]),
              ["none", t("neverPaid")],
            ])}
            {select(
              t("f.birthMonth"),
              filters.birthMonth === null ? "any" : String(filters.birthMonth),
              (v) => set({ birthMonth: v === "any" ? null : Number(v) }),
              [
                ["any", t("any")],
                ...Array.from({ length: 12 }, (_, i): [string, string] => [
                  String(i + 1),
                  monthName(i + 1, locale),
                ]),
              ],
            )}
            {select(t("f.service"), filters.service, (v) => set({ service: v as ServiceKind | "any" }), [
              ["any", t("any")],
              ...serviceKinds.map((k): [string, string] => [k, t(`service.${k}`)]),
            ])}
            {select(
              t("f.spend"),
              filters.spend,
              (v) => set({ spend: v as SpendRange }),
              spendRanges.map((s): [string, string] => [s, t(`spend.${s}`)]),
            )}
            {select(
              t("f.consent"),
              filters.consent,
              (v) => set({ consent: v as SegmentFilters["consent"] }),
              [
                ["any", t("any")],
                ["yes", t("consentYes")],
                ["no", t("consentNo")],
              ],
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("f.tags")}>
            <span className="mr-1 text-[13px] text-ink-soft">{t("f.tags")}</span>
            {clientTags.map((tag) => {
              const on = filters.tags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    set({ tags: on ? filters.tags.filter((x) => x !== tag) : [...filters.tags, tag] })
                  }
                  className={cn(
                    "min-h-9 rounded-full border px-3 text-[12.5px]",
                    on
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-input bg-card text-ink-soft",
                  )}
                >
                  {t(`tag.${tag}`)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2 border-t border-border pt-3 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-col gap-0.5 text-[13px]" data-testid="segment-summary">
            <span>
              {t("summary", { total: summary.total, recipients: summary.recipients })}
              {summary.withoutConsent > 0 && (
                <>
                  {" · "}
                  <b className="rounded bg-warning-soft px-1.5 font-semibold" data-testid="without-consent">
                    {t("withoutConsent", { count: summary.withoutConsent })}
                  </b>
                </>
              )}
            </span>
            <span className="text-xs text-muted-foreground">{t("consentRule")}</span>
          </div>
          {summary.recipients > 0 ? (
            <Button asChild variant="whatsapp" className="min-h-11 font-semibold md:min-h-9">
              <Link href={mailingHref} prefetch={false}>
                {t("mailing", { count: summary.recipients })}
              </Link>
            </Button>
          ) : (
            <Button variant="whatsapp" disabled className="min-h-11 font-semibold md:min-h-9">
              {t("mailing", { count: 0 })}
            </Button>
          )}
        </div>
      </Card>

      {inSegment.length === 0 ? (
        <Card className="items-start gap-2 p-4" data-testid="segment-empty">
          <p className="text-sm">{t("empty")}</p>
          <Button variant="outline" size="sm" onClick={() => onFiltersChange(emptySegment)}>
            {t("reset")}
          </Button>
        </Card>
      ) : table ? (
        <div className="overflow-x-auto" data-testid="clients-table">
          <DataTable
            columns={columns}
            rows={inSegment}
            rowKey={(r) => r.client.id}
            initialSort={{ columnId: "ltv", dir: "desc" }}
          />
        </div>
      ) : (
        <div
          role="list"
          aria-label={t("listLabel")}
          className="flex flex-col gap-2"
          data-testid="clients-list"
        >
          {[...inSegment]
            .sort((a, b) => b.ltvCents - a.ltvCents)
            .map((r) => (
              <Card key={r.client.id} role="listitem" className="gap-0 p-0">
                <button
                  type="button"
                  onClick={() => onOpen(r.client.id)}
                  className="flex min-h-11 flex-col gap-1.5 p-3 text-left text-[13px]"
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="flex flex-col">
                      <b className="text-[15px] font-semibold">{r.client.firstName}</b>
                      <span className="text-ink-soft">
                        {[tCities(r.client.cityId), r.client.district].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    {consent(r)}
                  </span>
                  <span className="text-ink-soft">
                    {t("cardLine", {
                      orders: r.orderCount,
                      ltv: r.ltvCents ? formatMoneyWhole(r.ltvCents) : "—",
                      last: lastOrder(r),
                    })}
                  </span>
                  {r.tags.length > 0 && tags(r)}
                </button>
              </Card>
            ))}
        </div>
      )}
    </div>
  );
}
