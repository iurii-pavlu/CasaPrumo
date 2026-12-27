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
  type AccountantPackage,
  type FinancePeriodId,
  type LedgerEntry,
  type Payout,
  type UnmatchedPix,
} from "@/demo/finance";
import { formatDate } from "@/lib/dates";
import { downloadFromServer } from "@/lib/download";
import { formatMoney } from "@/lib/format";
import { canEditFinance, canExportFinance } from "@/lib/permissions";
import { AccountantTab } from "./accountant-tab";
import { approvePackage, packageFileName } from "./accountant-package";
import { AddEntryDrawer, type LedgerChange } from "./add-entry-drawer";
import { CancelRefundDrawer, PaymentMoneyDrawer } from "./payment-money-drawer";
import { DecideRefundDrawer } from "./refund-decide";
import type { FinanceData } from "./data";
import { ledgerExportUrl, packageExportUrl } from "./export";
import { FinanceDataProvider } from "./finance-context";
import { lockOf } from "./ledger-entry";
import { LedgerTab } from "./ledger-tab";
import { ReceiptDrawer } from "./receipt-drawer";
import { receiptPath } from "./receipt-upload";
import { MarkPaidDrawer } from "./mark-paid-drawer";
import { payInstallerPayoutAction } from "./payout-actions";
import { UndoPayoutDrawer } from "./payout-owner";
import { markPayoutPaid } from "./payouts";
import { PayoutsTab } from "./payouts-tab";
import { shortRange, type BreakdownDimension, type LedgerTypeFilter } from "./logic";
import { PixTab } from "./pix-tab";
import { PnlTab } from "./pnl-tab";
import { SummaryTab } from "./summary-tab";
import { TaxesTab } from "./taxes-tab";
import { matchPixAction } from "./pix-actions";
import { matchUnmatchedPix, replaceEntries } from "./unmatched";

const tabIds = ["summary", "ledger", "pnl", "payouts", "taxes", "pix", "accountant"] as const;
type TabId = (typeof tabIds)[number];

/**
 * Finance (S-14, docs/03_screens.md, no mockup): Сводка, Операции, P&L,
 * Выплаты, Налоги, Pix без заказа, Пакет бухгалтеру. The owner writes; the
 * accountant reads and exports (read-only mode). The data comes from a
 * repository (B-06b: the demo set or the database). A hand-typed ledger row is
 * added, changed and deleted on the server with the database (B-27); in the
 * demo, and for the other tabs' changes until their services land, changes
 * live in screen state. Downloads are built and journalled on the server
 * (export service).
 */
export function FinanceScreen({ data }: { data: FinanceData }) {
  return (
    <FinanceDataProvider data={data}>
      <FinanceTabs data={data} />
    </FinanceDataProvider>
  );
}

