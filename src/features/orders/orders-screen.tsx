"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { lazyPart } from "@/components/common/lazy-part";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { inCity, useCityFilter } from "@/components/shell/city-filter";
import { useDemoRole } from "@/components/shell/demo-role";
import { ReadOnlyNote, useCanEdit } from "@/components/shell/module-access";
import { DiscussButton } from "@/components/shell/discuss-button";
import { usePlainView } from "@/components/shell/plain-view";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Drawer, useOpenOnArrival } from "@/components/blocks/drawer";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { caseSlaHours, type ServiceCase } from "@/demo/cases";
import type { FollowUp } from "@/demo/leads";
import type { ClientProfile, RefusalReason } from "@/demo/orders-board";
import { priceTestRule, priceTestStart, priceTestSteps } from "@/demo/price-test";
import type { Client, Order, OrderStatus } from "@/demo/types";
import { formatMoneyWhole } from "@/lib/format";
import { cityNamePt } from "@/lib/city-names";
import { canManageClientData, canSeeMargin } from "@/lib/permissions";
import { useActivePriceStep } from "@/features/quote/use-active-price-step";
import { answerCaseAction, resolveCaseAction } from "./case-actions";
import { markAnswered, openCaseCount, resolveCase } from "./cases";
import type { OpenedCase } from "./new-case-sheet";
import { ClientPanel } from "./client-panel";
import { changeClientPhoneAction } from "./client-phone-actions";
import { placeLine, type ClientPlace } from "./client-place";
import { saveClientPlaceAction } from "./client-place-actions";
import type { SavePlaceOutcome } from "./client-place-sheet";
import type { SavePhoneOutcome } from "./client-phone-sheet";
import type { OrderPaymentState, OrdersData } from "./data";
import { followUpRepliedAction, openFollowUpAction } from "./follow-up-actions";
import { followUpQueue, markReplied, markSent } from "./follow-ups";
import { applyMove, matchesClientQuery, matchesQuery, moveStep, percent, type BoardOrder } from "./logic";
import { moveOrderAction } from "./move-actions";
import { newLeadAction } from "./lead-actions";
import {
  buildLead,
  findDuplicate,
  formErrorsOf,
  leadDraftOf,
  maskPhone,
  normalisePhone,
  type NewLeadForm,
} from "./new-lead";
import type { SaveLeadOutcome } from "./new-lead-sheet";
import { OrdersLookupsProvider } from "./orders-context";
import { OrdersTable } from "./orders-table";
import { PipelineBoard } from "./pipeline-board";
import { averageTicketSince, demoOrdersKpi, paidSince, type OrdersKpi } from "./kpi";
import { priceTestRows } from "./price-test";
import { buildClientRows, drawerOrderFor, emptySegment, type SegmentFilters } from "./segments";
import { useDesktop } from "./use-desktop";
import { distanceReadOnly } from "./travel-distance";

// A-37b: tabs other than the pipeline and the closed sheets and dialogs load on demand, so the
// first visit downloads less JS on a slow phone. Tabs keep server rendering for ?tab= links.
const CasesTab = lazyPart(() => import("./cases-tab").then((mod) => mod.CasesTab));
const ClientsTab = lazyPart(() => import("./clients-tab").then((mod) => mod.ClientsTab));
const FollowUpsTab = lazyPart(() => import("./follow-ups-tab").then((mod) => mod.FollowUpsTab));
const PriceTestTab = lazyPart(() => import("./price-test-tab").then((mod) => mod.PriceTestTab));
const CaseSheet = dynamic(() => import("./case-sheet").then((mod) => mod.CaseSheet), { ssr: false });
const EraseDataDialog = dynamic(() => import("./lgpd-dialogs").then((mod) => mod.EraseDataDialog), {
  ssr: false,
});
const ExportDataDialog = dynamic(() => import("./lgpd-dialogs").then((mod) => mod.ExportDataDialog), {
  ssr: false,
});
const NewLeadSheet = dynamic(() => import("./new-lead-sheet").then((mod) => mod.NewLeadSheet), {
  ssr: false,
});
const PaidOverrideDialog = dynamic(() => import("./move-dialogs").then((mod) => mod.PaidOverrideDialog), {
  ssr: false,
});
const NewCaseSheet = dynamic(() => import("./new-case-sheet").then((mod) => mod.NewCaseSheet), {
  ssr: false,
});
const PaymentSheet = dynamic(() => import("./payment-sheet").then((mod) => mod.PaymentSheet), {
  ssr: false,
});
const AgreementSheet = dynamic(() => import("./agreement-sheet").then((mod) => mod.AgreementSheet), {
  ssr: false,
});
const AmountSheet = dynamic(() => import("./agreement-sheet").then((mod) => mod.AmountSheet), {
  ssr: false,
});
const ClientPhoneSheet = dynamic(() => import("./client-phone-sheet").then((mod) => mod.ClientPhoneSheet), {
  ssr: false,
});
const ClientPlaceSheet = dynamic(() => import("./client-place-sheet").then((mod) => mod.ClientPlaceSheet), {
  ssr: false,
});
const PixSheet = dynamic(() => import("./pix-sheet").then((mod) => mod.PixSheet), { ssr: false });
const RefusalDialog = dynamic(() => import("./move-dialogs").then((mod) => mod.RefusalDialog), {
  ssr: false,
});

