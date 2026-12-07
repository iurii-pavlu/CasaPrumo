"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { inCity, useCityFilter } from "@/components/shell/city-filter";
import { useDemoRole } from "@/components/shell/demo-role";
import { DiscussButton } from "@/components/shell/discuss-button";
import { usePlainView } from "@/components/shell/plain-view";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Drawer } from "@/components/blocks/drawer";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { company, funnel7d, leadsThisWeek } from "@/demo/company";
import { objectives } from "@/demo/goals";
import { clients, orders as seedOrders } from "@/demo/orders";
import { clientProfiles, defaultSelectedClientId, type RefusalReason } from "@/demo/orders-board";
import { averageTicketCents, paidOrdersInSprint } from "@/demo/selectors";
import type { OrderStatus } from "@/demo/types";
import { formatMoneyWhole } from "@/lib/format";
import { canSeeMargin } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { ClientPanel } from "./client-panel";
import { applyMove, matchesQuery, moveStep, percent, type BoardOrder } from "./logic";
import { PaidOverrideDialog, RefusalDialog } from "./move-dialogs";
import { OrdersTable } from "./orders-table";
import { PipelineBoard } from "./pipeline-board";
import { PixSheet } from "./pix-sheet";
import { useDesktop } from "./use-desktop";

const tabIds = ["pipeline", "clients", "cases", "price-test", "follow-ups"] as const;
type TabId = (typeof tabIds)[number];

const clientById = new Map(clients.map((c) => [c.id, c]));
const kr = (id: string) => objectives.flatMap((o) => o.keyResults).find((k) => k.id === id);
const defaultOrder = seedOrders.find((o) => o.clientId === defaultSelectedClientId && o.status !== "paid");