function FinanceTabs({ data }: { data: FinanceData }) {
  const { clients, orders, people, calendar } = data;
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
  /** The entry drawer: "new" for «+ Операция», a row to change it, null when closed. */
  const [editing, setEditing] = useState<LedgerEntry | "new" | null>(null);
  /** The row whose receipt is being attached or replaced. */
  const [receiptFor, setReceiptFor] = useState<LedgerEntry | null>(null);
  /** Rows deleted on this page (demo). */
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [typeFilter, setTypeFilter] = useState<LedgerTypeFilter>("all");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [period, setPeriod] = useState<FinancePeriodId>("week");
  const [dimension, setDimension] = useState<BreakdownDimension>("city");
  const [openOrder, setOpenOrder] = useState<string | null>(null);
  const [payouts, setPayouts] = useState<readonly Payout[]>(data.payouts);
  // By id, so a refresh after a refused save shows the payout's new amount in the open window
  // (B-47 review); a payout paid meanwhile closes it.
  const [payingId, setPayingId] = useState<string | null>(null);
  const shownPayouts = data.onServer ? data.payouts : payouts;
  const paying = shownPayouts.find((p) => p.id === payingId && p.status === "due") ?? null;
  const [undoing, setUndoing] = useState<Payout | null>(null);
  const [money, setMoney] = useState<LedgerEntry | null>(null);
  const [deciding, setDeciding] = useState<LedgerEntry | null>(null);
  /** Seed entries updated in place (a matched Pix), by id. */
  const [updated, setUpdated] = useState<Record<string, LedgerEntry>>({});
  const [demoPix, setPix] = useState<readonly UnmatchedPix[]>(data.unmatchedPix);
  /** With the database the inbox is the server's, read again after each match (B-25c). */
  const pix = data.onServer ? data.unmatchedPix : demoPix;
  const [packages, setPackages] = useState<readonly AccountantPackage[]>(data.accountantPackages);

  const canEdit = canEditFinance(role);
  const canExport = canExportFinance(role);
  const entries = [...added, ...replaceEntries(data.ledger, updated)].filter((e) => !removed.has(e.id));
  /** A Pix that matched no order already has its income row: it changes with the Pix, never by hand. */
  const pixRows = new Set(data.unmatchedPix.map((p) => p.ledgerEntryId));
  const isLocked = (e: LedgerEntry) => lockOf(e) !== null || pixRows.has(e.id);

  const applyChange = (change: LedgerChange, onServer: boolean) => {
    if (onServer) {
      // The server has the row; read the ledger again.
      router.refresh();
    } else if (change.kind === "add") {
      setAdded((prev) => [{ ...change.entry, id: `new-${prev.length + 1}` }, ...prev]);
    } else if (change.kind === "edit") {
      const { entry } = change;
      if (added.some((e) => e.id === entry.id))
        setAdded((prev) => prev.map((e) => (e.id === entry.id ? entry : e)));
      else setUpdated((prev) => ({ ...prev, [entry.id]: entry }));
    } else {
      setRemoved((prev) => new Set(prev).add(change.id));
    }
    if (change.kind === "add") {
      setTypeFilter("all");
      setOnlyMissing(false);
    }
    const done = { add: "add.saved", edit: "add.savedEdit", delete: "add.deleted" } as const;
    toast(t(done[change.kind]), onServer ? undefined : { description: t("add.savedDemo") });
  };
  const applyReceipt = (entry: LedgerEntry, onServer: boolean) => {
    if (onServer) router.refresh();
    else if (added.some((e) => e.id === entry.id))
      setAdded((prev) => prev.map((e) => (e.id === entry.id ? entry : e)));
    else setUpdated((prev) => ({ ...prev, [entry.id]: entry }));
    toast(t("receipt.saved"), onServer ? undefined : { description: t("add.savedDemo") });
  };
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
            onAdd={canEdit ? () => setEditing("new") : undefined}
            onEdit={canEdit ? setEditing : undefined}
            onReceipt={canEdit ? setReceiptFor : undefined}
            receiptHref={data.onServer ? (e) => receiptPath(e.id) : undefined}
            isLocked={isLocked}
            onMoney={canEdit && data.onServer ? setMoney : undefined}
            onDecide={canEdit && data.onServer ? setDeciding : undefined}
            onExport={
              canExport
                ? () =>
                    downloadFromServer(
                      ledgerExportUrl({ city, type: typeFilter, onlyMissing }),
                      `casa-prumo-ledger-${calendar.today}.csv`,
                    ).catch(() => toast.error(t("export.failed")))
                : undefined
            }
            onOpenOrder={setOpenOrder}
          />
        </TabsContent>

        <TabsContent value="payouts">
          <PayoutsTab
            payouts={shownPayouts}
            onMarkPaid={canEdit ? (p) => setPayingId(p.id) : undefined}
            onUndo={canEdit && data.onServer ? setUndoing : undefined}
            ownerServer={canEdit && data.onServer}
          />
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
                ? async (p, candidate) => {
                    const matchOrder = candidate.order;
                    if (data.onServer) {
                      // The server links the same payment and income row and moves the order (B-25c).
                      const result = candidate.server
                        ? await matchPixAction(p.id, candidate.server.orderId, candidate.server.dueCents)
                        : ({ status: "not_payable" } as const);
                      if (result.status === "ok") {
                        toast(
                          t(result.orderStatus === "paid" ? "pix.matchedPaid" : "pix.matchedSaved", {
                            number: matchOrder.number,
                          }),
                        );
                        router.refresh();
                      } else if (result.status !== "demo") toast.error(t(`pix.status.${result.status}`));
                      if (result.status !== "demo") return;
                    }
                    const client = clients.find((c) => c.id === matchOrder.clientId)?.firstName ?? "";
                    const result = matchUnmatchedPix(
                      role,
                      p,
                      matchOrder,
                      entries,
                      "owner",
                      calendar.now,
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
            onDownload={
              canExport
                ? (month) =>
                    downloadFromServer(packageExportUrl(month), packageFileName(month)).catch(() =>
                      toast.error(t("export.failed")),
                    )
                : undefined
            }
            onApprove={
              canEdit
                ? (pkg) => {
                    const approved = approvePackage(
                      role,
                      pkg,
                      accountantPackageBuildDay,
                      calendar.today,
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

      {canEdit && editing !== null && (
        <AddEntryDrawer
          key={editing === "new" ? "new" : editing.id}
          open
          onOpenChange={(next) => !next && setEditing(null)}
          entry={editing === "new" ? null : editing}
          onDone={applyChange}
        />
      )}

      {canEdit && receiptFor !== null && (
        <ReceiptDrawer
          key={receiptFor.id}
          entry={receiptFor}
          onOpenChange={(next) => !next && setReceiptFor(null)}
          onDone={applyReceipt}
        />
      )}

      {canEdit && (
        <MarkPaidDrawer
          payout={paying}
          onOpenChange={(next) => !next && setPayingId(null)}
          onConfirm={async (payout, input) => {
            if (data.onServer) {
              // Saved on the server (B-47 B2b): the amount the screen showed, or refused as stale.
              const result = await payInstallerPayoutAction(
                payout.id,
                payout.accruedCents,
                input.method,
                input.paidOn,
              ).catch(() => ({ status: "error" as const }));
              if (result.status !== "ok") {
                toast.error(t(`payouts.server.status.${result.status}`));
                if (result.status === "stale" || result.status === "not_due") router.refresh();
                return;
              }
              setPayingId(null);
              router.refresh();
              toast(t("payouts.server.marked"));
              return;
            }
            const person = people.find((p) => p.id === payout.personId)?.displayName;
            const { payout: paid, entry } = markPayoutPaid(role, payout, input, (p) => ({
              ru: `Выплата · ${person?.ru ?? p.personId}, ${shortRange(p.period)}`,
              "pt-BR": `Repasse · ${person?.["pt-BR"] ?? p.personId}, ${shortRange(p.period)}`,
            }));
            setPayouts((prev) => prev.map((p) => (p.id === paid.id ? paid : p)));
            setAdded((prev) => [{ ...entry, id: `new-${prev.length + 1}` }, ...prev]);
            setPayingId(null);
            toast(t("payouts.marked"));
          }}
        />
      )}

      {canEdit && data.onServer && money?.payment && (
        <PaymentMoneyDrawer
          key={money.id}
          entry={money}
          payment={money.payment}
          today={data.calendar.today}
          onClose={() => setMoney(null)}
        />
      )}
      {canEdit && data.onServer && money?.refund && (
        <CancelRefundDrawer key={money.id} refund={money.refund} onClose={() => setMoney(null)} />
      )}
      {canEdit && data.onServer && deciding?.refund?.decision && (
        <DecideRefundDrawer
          key={deciding.id}
          refund={{ ...deciding.refund, decision: deciding.refund.decision }}
          onClose={() => setDeciding(null)}
        />
      )}

      {canEdit && data.onServer && undoing !== null && (
        <UndoPayoutDrawer key={undoing.id} payout={undoing} onClose={() => setUndoing(null)} />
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
