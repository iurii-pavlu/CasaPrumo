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
  accountantPackageBuildDay,
  accountantPackages,
  ledgerEntries,
  payouts as seedPayouts,
  unmatchedPix,
  type AccountantPackage,
  type FinancePeriodId,
  type LedgerEntry,
  type Payout,
  type UnmatchedPix,
} from "@/demo/finance";
import { company, people } from "@/demo/company";
import { clients, orders } from "@/demo/orders";
import { downloadCsv } from "@/lib/csv";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { canEditFinance, canExportFinance } from "@/lib/permissions";
import { AccountantTab } from "./accountant-tab";
import { approvePackage } from "./accountant-package";
import { AddEntryDrawer } from "./add-entry-drawer";
import { LedgerTab } from "./ledger-tab";
import { MarkPaidDrawer } from "./mark-paid-drawer";
import { markPayoutPaid } from "./payouts";
import { PayoutsTab } from "./payouts-tab";
import { ledgerCsv, shortRange, type BreakdownDimension, type LedgerTypeFilter } from "./logic";
import { PixTab } from "./pix-tab";
import { PnlTab } from "./pnl-tab";
import { SummaryTab } from "./summary-tab";
import { TaxesTab } from "./taxes-tab";
import { matchUnmatchedPix, replaceEntries } from "./unmatched";

const tabIds = ["summary", "ledger", "pnl", "payouts", "taxes", "pix", "accountant"] as const;
type TabId = (typeof tabIds)[number];

/**
 * Finance (S-14, docs/03_screens.md, no mockup): Сводка, Операции, P&L,
 * Выплаты, Налоги, Pix без заказа, Пакет бухгалтеру. The owner writes; the
 * accountant reads and exports (read-only mode). Changes live in screen
 * state for the demo; Phase B moves them to the finance service.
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
  /** Seed entries updated in place (a matched Pix), by id. */
  const [updated, setUpdated] = useState<Record<string, LedgerEntry>>({});
  const [pix, setPix] = useState<readonly UnmatchedPix[]>(unmatchedPix);
  const [packages, setPackages] = useState<readonly AccountantPackage[]>(accountantPackages);

  const canEdit = canEditFinance(role);
  const canExport = canExportFinance(role);
  const entries = [...added, ...replaceEntries(ledgerEntries, updated)];
  const openPix = pix.filter((p) => !p.resolvedAt).length;
  const addedIds = new Set(added.map((e) => e.id));
  const order = orders.find((o) => o.number === openOrder);
  const orderClient = order && clients.find((c) => c.id === order.clientId);
  const orderEntries = entries.filter((e) => e.orderNumber === openOrder);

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
      {!canEdit && (
        <p className="mb-4 rounded-md bg-surface p-3 text-sm" data-testid="finance-readonly">
          {t("readOnly")}
        </p>
      )}
      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="overflow-x-auto">
            <TabsList>
              {tabIds.map((id) => (
                <TabsTrigger key={id} value={id}>
                  {t(`tabs.${id}`)}
                  {id === "pix" && openPix > 0 && (
                    <>
                      <span
                        className="ml-1 rounded-full bg-warning-soft px-1.5 text-xs tabular-nums"
                        aria-hidden
                      >
                        {openPix}
                      </span>
                      <span className="sr-only">{t("pix.openCount", { count: openPix })}</span>
                    </>
                  )}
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
            onExport={
              canExport
                ? (rows) =>
                    downloadCsv(
                      `casa-prumo-ledger-${company.today}.csv`,
                      ledgerCsv(rows, (e) => e.description[locale], {
                        headers: [
                          t("ledger.date"),
                          t("export.type"),
                          t("export.category"),
                          t("ledger.description"),
                          t("ledger.method"),
                          t("export.amount"),
                          t("ledger.order"),
                          t("ledger.receipt"),
                        ],
                        type: (type) => t(`types.${type}`),
                        category: (category) => t(`categories.${category}`),
                        method: (method) => t(`methods.${method}`),
                        yes: t("export.yes"),
                        no: t("export.no"),
                      }),
                    )
                : undefined
            }
            onOpenOrder={setOpenOrder}
          />
        </TabsContent>

        <TabsContent value="payouts">
          <PayoutsTab payouts={payouts} onMarkPaid={canEdit ? setPaying : undefined} />
        </TabsContent>

        <TabsContent value="taxes">
          <TaxesTab />
        </TabsContent>

        <TabsContent value="pix">
          <PixTab
            pix={pix}
            ledger={entries}
            onMatch={
              canEdit
                ? (p, matchOrder) => {
                    const client = clients.find((c) => c.id === matchOrder.clientId)?.firstName ?? "";
                    const result = matchUnmatchedPix(
                      role,
                      p,
                      matchOrder,
                      entries,
                      "owner",
                      company.now,
                      () => ({
                        ru: `Оплата заказа · ${client} (Pix, ${p.payerMasked})`,
                        "pt-BR": `Pagamento do pedido · ${client} (Pix, ${p.payerMasked})`,
                      }),
                    );
                    setUpdated((prev) => ({ ...prev, [result.entry.id]: result.entry }));
                    setPix((prev) => prev.map((x) => (x.id === result.pix.id ? result.pix : x)));
                    toast(t("pix.matched", { number: result.balance.order.number }));
                  }
                : undefined
            }
          />
        </TabsContent>

        <TabsContent value="accountant">
          <AccountantTab
            packages={packages}
            ledger={entries}
            pix={pix}
            canExport={canExport}
            onApprove={
              canEdit
                ? (pkg) => {
                    const approved = approvePackage(
                      role,
                      pkg,
                      accountantPackageBuildDay,
                      company.today,
                      "owner",
                    );
                    setPackages((prev) => prev.map((x) => (x.month === approved.month ? approved : x)));
                    toast(t("package.approved"));
                  }
                : undefined
            }
          />
        </TabsContent>

        <TabsContent value="pnl">
          <PnlTab
            entries={entries}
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