const tabIds = ["pipeline", "clients", "cases", "price-test", "follow-ups"] as const;
type TabId = (typeof tabIds)[number];

/** `?order=0145` from a job's «Открыть заказ», when that order is on the board. */
function linkedOrderNumber(param: string | null, orders: readonly Order[]): string | null {
  if (!param) return null;
  const number = `#${param}`;
  return orders.some((o) => o.number === number) ? number : null;
}

/**
 * Orders (S-04, docs/mockups/Market.dc.html): KPI strip, tabs, pipeline and
 * client drawer, the clients table with segments (S-05), the new-lead sheet
 * (S-09), cases (S-06), the price test (S-07) and the follow-up queue (S-08).
 * `newLeadOpen` opens the sheet on arrival (`/orders/new`). `data` comes from
 * the server (B-06a: the demo set or the database).
 */
export function OrdersScreen({
  data,
  kpi = demoOrdersKpi,
  newLeadOpen = false,
}: {
  data: OrdersData;
  kpi?: OrdersKpi;
  newLeadOpen?: boolean;
}) {
  const { clientProfiles, clientRecords, orderServices, quoteStepByOrder, refusalReasons } = data;
  const t = useTranslations("orders");
  const tQuote = useTranslations("quote");
  const pathname = usePathname();
  const params = useSearchParams();
  const [role] = useDemoRole();
  // The owner may have left Orders view only for this person (B-12c): no change is offered or sent.
  const canEdit = useCanEdit("orders");
  const readOnly = () => {
    toast(t("readOnly"));
  };
  const [plainView] = usePlainView();
  const [city] = useCityFilter();
  const desktop = useDesktop();
  const searchRef = useRef<HTMLInputElement>(null);

  const [board, setBoard] = useState<BoardOrder[]>(() => data.orders.map((o) => ({ ...o })));
  const linkedOrder = linkedOrderNumber(params.get("order"), data.orders);
  const [selected, setSelected] = useState<string | null>(() => linkedOrder ?? data.defaultOrderNumber);
  // A linked order opens at once; on phones that means the client sheet (useDesktop() is still
  // false during hydration, so read the width directly).
  const [sheetOpen, setSheetOpen] = useState(
    () =>
      linkedOrder !== null &&
      typeof window !== "undefined" &&
      !window.matchMedia("(min-width: 1024px)").matches,
  );
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<{ number: string; to: "lost" | "paid" } | null>(null);
  /** A move is being saved on the server (B-14). */
  const [moving, setMoving] = useState(false);
  const [pixFor, setPixFor] = useState<string | null>(null);
  /** «Оплата получена» open for this order number (B-27c). */
  const [paymentFor, setPaymentFor] = useState<string | null>(null);
  /** «Клиент согласился» and «Изменить сумму» (B1b), by order number; with the database only. */
  const [agreeFor, setAgreeFor] = useState<string | null>(null);
  const [amountFor, setAmountFor] = useState<string | null>(null);
  /** Demo: money recorded on this page, by order number. */
  const [demoPaid, setDemoPaid] = useState<Record<string, number>>({});
  const router = useRouter();
  const [clientList, setClientList] = useState<Client[]>(() => [...data.clients]);
  const [newProfiles, setNewProfiles] = useState<Record<string, ClientProfile>>({});
  const [leadOpen, setLeadOpen] = useState(newLeadOpen);
  const sheetOnArrival = useOpenOnArrival(sheetOpen);
  const leadOnArrival = useOpenOnArrival(leadOpen);
  const [followUps, setFollowUps] = useState<FollowUp[]>(() => [...data.followUps]);
  const [handledToday, setHandledToday] = useState<ReadonlySet<string>>(() => new Set());
  const [segment, setSegment] = useState<SegmentFilters>(emptySegment);
  const [lgpdDialog, setLgpdDialog] = useState<{ kind: "export" | "erase"; clientId: string } | null>(null);
  /** «Изменить телефон» open for this client (C-29). */
  const [phoneFor, setPhoneFor] = useState<string | null>(null);
  /** «Адрес клиента» open for this client, with the version it was opened on (MAP-1). */
  const [placeFor, setPlaceFor] = useState<{ clientId: string; version: string } | null>(null);
  /** Demo: addresses changed on this page, by client id. */
  const [demoPlaces, setDemoPlaces] = useState<Record<string, ClientPlace>>({});
  const [cases, setCases] = useState<ServiceCase[]>(() => [...data.cases]);
  // After a save on the server the page reloads its data (router.refresh): take the server's
  // board, clients, cases and follow-ups again, so a new lead or another device's change shows.
  const [shownData, setShownData] = useState(data);
  if (shownData !== data) {
    setShownData(data);
    setBoard(data.orders.map((o) => ({ ...o })));
    setClientList([...data.clients]);
    setCases([...data.cases]);
    setFollowUps([...data.followUps]);
  }
  const [caseId, setCaseId] = useState<string | null>(null);
  const [newCaseOpen, setNewCaseOpen] = useState(false);
  const [weekStep, setWeekStep] = useActivePriceStep();

  const lookups = useMemo(() => ({ cardLines: data.cardLines, people: data.people }), [data]);
  const clientById = useMemo(() => new Map(clientList.map((c) => [c.id, c])), [clientList]);
  const profileOf = (clientId: string): ClientProfile => {
    const record = clientRecords[clientId];
    const demoPlace = demoPlaces[clientId];
    return {
      ...(record && { consentSince: record.consentSince, birthday: record.birthday }),
      ...clientProfiles[clientId],
      ...newProfiles[clientId],
      ...(demoPlace && {
        address: placeLine(demoPlace),
        accessStatus: demoPlace.accessStatus ?? undefined,
      }),
    };
  };
  /** Where the client is, field by field; the demo keeps one line only, shown as the building. */
  const placeOfClient = (client: Client): ClientPlace =>
    demoPlaces[client.id] ??
    data.clientPlaces?.[client.id] ?? {
      address: null,
      condo: clientProfiles[client.id]?.address ?? null,
      district: client.district ?? null,
      accessStatus: clientProfiles[client.id]?.accessStatus ?? null,
      point: null,
    };

  const tabParam = params.get("tab");
  const tab: TabId = (tabIds as readonly string[]).includes(tabParam ?? "")
    ? (tabParam as TabId)
    : "pipeline";
  const setTab = (next: string) => {
    const sp = new URLSearchParams(params);
    if (next === "pipeline") sp.delete("tab");
    else sp.set("tab", next);
    const qs = sp.toString();
    // History API instead of a router navigation: /orders and /orders/new are one screen, and the
    // board state (new leads, moves, follow-ups) must survive a tab switch (Next.js keeps hooks in sync).
    window.history.replaceState(null, "", qs ? `/orders?${qs}` : "/orders");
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
    [board, query, city, clientById, clientProfiles],
  );

  const clientRows = useMemo(
    () =>
      buildClientRows(
        clientList.filter((c) => inCity(city, c.cityId) && matchesClientQuery(c, query)),
        board,
        {
          records: clientRecords,
          orderServices,
          consentOverrides: Object.fromEntries(
            Object.entries(newProfiles).map(([id, p]) => [id, p.consentSince ?? null]),
          ),
        },
      ),
    [clientList, board, newProfiles, city, query, clientRecords, orderServices],
  );
  const openClient = (clientId: string) => {
    const order = drawerOrderFor(clientId, board);
    if (order) open(order.number);
  };

  const cityCases = useMemo(() => cases.filter((c) => inCity(city, c.cityId)), [cases, city]);
  const visibleCases = useMemo(
    () =>
      cityCases.filter((c) => {
        const order = board.find((o) => o.number === c.orderNumber);
        return !order || matchesQuery(order, clientById.get(c.clientId), query);
      }),
    [cityCases, board, clientById, query],
  );
  const openCases = openCaseCount(cityCases);
  const activeCase = cases.find((c) => c.id === caseId) ?? null;
  const activeCaseClient = activeCase ? clientById.get(activeCase.clientId) : undefined;
  /** Keeps the server's new version on the case, so the next change names it (B-20). */
  const withVersion = (id: string, version: string | undefined) =>
    version === undefined
      ? undefined
      : setCases((list) => list.map((c) => (c.id === id ? { ...c, version } : c)));
  const caseWhatsApp = async () => {
    if (!canEdit) return readOnly();
    if (!activeCase || !activeCaseClient) return;
    const { id } = activeCase;
    const result = await answerCaseAction(id, activeCase.version ?? "").catch(() => ({
      status: "error" as const,
    }));
    if (result.status !== "ok" && result.status !== "demo") {
      toast.error(t(`cases.errors.${result.status === "invalid" ? "error" : result.status}`));
      return;
    }
    setCases((list) => markAnswered(list, id, kpi.now));
    withVersion(id, result.status === "ok" ? result.saved.version : undefined);
    toast(
      t("cases.toast.sent", {
        link: `wa.me/${activeCaseClient.phoneMasked.replace(/[^\d·]/g, "")}`,
      }),
    );
  };
  const caseResolve = async (resolution: string) => {
    if (!canEdit) return readOnly();
    if (!activeCase) return;
    const { id } = activeCase;
    const result = await resolveCaseAction(id, activeCase.version ?? "", resolution).catch(() => ({
      status: "error" as const,
    }));
    if (result.status === "invalid") {
      toast.error(t(`cases.errors.${result.errors.resolution ?? "short"}`));
      return;
    }
    if (result.status !== "ok" && result.status !== "demo") {
      toast.error(t(`cases.errors.${result.status}`));
      return;
    }
    setCases((list) => resolveCase(list, id, resolution, kpi.now));
    withVersion(id, result.status === "ok" ? result.saved.version : undefined);
    toast(t("cases.toast.resolved", { name: activeCaseClient?.firstName ?? "" }));
  };
  /** Orders whose work was done (or is scheduled, in the demo): «#0142 · Ana». */
  const caseOrderOptions = board
    .filter((o) => o.status === "paid" || o.status === "job_scheduled")
    .map((o) => ({
      number: o.number,
      label: `${o.number} · ${clientById.get(o.clientId)?.firstName ?? ""}`,
    }));
  const caseOpened = (opened: OpenedCase) => {
    setNewCaseOpen(false);
    const order = board.find((o) => o.number === opened.orderNumber);
    if (!order) return;
    const hours = caseSlaHours[opened.type];
    const slaDueAt =
      opened.saved?.slaDueAt ?? new Date(Date.parse(kpi.now) + hours * 3_600_000).toISOString();
    const text = { ru: opened.description, "pt-BR": opened.description };
    const added: ServiceCase = {
      id: opened.saved?.id ?? `new-case-${cases.length + 1}`,
      orderNumber: order.number,
      clientId: order.clientId,
      cityId: order.cityId,
      type: opened.type,
      openedAt: kpi.now,
      slaDueAt,
      ownerId: opened.saved?.ownerId ?? "owner",
      status: "open",
      description: text,
      photos: 0,
      timeline: [],
      ...(opened.saved && { version: opened.saved.version }),
    };
    setCases((list) => [added, ...list]);
    toast(t("cases.toast.opened", { number: order.number }));
  };
  const openCaseOrder = () => {
    if (!activeCase) return;
    setCaseId(null);
    setTab("pipeline");
    open(activeCase.orderNumber);
  };

  const priceRows = useMemo(
    () =>
      priceTestRows(
        board.filter((o) => inCity(city, o.cityId)),
        quoteStepByOrder,
        refusalReasons,
        priceTestSteps,
        priceTestRule,
      ),
    [board, city, quoteStepByOrder, refusalReasons],
  );

  const lgpdClient = lgpdDialog ? clientById.get(lgpdDialog.clientId) : undefined;
  // The file is built and journalled on the server (B-06a export service).
  const exportClient = async () => {
    const client = lgpdDialog ? clientById.get(lgpdDialog.clientId) : undefined;
    setLgpdDialog(null);
    if (!client) return;
    try {
      const res = await fetch(`/api/exports/client-data?client=${encodeURIComponent(client.id)}`);
      if (!res.ok) throw new Error(`Export failed: ${res.status}`);
      const fileName =
        /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ??
        `casa-prumo-client-${client.id.replace(/^c-/, "")}.json`;
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      // Revoke after the click is handled; revoking at once can cancel the download.
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast(t("lgpd.exported", { name: client.firstName }));
    } catch {
      toast.error(t("lgpd.exportFailed", { name: client.firstName }));
    }
  };
  const eraseClient = () => {
    const name = lgpdClient?.firstName ?? "";
    setLgpdDialog(null);
    toast(t("lgpd.erasePhaseA", { name }));
  };

  const phoneClient = phoneFor ? clientById.get(phoneFor) : undefined;
  /** Saves the client's new phone (C-29): on the server, or in the demo on this page only. */
  const savePhone = async (client: Client, phone: string): Promise<SavePhoneOutcome> => {
    const refuse = (message: string): SavePhoneOutcome => ({ ok: false, field: null, message });
    if (data.onServer) {
      const result = await changeClientPhoneAction(client.id, phone, client.version ?? "").catch(() => ({
        status: "error" as const,
      }));
      if (result.status === "invalid") return { ok: false, field: result.field };
      if (result.status === "taken") return refuse(t("clientPhone.failed.taken", { name: result.name }));
      if (result.status !== "ok") {
        // Someone else changed the client: show their version behind the sheet.
        if (result.status === "stale" || result.status === "not_found") router.refresh();
        return refuse(t(`clientPhone.failed.${result.status === "demo" ? "error" : result.status}`));
      }
      router.refresh();
    } else {
      const digits = normalisePhone(phone);
      if (!digits) return { ok: false, field: "invalid" };
      const holder = findDuplicate(digits, clientList);
      if (holder?.id === client.id) return refuse(t("clientPhone.failed.unchanged"));
      if (holder) return refuse(t("clientPhone.failed.taken", { name: holder.firstName }));
      setClientList((list) =>
        list.map((c) => (c.id === client.id ? { ...c, phoneMasked: maskPhone(digits) } : c)),
      );
    }
    setPhoneFor(null);
    toast(
      t("clientPhone.saved", { name: client.firstName }),
      data.onServer ? undefined : { description: t("clientPhone.savedDemo") },
    );
    return { ok: true };
  };

  const placeClient = placeFor ? clientById.get(placeFor.clientId) : undefined;
  /** Saves where the client is (MAP-1): on the server, or in the demo on this page only. */
  const savePlace = async (client: Client, place: ClientPlace): Promise<SavePlaceOutcome> => {
    const refuse = (message: string): SavePlaceOutcome => ({ ok: false, errors: null, message });
    if (data.onServer) {
      const result = await saveClientPlaceAction(client.id, placeFor?.version ?? "", place).catch(() => ({
        status: "error" as const,
      }));
      if (result.status === "invalid" && Object.keys(result.errors).length > 0)
        return { ok: false, errors: result.errors };
      if (result.status !== "ok") {
        // Someone else changed the client: show their version behind the sheet. This sheet keeps the
        // version it was opened on, so it cannot overwrite what the person has not seen.
        if (result.status === "stale" || result.status === "not_found") router.refresh();
        const reason = result.status === "demo" || result.status === "invalid" ? "error" : result.status;
        return refuse(t(`clientPlace.failed.${reason}`));
      }
      router.refresh();
    } else {
      setDemoPlaces((places) => ({ ...places, [client.id]: place }));
      setClientList((list) =>
        list.map((c) => (c.id === client.id ? { ...c, district: place.district ?? undefined } : c)),
      );
    }
    setPlaceFor(null);
    toast(
      t("clientPlace.saved", { name: client.firstName }),
      data.onServer ? undefined : { description: t("clientPlace.savedDemo") },
    );
    return { ok: true };
  };

  // The panel follows the filters: a client outside the selected city is not shown.
  const selectedOrder = visible.find((o) => o.number === selected) ?? null;
  const selectedClient = selectedOrder ? clientById.get(selectedOrder.clientId) : undefined;
  const pixOrder = board.find((o) => o.number === pixFor) ?? null;

  const statusLabel = (s: OrderStatus) => t(`status.${s}`);
  const done = (number: string, to: OrderStatus, extra?: Parameters<typeof applyMove>[3]) => {
    setBoard((b) => applyMove(b, number, to, extra));
    toast(t("toast.moved", { number, status: statusLabel(to) }));
  };

  /**
   * Saves a move (B-14): with the database the server checks it again and writes the journal,
   * then the page reloads its data; in the demo the move stays on this page.
   */
  const commitMove = async (
    number: string,
    to: OrderStatus,
    extra: { refusalReason?: RefusalReason; overrideReason?: string | null } = {},
  ) => {
    const order = board.find((o) => o.number === number);
    if (!order) return;
    const local = (overridden: boolean) =>
      done(number, to, {
        ...(extra.refusalReason && { refusalReason: extra.refusalReason }),
        ...(overridden && { paidOverride: true }),
        ...(to === "paid" && { paidAt: kpi.today }),
      });
    if (!data.onServer) {
      local(to === "paid" && extra.overrideReason != null);
      return;
    }
    setMoving(true);
    const result = await moveOrderAction(number, {
      from: order.status,
      to,
      ...(extra.refusalReason && { refusalReason: extra.refusalReason }),
      ...(extra.overrideReason != null && { overrideReason: extra.overrideReason }),
    });
    setMoving(false);
    if (result.status === "ok" || result.status === "demo") {
      local(result.status === "ok" ? result.overridden : false);
      if (result.status === "ok") router.refresh();
      return;
    }
    toast.error(t(`moveErrors.${result.status === "invalid" ? "error" : result.status}`, { number }));
  };

  const requestMove = (number: string, to: OrderStatus) => {
    if (!canEdit) return readOnly();
    const order = board.find((o) => o.number === number);
    if (!order || moving) return;
    const step = moveStep(order.status, to);
    if (step === "none") return;
    // With the database an order reaches «Монтаж в графике» by the client's agreement: its
    // amount, installers and visit (B1b), not by a bare move.
    if (to === "job_scheduled" && data.agreements?.[number]?.agreeable) {
      setAgreeFor(number);
      return;
    }
    if (step === "move") void commitMove(number, to);
    else if (step === "paidOverride" && role === "owner" && order.amountCents === null)
      toast.error(t("moveErrors.no_amount", { number }));
    else setPending({ number, to: step === "refusalReason" ? "lost" : "paid" });
  };

  const open = (number: string) => {
    setSelected(number);
    if (!desktop) setSheetOpen(true);
  };

  // Deep link from a job (Jobs → «Открыть заказ», /orders?order=0145) was read into the first
  // state above; drop it from the address so a reload or a tab switch does not reopen the order.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    if (!sp.has("order")) return;
    sp.delete("order");
    const qs = sp.toString();
    window.history.replaceState(null, "", qs ? `/orders?${qs}` : "/orders");
  }, []);

  const newLead = () => setLeadOpen(true);
  const onLeadOpenChange = (next: boolean) => {
    setLeadOpen(next);
    // Closing the sheet opened by /orders/new returns to the plain Orders address.
    if (!next && pathname.endsWith("/new")) window.history.replaceState(null, "", "/orders");
  };

  const saveLead = async (form: NewLeadForm): Promise<SaveLeadOutcome> => {
    if (data.onServer) {
      // B-13b: the server finds the client by phone and saves the lead and its order.
      const result = await newLeadAction(leadDraftOf(form));
      if (result.status === "invalid") {
        const fields = formErrorsOf(result.errors);
        return {
          ok: false,
          errors: fields,
          message: fields.length === Object.keys(result.errors).length ? null : t("leadForm.failed.invalid"),
        };
      }
      if (result.status !== "ok" && result.status !== "demo")
        return { ok: false, errors: [], message: t(`leadForm.failed.${result.status}`) };
      if (result.status === "ok") {
        const known = findDuplicate(normalisePhone(form.phone), clientList);
        setSelected(result.orderNumber);
        if (tab !== "pipeline") setTab("pipeline");
        router.refresh();
        toast(
          t(result.isNewClient ? "leadForm.saved" : "leadForm.savedExisting", {
            number: result.orderNumber,
            name: known?.firstName ?? form.name.trim(),
          }),
          city !== "all" && city !== form.cityId ? { description: t("leadForm.otherCity") } : undefined,
        );
        return { ok: true };
      }
    }
    const { client, isNewClient, order } = buildLead(form, clientList, board);
    if (isNewClient) {
      setClientList((list) => [...list, client]);
      setNewProfiles((p) => ({
        ...p,
        [client.id]: {
          source: order.source,
          consentSince: form.consent ? kpi.today : null,
          firstOrder: true,
        },
      }));
    }
    setBoard((b) => [order, ...b]);
    setSelected(order.number);
    if (tab !== "pipeline") setTab("pipeline");
    toast(
      t(isNewClient ? "leadForm.saved" : "leadForm.savedExisting", {
        number: order.number,
        name: client.firstName,
      }),
      city !== "all" && city !== order.cityId ? { description: t("leadForm.otherCity") } : undefined,
    );
    return { ok: true };
  };

  const queue = useMemo(
    () =>
      followUpQueue(
        followUps,
        board.filter((o) => inCity(city, o.cityId)),
        kpi.today,
        handledToday,
      ),
    [followUps, board, city, kpi.today, handledToday],
  );
  const openFollowUpWhatsApp = async (item: FollowUp) => {
    if (!canEdit) return readOnly();
    if (data.onServer) {
      // B-18b: the server prepares the chat and marks the follow-up sent; the person sends it in
      // WhatsApp. The tab opens now, while the tap still counts, so the browser does not block it.
      const tab = window.open("about:blank", "_blank");
      const result = await openFollowUpAction(item.id);
      if (result.status === "ok") {
        if (tab) tab.location.href = result.waLink;
        else window.open(result.waLink, "_self");
        setFollowUps((list) => markSent(list, item.id));
        setHandledToday((s) => new Set(s).add(item.id));
        router.refresh();
        return;
      }
      tab?.close();
      if (result.status !== "demo") {
        toast.error(t(`followUps.errors.${result.status}`, { number: item.orderNumber }));
        if (result.status === "not_pending" || result.status === "not_waiting") router.refresh();
        return;
      }
    }
    const order = board.find((o) => o.number === item.orderNumber);
    const client = order ? clientById.get(order.clientId) : undefined;
    setFollowUps((list) => markSent(list, item.id));
    setHandledToday((s) => new Set(s).add(item.id));
    toast(
      t("followUps.sentToast", {
        link: `wa.me/${client?.phoneMasked.replace(/[^\d·]/g, "") ?? ""}`,
      }),
    );
  };
  const followUpReplied = async (item: FollowUp) => {
    if (!canEdit) return readOnly();
    if (data.onServer) {
      const result = await followUpRepliedAction(item.orderNumber);
      if (result.status !== "ok" && result.status !== "demo") {
        toast.error(t(`followUps.errors.${result.status}`, { number: item.orderNumber }));
        if (result.status === "none_pending") router.refresh();
        return;
      }
      if (result.status === "ok") router.refresh();
    }
    setFollowUps((list) => markReplied(list, item.orderNumber));
    setHandledToday((s) => new Set(s).add(item.id));
    toast(t("followUps.repliedToast", { number: item.orderNumber }));
  };
  const openFromFollowUp = (number: string) => {
    setTab("pipeline");
    open(number);
  };

  const { funnel7d, leadsThisWeek, targets } = kpi;
  const paid = paidSince(data.orders, kpi.sprintStart).length;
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
      sub:
        targets.conversionPercent === null
          ? t("kpi.conversionCount", { agreed: funnel7d.agreed, leads: funnel7d.leads })
          : t("kpi.conversionSub", {
              target: targets.conversionPercent,
              agreed: funnel7d.agreed,
              leads: funnel7d.leads,
            }),
    },
    {
      id: "ticket",
      label: t("kpi.ticket"),
      value: formatMoneyWhole(averageTicketSince(data.orders, kpi.sprintStart)),
      sub:
        targets.averageTicketCents === null
          ? undefined
          : t("kpi.target", { value: formatMoneyWhole(targets.averageTicketCents) }),
    },
    {
      id: "paid",
      label: t("kpi.paid"),
      value: String(paid),
      sub: targets.paidOrders === null ? undefined : t("kpi.paidSub", { target: targets.paidOrders }),
    },
  ];

  /** What an order may still take: the server's figures, or in the demo the board's amount. */
  const paymentOf = (order: BoardOrder): OrderPaymentState | undefined => {
    if (data.onServer) return data.payments[order.number];
    if (order.status !== "job_scheduled" || order.amountCents === null) return undefined;
    const confirmedCents = demoPaid[order.number] ?? 0;
    const dueCents = order.amountCents - confirmedCents;
    if (dueCents <= 0) return undefined;
    return { orderId: "", stage: "advance", finalCents: order.amountCents, confirmedCents, dueCents };
  };
  const pendingPayment = pending?.to === "paid" ? board.find((o) => o.number === pending.number) : undefined;
  /** Confirmed payments already cover the order: «Сдано и оплачено» needs no override. */
  const pendingCovered =
    data.onServer && pendingPayment !== undefined
      ? (data.payments[pendingPayment.number]?.dueCents ?? 1) <= 0
      : false;
  const paymentOrder = board.find((o) => o.number === paymentFor) ?? null;
  const paymentState = paymentOrder ? paymentOf(paymentOrder) : undefined;
  const paymentDone = (
    number: string,
    payment: { cents: number; orderStatus: "job_scheduled" | "partially_paid" | "paid"; late?: boolean },
    onServer: boolean,
  ) => {
    setPaymentFor(null);
    if (payment.orderStatus === "paid" && !payment.late)
      setBoard((b) => applyMove(b, number, "paid", { paidAt: kpi.now.slice(0, 10) }));
    if (onServer) router.refresh();
    else setDemoPaid((prev) => ({ ...prev, [number]: (prev[number] ?? 0) + payment.cents }));
    toast(
      t(payment.late || payment.orderStatus !== "paid" ? "payment.saved" : "payment.savedPaid", { number }),
      onServer ? undefined : { description: t("payment.savedDemo") },
    );
  };

  const panel =
    selectedOrder && selectedClient ? (
      <ClientPanel
        order={selectedOrder}
        client={selectedClient}
        clientOrders={board.filter((o) => o.clientId === selectedClient.id)}
        profile={profileOf(selectedClient.id)}
        showMargin={canSeeMargin(role)}
        onMove={canEdit ? (to) => requestMove(selectedOrder.number, to) : undefined}
        onPix={() => setPixFor(selectedOrder.number)}
        payment={paymentOf(selectedOrder)}
        travel={
          data.travel && (role === "owner" || role === "manager")
            ? {
                origin: data.travel.origin,
                metres: data.travel.orders[selectedOrder.number]?.metres ?? null,
                destination: data.travel.orders[selectedOrder.number]?.destination ?? null,
                readOnly: distanceReadOnly(role, data.travel.orders[selectedOrder.number]?.paid ?? false),
              }
            : undefined
        }
        photoConsent={
          data.photoConsents && (role === "owner" || role === "manager")
            ? { consent: data.photoConsents[selectedOrder.number] ?? null, readOnly: !canEdit }
            : undefined
        }
        onRecordPayment={canEdit && role === "owner" ? () => setPaymentFor(selectedOrder.number) : undefined}
        agreement={data.agreements?.[selectedOrder.number]}
        onAgree={canEdit ? () => setAgreeFor(selectedOrder.number) : undefined}
        // An agreed amount is the owner's to change (owner's decision of 22/12/2026).
        onChangeAmount={canEdit && role === "owner" ? () => setAmountFor(selectedOrder.number) : undefined}
        onChangePhone={
          canEdit && (role === "owner" || role === "manager")
            ? () => setPhoneFor(selectedClient.id)
            : undefined
        }
        onChangePlace={
          canEdit && (role === "owner" || role === "manager")
            ? () => setPlaceFor({ clientId: selectedClient.id, version: selectedClient.version ?? "" })
            : undefined
        }
        hasPoint={placeOfClient(selectedClient).point !== null}
        onClose={desktop ? () => setSelected(null) : undefined}
        lgpd={
          canManageClientData(role)
            ? {
                onExport: () => setLgpdDialog({ kind: "export", clientId: selectedClient.id }),
                onErase: () => setLgpdDialog({ kind: "erase", clientId: selectedClient.id }),
              }
            : undefined
        }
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
    <OrdersLookupsProvider value={lookups}>
      <ScreenState
        skeleton={skeleton}
        isEmpty={board.length === 0}
        empty={{ text: t("empty"), action: { label: t("newLead"), onClick: newLead } }}
      >
        <div className="flex flex-col gap-4" data-testid="orders-screen">
          <ReadOnlyNote page="orders" />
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
                    {id === "cases" && openCases > 0 ? `${t("tabs.cases")} · ${openCases}` : t(`tabs.${id}`)}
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
                {canEdit && (
                  <Button onClick={newLead} className="min-h-11 font-semibold md:min-h-9">
                    {t("newLead")}
                  </Button>
                )}
              </div>
            </div>

            <TabsContent value="pipeline" className="mt-2">
              {plainView ? (
                <OrdersTable orders={visible} clientById={clientById} />
              ) : (
                <div className="flex items-start gap-4">
                  <div className="min-w-0 flex-1">
                    <PipelineBoard
                      orders={visible}
                      clientById={clientById}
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
            <TabsContent value="clients" className="mt-2">
              <div className="flex items-start gap-4">
                <div className="min-w-0 flex-1">
                  <ClientsTab
                    rows={clientRows}
                    filters={segment}
                    onFiltersChange={setSegment}
                    table={desktop || plainView}
                    selectedClientId={selectedClient?.id ?? null}
                    onOpen={openClient}
                  />
                </div>
                {desktop && panel && (
                  <Card className="w-[340px] shrink-0 gap-0 p-4" data-testid="client-aside">
                    {panel}
                  </Card>
                )}
              </div>
            </TabsContent>
            <TabsContent value="follow-ups" className="mt-2">
              <FollowUpsTab
                queue={queue}
                orders={board}
                clientById={clientById}
                today={kpi.today}
                onOpenWhatsApp={openFollowUpWhatsApp}
                onReplied={followUpReplied}
                onOpenOrder={openFromFollowUp}
              />
            </TabsContent>
            <TabsContent value="cases" className="mt-2">
              <CasesTab
                cases={visibleCases}
                clientById={clientById}
                now={kpi.now}
                table={desktop || plainView}
                onOpen={setCaseId}
                onNew={
                  canEdit && (role === "owner" || role === "manager") ? () => setNewCaseOpen(true) : undefined
                }
              />
            </TabsContent>
            <TabsContent value="price-test" className="mt-2">
              <PriceTestTab
                rows={priceRows}
                start={priceTestStart}
                minQuotes={priceTestRule.minQuotes}
                weekStep={weekStep}
                onWeekStepChange={
                  role === "owner"
                    ? (step) => {
                        setWeekStep(step);
                        toast(t("priceTest.weekStepToast", { step: tQuote(`priceSteps.${step}`) }));
                      }
                    : undefined
                }
                table={desktop || plainView}
              />
            </TabsContent>
          </Tabs>
        </div>

        {!desktop && selectedClient && (
          <Drawer
            open={sheetOpen}
            onOpenChange={setSheetOpen}
            title={t("drawer.label")}
            openOnArrival={sheetOnArrival}
          >
            {panel}
          </Drawer>
        )}
        <RefusalDialog
          orderNumber={pending?.to === "lost" ? pending.number : null}
          onCancel={() => setPending(null)}
          onConfirm={(reason: RefusalReason) => {
            if (pending) void commitMove(pending.number, "lost", { refusalReason: reason });
            setPending(null);
          }}
        />
        <PaidOverrideDialog
          orderNumber={pending?.to === "paid" ? pending.number : null}
          canOverride={role === "owner"}
          covered={pendingCovered}
          busy={moving}
          onCancel={() => setPending(null)}
          onConfirm={(reason) => {
            if (pending) void commitMove(pending.number, "paid", { overrideReason: reason });
            setPending(null);
          }}
        />
        <ExportDataDialog
          name={lgpdDialog?.kind === "export" ? (lgpdClient?.firstName ?? "") : null}
          onCancel={() => setLgpdDialog(null)}
          onConfirm={exportClient}
        />
        <EraseDataDialog
          name={lgpdDialog?.kind === "erase" ? (lgpdClient?.firstName ?? "") : null}
          onCancel={() => setLgpdDialog(null)}
          onConfirm={eraseClient}
        />
        {activeCase && activeCaseClient && (
          <Drawer
            open
            onOpenChange={(next) => !next && setCaseId(null)}
            title={t("cases.sheet.title", { name: activeCaseClient.firstName })}
          >
            <CaseSheet
              key={activeCase.id}
              serviceCase={activeCase}
              client={activeCaseClient}
              now={kpi.now}
              onWhatsApp={caseWhatsApp}
              onResolve={caseResolve}
              onOpenOrder={openCaseOrder}
            />
          </Drawer>
        )}
        <PixSheet order={pixOrder} onClose={() => setPixFor(null)} />
        {phoneClient && (
          <ClientPhoneSheet
            key={phoneClient.id}
            name={phoneClient.firstName}
            phoneMasked={phoneClient.phoneMasked}
            onSave={(phone) => savePhone(phoneClient, phone)}
            onClose={() => setPhoneFor(null)}
          />
        )}
        {placeClient && (
          <ClientPlaceSheet
            key={placeClient.id}
            name={placeClient.firstName}
            place={placeOfClient(placeClient)}
            city={cityNamePt[placeClient.cityId]}
            onSave={(place) => savePlace(placeClient, place)}
            onClose={() => setPlaceFor(null)}
          />
        )}
        {newCaseOpen && (
          <NewCaseSheet
            options={caseOrderOptions}
            onClose={() => setNewCaseOpen(false)}
            onOpened={caseOpened}
          />
        )}
        {paymentOrder && paymentState && (
          <PaymentSheet
            key={paymentOrder.number}
            orderNumber={paymentOrder.number}
            state={paymentState}
            today={kpi.now.slice(0, 10)}
            onServer={data.onServer}
            onClose={() => setPaymentFor(null)}
            onDone={(payment, onServer) => paymentDone(paymentOrder.number, payment, onServer)}
          />
        )}
        {agreeFor && data.agreements?.[agreeFor] && (
          <AgreementSheet
            key={agreeFor}
            orderNumber={agreeFor}
            agreement={data.agreements[agreeFor]}
            people={data.visitPeople ?? []}
            today={kpi.now.slice(0, 10)}
            ownerAmount={role === "owner"}
            onClose={() => setAgreeFor(null)}
            onDone={() => {
              toast(t("agreement.saved", { number: agreeFor }));
              setAgreeFor(null);
              router.refresh();
            }}
          />
        )}
        {amountFor && data.agreements?.[amountFor]?.agreedCents != null && (
          <AmountSheet
            key={amountFor}
            orderNumber={amountFor}
            agreedCents={data.agreements[amountFor].agreedCents!}
            onClose={() => setAmountFor(null)}
            onDone={() => {
              toast(t("agreement.amountSaved", { number: amountFor }));
              setAmountFor(null);
              router.refresh();
            }}
          />
        )}
        <NewLeadSheet
          open={leadOpen}
          onOpenChange={onLeadOpenChange}
          openOnArrival={leadOnArrival}
          clients={clientList}
          campaigns={data.campaigns}
          defaultCityId={city === "all" ? "blumenau" : city}
          onSave={saveLead}
        />
      </ScreenState>
    </OrdersLookupsProvider>
  );
}
