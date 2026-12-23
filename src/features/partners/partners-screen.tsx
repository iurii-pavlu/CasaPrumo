"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { KrProgress } from "@/components/blocks/kr-progress";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useCityFilter } from "@/components/shell/city-filter";
import { ReadOnlyNote, useCanEdit } from "@/components/shell/module-access";
import { useDemoRole } from "@/components/shell/demo-role";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { company } from "@/demo/company";
import { formatMoneyWhole } from "@/lib/format";
import { canEditPartnerTerms } from "@/lib/permissions";
import {
  activePartnerCount,
  addPartner,
  commissionText,
  partnerRows,
  rowsInCity,
  rowTotals,
  type NewPartnerForm,
  type PartnerRow,
} from "./logic";
import type { PartnersData } from "./data";
import { NewPartnerSheet } from "./new-partner-sheet";
import { PartnerStatusChip } from "./parts";
import { createPartnerAction } from "./actions";
import { usePartners } from "./use-partners";

/** Partners B2B (S-19): KR strip, partner table, "+ Партнёр". */
export function PartnersScreen({ data }: { data: PartnersData }) {
  const t = useTranslations("partners");
  const tTypes = useTranslations("partners.types");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const [role] = useDemoRole();
  const router = useRouter();
  const [city] = useCityFilter();
  const canEdit = useCanEdit("partners");
  const { partners, add } = usePartners(data.partners, { local: !data.onServer });
  const [formOpen, setFormOpen] = useState(false);

  const all = partnerRows(partners, data.orders, data.ledger, data.clientPartner);
  const rows = rowsInCity(all, city);
  const total = rowTotals(rows);
  const active = activePartnerCount(partners);
  // The Goals key result this screen feeds (Цель 3 · Репутация); none in the sprint hides the strip.
  const target = data.partnersTarget;
  const cityLabel = city === "all" ? t("allCities") : tCities(city);

  /** True when the partner was added (the sheet then closes; otherwise it stays open with the form). */
  const save = async (form: NewPartnerForm): Promise<boolean> => {
    if (data.onServer) {
      // B-42b: saved on the server with its journal entry; the list reloads from it.
      let result: Awaited<ReturnType<typeof createPartnerAction>>;
      try {
        result = await createPartnerAction(form);
      } catch {
        // The request may or may not have reached the server: reload and say so.
        toast.error(t("serverErrors.network"));
        router.refresh();
        return false;
      }
      if (result.status === "ok") {
        toast(t("form.saved", { name: form.name.trim() }));
        router.refresh();
        return true;
      }
      if (result.status !== "demo") {
        toast.error(t(`serverErrors.${result.status}`));
        return false;
      }
    }
    const partner = addPartner(role, form, partners, company.today);
    add(partner);
    toast(t("form.saved", { name: partner.name }));
    return true;
  };

  const columns: Column<PartnerRow>[] = [
    {
      id: "name",
      header: t("columns.partner"),
      sortValue: (r) => r.partner.name,
      cell: (r) => (
        <Link href={`/partners/${r.partner.id}`} className="font-semibold text-primary hover:underline">
          {r.partner.name}
        </Link>
      ),
    },
    { id: "type", header: t("columns.type"), cell: (r) => tTypes(r.partner.type) },
    {
      id: "city",
      header: t("columns.city"),
      cell: (r) => (r.partner.cityId ? tCities(r.partner.cityId) : "—"),
    },
    {
      id: "status",
      header: t("columns.status"),
      cell: (r) => <PartnerStatusChip status={r.partner.status} />,
    },
    {
      id: "orders",
      header: t("columns.orders"),
      align: "right",
      sortValue: (r) => r.orders.length,
      cell: (r) => r.orders.length,
    },
    {
      id: "revenue",
      header: t("columns.revenue"),
      align: "right",
      sortValue: (r) => r.revenueCents,
      cell: (r) => formatMoneyWhole(r.revenueCents),
    },
    {
      id: "commission",
      header: t("columns.commission"),
      align: "right",
      sortValue: (r) => r.partner.contract?.commissionBp ?? null,
      cell: (r) => commissionText(r.partner.contract?.commissionBp, locale),
    },
  ];

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-3">
          <SkeletonBlock className="h-20" />
          <SkeletonBlock className="h-72" />
        </div>
      }
      empty={{ text: t("empty") }}
      errorText={t("error")}
    >
      <div className="flex flex-col gap-3">
        <ReadOnlyNote page="partners" />
        {target !== null && target > 0 && (
          <Card className="gap-3 p-4" data-testid="partners-kr">
            <KrProgress label={t("kr")} valueText={`${active} / ${target}`} progress={active / target} />
            <p className="text-xs text-muted-foreground">{t("krNote")}</p>
          </Card>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold">{t("listTitle", { city: cityLabel })}</h2>
          <div className="flex flex-wrap gap-2">
            <DiscussButton topic={t("discuss")} />
            {canEdit && (
              <Button onClick={() => setFormOpen(true)} data-testid="add-partner">
                <Plus aria-hidden="true" />
                {t("add")}
              </Button>
            )}
          </div>
        </div>

        {rows.length === 0 ? (
          <Card className="p-4 text-sm text-muted-foreground" data-testid="partners-empty">
            {t("emptyCity", { city: cityLabel })}
          </Card>
        ) : (
          <>
            <Card className="hidden p-4 md:flex" data-testid="partners-table">
              <DataTable
                columns={columns}
                rows={rows}
                rowKey={(r) => r.partner.id}
                initialSort={{ columnId: "revenue", dir: "desc" }}
                totals={{
                  name: t("total"),
                  orders: total.orders,
                  revenue: formatMoneyWhole(total.revenueCents),
                }}
                footnote={t("footnote")}
              />
            </Card>

            <ul className="flex flex-col gap-2 md:hidden" data-testid="partners-cards">
              {rows.map((r) => (
                <li key={r.partner.id}>
                  <Link
                    href={`/partners/${r.partner.id}`}
                    className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <b className="font-semibold">{r.partner.name}</b>
                      <PartnerStatusChip status={r.partner.status} />
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {tTypes(r.partner.type)}
                      {r.partner.cityId && ` · ${tCities(r.partner.cityId)}`}
                    </span>
                    <span className="flex justify-between text-sm tabular-nums">
                      <span>{t("ordersCount", { count: r.orders.length })}</span>
                      <span>{formatMoneyWhole(r.revenueCents)}</span>
                      <span>{commissionText(r.partner.contract?.commissionBp, locale)}</span>
                    </span>
                  </Link>
                </li>
              ))}
              <li className="px-1 text-xs text-muted-foreground">{t("footnote")}</li>
            </ul>
          </>
        )}

        <NewPartnerSheet
          open={formOpen}
          onOpenChange={setFormOpen}
          defaultCityId={city === "all" ? "blumenau" : city}
          canSetTerms={canEditPartnerTerms(role)}
          onSave={save}
          onServer={data.onServer}
        />
      </div>
    </ScreenState>
  );
}
