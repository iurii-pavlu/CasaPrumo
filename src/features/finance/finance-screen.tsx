"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useCityFilter } from "@/components/shell/city-filter";
import { useDemoRole } from "@/components/shell/demo-role";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ledgerEntries,
  payouts as seedPayouts,
  type FinancePeriodId,
  type LedgerEntry,
  type Payout,
} from "@/demo/finance";
import { people } from "@/demo/company";
import { clients, orders } from "@/demo/orders";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { canEditFinance } from "@/lib/permissions";
import { AddEntryDrawer } from "./add-entry-drawer";
import { LedgerTab } from "./ledger-tab";
import { MarkPaidDrawer } from "./mark-paid-drawer";
import { markPayoutPaid } from "./payouts";
import { PayoutsTab } from "./payouts-tab";
import { shortRange, type BreakdownDimension, type LedgerTypeFilter } from "./logic";
import { PnlTab } from "./pnl-tab";
import { SummaryTab } from "./summary-tab";
import { TaxesTab } from "./taxes-tab";

const tabIds = ["summary", "ledger", "pnl", "payouts", "taxes"] as const;
type TabId = (typeof tabIds)[number];

/**
 * Finance (S-14, docs/03_screens.md, no mockup): Сводка, Операции, P&L,
 * Выплаты, Налоги. Unmatched Pix and the accountant package come with A-24b.
 */
export function FinanceScreen() {
  const t = useTranslations("finance");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const [role] = useDemoRole();
  const [city] = useCityFilter();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const tabParam = params.get("tab");
  const tab: TabId = (tabIds as readonly string[]).includes(tabParam ?? "") ? (tabParam as TabId) : "summary";
  const setTab = (next: string) => {
    const sp = new URLSearchParams(params);
    if (next === "summary") sp.delete("tab");
    else sp.set("tab", next);
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const [added, setAdded] = useState<LedgerEntry[]>([]);
  const [adding, setAdding] = useState(false);
  const [typeFilter, setTypeFilter] = useState<LedgerTypeFilter>("all");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [period, setPeriod] = useState<FinancePeriodId>("week");
  const [dimension, setDimension] = useState<BreakdownDimension>("city");
  const [openOrder, setOpenOrder] = useState<string | null>(null);
  const [payouts, setPayouts] = useState<readonly Payout[]>(seedPayouts);
  const [paying, setPaying] = useState<Payout | null>(null);

  const canEdit = canEditFinance(role);
  const entries = [...added, ...ledgerEntries];
  const addedIds = new Set(added.map((e) => e.id));
  const order = orders.find((o) => o.number === openOrder);
  const orderClient = order && clients.find((c) => c.id === order.clientId);
  const orderEntries = ledgerEntries.filter((e) => e.orderNumber === openOrder);

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-4">
          <SkeletonBlock className="h-24" />
          <div className="grid gap-4 lg:grid-cols-3">
            <SkeletonBlock className="h-80" />
            <SkeletonBlock className="h-56" />
            <SkeletonBlock className="h-40" />
          </div>
        </div>
      }
      empty={{ text: t("empty") }}
      errorText={t("error")}
    >
      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="overflow-x-auto">
            <TabsList>
              {tabIds.map((id) => (
                <TabsTrigger key={id} value={id}>
                  {t(`tabs.${id}`)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {city !== "all" && (
            <p className="text-xs text-muted-foreground" data-testid="finance-city-note">
              {t("companyWide", { city: tCities(city) })}
            </p>
          )}
        </div>

        <TabsContent value="summary">
          <SummaryTab
            onOpenPnl={() => setTab("pnl")}
            onShowMissingReceipts={() => {
              setTypeFilter("all");
              setOnlyMissing(true);
              setTab("ledger");
            }}
          />
        </TabsContent>

        <TabsContent value="ledger">
          <LedgerTab
            entries={entries}
            addedIds={addedIds}
            city={city}
            type={typeFilter}
            onTypeChange={setTypeFilter}
            onlyMissing={onlyMissing}
            onOnlyMissingChange={setOnlyMissing}
            onAdd={canEdit ? () => setAdding(true) : undefined}
            onOpenOrder={setOpenOrder}
          />
        </TabsContent>

        <TabsContent value="payouts">
          <PayoutsTab payouts={payouts} onMarkPaid={canEdit ? setPaying : undefined} />
        </TabsContent>

        <TabsContent value="taxes">
          <TaxesTab />
        </TabsContent>

        <TabsContent value="pnl">
          <PnlTab
            period={period}
            onPeriodChange={setPeriod}
            dimension={dimension}
            onDimensionChange={setDimension}
          />
        </TabsContent>
      </Tabs>

      {canEdit && (
        <AddEntryDrawer
          open={adding}
          onOpenChange={setAdding}
          onAdd={(entry) => {
            setAdded((prev) => [{ ...entry, id: `new-${prev.length + 1}` }, ...prev]);
            setTypeFilter("all");
            setOnlyMissing(false);
            toast(t("add.added"));
          }}
        />
      )}

      {canEdit && (
        <MarkPaidDrawer
          payout={paying}
          onOpenChange={(next) => !next && setPaying(null)}
          onConfirm={(payout, input) => {
            const person = people.find((p) => p.id === payout.personId)?.displayName;
            const { payout: paid, entry } = markPayoutPaid(role, payout, input, (p) => ({
              ru: `Выплата · ${person?.ru ?? p.personId}, ${shortRange(p.period)}`,
              "pt-BR": `Repasse · ${person?.["pt-BR"] ?? p.personId}, ${shortRange(p.period)}`,
            }));
            setPayouts((prev) => prev.map((p) => (p.id === paid.id ? paid : p)));
            setAdded((prev) => [{ ...entry, id: `new-${prev.length + 1}` }, ...prev]);
            setPaying(null);
            toast(t("payouts.marked"));
          }}
        />
      )}

      <Drawer
        open={order !== undefined}
        onOpenChange={(next) => !next && setOpenOrder(null)}
        title={order ? t("order.title", { number: order.number, client: orderClient?.firstName ?? "" }) : ""}
      >
        {order && (
          <dl className="flex flex-col gap-2 text-sm" data-testid="finance-order">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("order.job")}</dt>
              <dd className="text-right">{order.title[locale]}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("order.city")}</dt>
              <dd>{tCities(order.cityId)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("order.amount")}</dt>
              <dd className="font-semibold tabular-nums">
                {order.amountCents === null ? "—" : formatMoney(order.amountCents)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("order.paidAt")}</dt>
              <dd>{order.paidAt ? formatDate(order.paidAt) : t("order.notPaid")}</dd>
            </div>
            <dt className="mt-2 font-semibold">{t("order.payments")}</dt>
            {orderEntries.map((e) => (
              <dd key={e.id} className="flex justify-between gap-3">
                <span>
                  {formatDate(e.date)} · {t(`categories.${e.category}`)} · {t(`methods.${e.method}`)}
                </span>
                <span className="tabular-nums">{formatMoney(e.amountCents)}</span>
              </dd>
            ))}
          </dl>
        )}
      </Drawer>
    </ScreenState>
  );
}