/** Orders (S-04, docs/mockups/Market.dc.html): KPI strip, tabs, pipeline and client drawer. */
export function OrdersScreen() {
  const t = useTranslations("orders");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [role] = useDemoRole();
  const [plainView] = usePlainView();
  const [city] = useCityFilter();
  const desktop = useDesktop();
  const searchRef = useRef<HTMLInputElement>(null);

  const [board, setBoard] = useState<BoardOrder[]>(() => seedOrders.map((o) => ({ ...o })));
  const [selected, setSelected] = useState<string | null>(defaultOrder?.number ?? null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<{ number: string; to: "lost" | "paid" } | null>(null);
  const [pixFor, setPixFor] = useState<string | null>(null);

  const tabParam = params.get("tab");
  const tab: TabId = (tabIds as readonly string[]).includes(tabParam ?? "")
    ? (tabParam as TabId)
    : "pipeline";
  const setTab = (next: string) => {
    const sp = new URLSearchParams(params);
    if (next === "pipeline") sp.delete("tab");
    else sp.set("tab", next);
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  // "/" focuses the search (docs/03_screens.md §4.1).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const visible = useMemo(
    () =>
      board.filter(
        (o) =>
          inCity(city, o.cityId) &&
          matchesQuery(o, clientById.get(o.clientId), query, clientProfiles[o.clientId]?.address ?? ""),
      ),
    [board, query, city],
  );

  // The panel follows the filters: a client outside the selected city is not shown.
  const selectedOrder = visible.find((o) => o.number === selected) ?? null;
  const selectedClient = selectedOrder ? clientById.get(selectedOrder.clientId) : undefined;
  const pixOrder = board.find((o) => o.number === pixFor) ?? null;

  const statusLabel = (s: OrderStatus) => t(`status.${s}`);
  const done = (number: string, to: OrderStatus, extra?: Parameters<typeof applyMove>[3]) => {
    setBoard((b) => applyMove(b, number, to, extra));
    toast(t("toast.moved", { number, status: statusLabel(to) }));
  };

  const requestMove = (number: string, to: OrderStatus) => {
    const order = board.find((o) => o.number === number);
    if (!order) return;
    const step = moveStep(order.status, to);
    if (step === "none") return;
    if (step === "move") done(number, to);
    else setPending({ number, to: step === "refusalReason" ? "lost" : "paid" });
  };

  const open = (number: string) => {
    setSelected(number);
    if (!desktop) setSheetOpen(true);
  };

  const newLead = () => toast(t("toast.newLeadSoon"));

  const paid = paidOrdersInSprint().length;
  const paidTarget = kr("kr1")?.target ?? 25;
  const ticketTarget = kr("kr2")?.target ?? 75_000;
  const conversion = percent(funnel7d.agreed, funnel7d.leads);
  const kpis = [
    {
      id: "leads",
      label: t("kpi.leads"),
      value: String(leadsThisWeek.count),
      sub: t("kpi.leadsDelta", { delta: leadsThisWeek.changeVsLastWeek }),
      delta: leadsThisWeek.changeVsLastWeek,
    },
    {
      id: "conversion",
      label: t("kpi.conversion"),
      value: conversion === null ? "—" : `${conversion}%`,
      sub: t("kpi.conversionSub", { target: 25, agreed: funnel7d.agreed, leads: funnel7d.leads }),
    },
    {
      id: "ticket",
      label: t("kpi.ticket"),
      value: formatMoneyWhole(averageTicketCents()),
      sub: t("kpi.target", { value: formatMoneyWhole(ticketTarget) }),
    },
    {
      id: "paid",
      label: t("kpi.paid"),
      value: String(paid),
      sub: t("kpi.paidSub", { target: paidTarget }),
    },
  ];

  const panel =
    selectedOrder && selectedClient ? (
      <ClientPanel
        order={selectedOrder}
        client={selectedClient}
        clientOrders={board.filter((o) => o.clientId === selectedClient.id)}
        showMargin={canSeeMargin(role)}
        onMove={(to) => requestMove(selectedOrder.number, to)}
        onPix={() => setPixFor(selectedOrder.number)}
        onClose={desktop ? () => setSelected(null) : undefined}
      />
    ) : null;

  const skeleton = (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <SkeletonBlock key={i} className="h-20" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <SkeletonBlock key={i} className="h-40" />
        ))}
      </div>
    </div>
  );

  return (
    <ScreenState
      skeleton={skeleton}
      isEmpty={board.length === 0}
      empty={{ text: t("empty"), action: { label: t("newLead"), onClick: newLead } }}
    >
      <div className="flex flex-col gap-4" data-testid="orders-screen">
        {city !== "all" && <p className="-mb-2 text-xs text-muted-foreground">{t("kpiAllCities")}</p>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {kpis.map((k) => (
            <div key={k.id} className="group relative">
              <KpiTile label={k.label} value={k.value} sub={k.sub} delta={k.delta} className="h-full" />
              <DiscussButton
                topic={k.label}
                className="absolute top-2 right-2 hidden opacity-0 group-hover:opacity-100 focus-visible:opacity-100 md:inline-flex"
              />
            </div>
          ))}
        </div>

        <Tabs value={tab} onValueChange={setTab}>
          <div className="flex flex-wrap items-center gap-3">
            <TabsList variant="line" className="-mx-1 max-w-full justify-start overflow-x-auto">
              {tabIds.map((id) => (
                <TabsTrigger key={id} value={id} className="min-h-11 flex-none px-2">
                  {t(`tabs.${id}`)}
                </TabsTrigger>
              ))}
            </TabsList>
            <div className="flex w-full flex-1 items-center gap-2 md:w-auto md:justify-end">
              <label className="relative flex-1 md:max-w-[220px]">
                <span className="sr-only">{t("search")}</span>
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("searchPlaceholder")}
                  className="min-h-11 w-full rounded-md border border-input bg-card pr-2 pl-8 text-[13px] md:min-h-9"
                />
              </label>
              <Button onClick={newLead} className="min-h-11 font-semibold md:min-h-9">
                {t("newLead")}
              </Button>
            </div>
          </div>

          <TabsContent value="pipeline" className="mt-2">
            {plainView ? (
              <OrdersTable orders={visible} />
            ) : (
              <div className="flex items-start gap-4">
                <div className="min-w-0 flex-1">
                  <PipelineBoard
                    orders={visible}
                    selected={selected}
                    desktop={desktop}
                    onOpen={open}
                    onDrop={requestMove}
                  />
                </div>
                {desktop && panel && (
                  <Card className="w-[340px] shrink-0 gap-0 p-4" data-testid="client-aside">
                    {panel}
                  </Card>
                )}
              </div>
            )}
          </TabsContent>
          {tabIds
            .filter((id) => id !== "pipeline")
            .map((id) => (
              <TabsContent key={id} value={id} className="mt-2">
                <Card className={cn("items-start gap-2 p-4")}>
                  <p className="text-sm text-muted-foreground">{t("tabSoon")}</p>
                  <Button variant="outline" size="sm" onClick={() => setTab("pipeline")}>
                    {t("backToPipeline")}
                  </Button>
                </Card>
              </TabsContent>
            ))}
        </Tabs>
      </div>

      {!desktop && selectedClient && (
        <Drawer open={sheetOpen} onOpenChange={setSheetOpen} title={t("drawer.label")}>
          {panel}
        </Drawer>
      )}
      <RefusalDialog
        orderNumber={pending?.to === "lost" ? pending.number : null}
        onCancel={() => setPending(null)}
        onConfirm={(reason: RefusalReason) => {
          if (pending) done(pending.number, "lost", { refusalReason: reason });
          setPending(null);
        }}
      />
      <PaidOverrideDialog
        orderNumber={pending?.to === "paid" ? pending.number : null}
        canOverride={role === "owner"}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending) done(pending.number, "paid", { paidOverride: true, paidAt: company.today });
          setPending(null);
        }}
      />
      <PixSheet order={pixOrder} onClose={() => setPixFor(null)} />
    </ScreenState>
  );
}
