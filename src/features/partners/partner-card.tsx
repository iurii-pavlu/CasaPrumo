"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft } from "lucide-react";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { offeredServices } from "@/features/quote/price-list";
import { usePriceList } from "@/features/quote/price-list-context";
import { usePriceLabel } from "@/features/quote/use-price-label";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { formatMoney, formatMoneyWhole } from "@/lib/format";
import { canEditPartnerTerms } from "@/lib/permissions";
import type { PartnerContract, PartnerStatus } from "@/demo/partners";
import {
  cancelCommissionAction,
  correctCommissionAction,
  payCommissionsAction,
  setClientPartnerAction,
  setPartnerStatusAction,
  setPartnerTermsAction,
  undoPayoutAction,
} from "./actions";
import { OverpaymentsCard } from "@/features/finance/overpayments-card";
import { CommissionCard, type PayRequest } from "./commission-card";
import {
  cancelLocally,
  commissionsOf,
  correctLocally,
  payLocally,
  undoLocally,
  type PartnerCommission,
} from "./commissions";
import { TermsDialog, type TermsValue } from "./terms-dialog";
import type { PartnersData } from "./data";
import { commissionText, partnerRows } from "./logic";
import { PartnerClientsCard, StatusControl } from "./owner-links";
import { PartnerStatusChip } from "./parts";
import { usePartners } from "./use-partners";

function Row({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border pb-2 text-sm last:border-b-0 last:pb-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

function BackLink() {
  const t = useTranslations("partners.card");
  return (
    <Link
      href="/partners"
      className="inline-flex min-h-11 items-center gap-1.5 self-start text-sm text-primary hover:underline md:min-h-8"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      {t("back")}
    </Link>
  );
}

/** Partner card (S-19, `/partners/:id`): contacts, contract terms, B2B price list, orders. */
export function PartnerCard({ id, data }: { id: string; data: PartnersData }) {
  const t = useTranslations("partners.card");
  const priceList = usePriceList();
  const priceLabel = usePriceLabel();
  const tPartners = useTranslations("partners");
  const tTypes = useTranslations("partners.types");
  const tCities = useTranslations("cities");
  const tStatus = useTranslations("orders.status");
  const locale = useLocale() as Locale;
  const { partners } = usePartners(data.partners, { local: !data.onServer });
  const found = partners.find((p) => p.id === id);
  const [role] = useDemoRole();
  const router = useRouter();
  const isOwner = canEditPartnerTerms(role);
  // The demo keeps changes on this page; with the database the page reloads from the server.
  const [localCommissions, setLocalCommissions] = useState<readonly PartnerCommission[]>(data.commissions);
  const [localContract, setLocalContract] = useState<PartnerContract | null | undefined>(undefined);
  const [localStatus, setLocalStatus] = useState<PartnerStatus | undefined>(undefined);
  const [localLinks, setLocalLinks] = useState<Readonly<Record<string, string>>>(data.clientPartner);
  const [editingTerms, setEditingTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const partner =
    found && !data.onServer
      ? {
          ...found,
          ...(localContract !== undefined && { contract: localContract }),
          ...(localStatus !== undefined && { status: localStatus }),
        }
      : found;
  const clientPartner = data.onServer ? data.clientPartner : localLinks;
  const today = data.today;

  const skeleton = (
    <div className="grid gap-4 lg:grid-cols-3">
      <SkeletonBlock className="h-56" />
      <SkeletonBlock className="h-56" />
      <SkeletonBlock className="h-56" />
    </div>
  );

  if (!partner) {
    return (
      <ScreenState skeleton={skeleton} empty={{ text: tPartners("empty") }} errorText={tPartners("error")}>
        <Card className="items-start gap-2 p-4" data-testid="partner-not-found">
          <h1 className="text-lg font-semibold">{t("notFound")}</h1>
          <BackLink />
        </Card>
      </ScreenState>
    );
  }

  const [row] = partnerRows([partner], data.orders, data.ledger, clientPartner);
  const commissions = commissionsOf(data.onServer ? data.commissions : localCommissions, partner.id);
  const refused = (status: string) => {
    toast.error(tPartners(`serverErrors.${status}` as "serverErrors.error"));
    if (status === "stale" || status === "not_accrued" || status === "not_found") router.refresh();
  };
  /**
   * Calls the server; a dropped connection (the request may or may not have
   * been saved) says so and reloads the page from the server, never a silent
   * failure. Null then.
   */
  const server = async <T,>(call: () => Promise<T>): Promise<T | null> => {
    try {
      return await call();
    } catch {
      toast.error(tPartners("serverErrors.network"));
      router.refresh();
      return null;
    }
  };

  const pay = async (request: PayRequest): Promise<boolean> => {
    setBusy(true);
    try {
      if (data.onServer) {
        const result = await server(() =>
          payCommissionsAction({
            partnerId: partner.id,
            commissionIds: request.ids,
            expectedTotalCents: request.totalCents,
            method: request.method,
            paidOn: request.paidOn,
          }),
        );
        if (!result) return false;
        if (result.status === "ok") {
          toast(t("commissions.toastPaid", { total: formatMoney(request.totalCents) }));
          router.refresh();
          return true;
        }
        if (result.status !== "demo") {
          refused(result.status);
          return false;
        }
      }
      setLocalCommissions((list) => payLocally(list, new Set(request.ids), request.method, request.paidOn));
      toast(t("commissions.toastPaid", { total: formatMoney(request.totalCents) }));
      return true;
    } finally {
      setBusy(false);
    }
  };
  const cancel = async (commission: PartnerCommission, reason: string): Promise<boolean> => {
    setBusy(true);
    try {
      if (data.onServer) {
        const result = await server(() => cancelCommissionAction(commission.id, reason));
        if (!result) return false;
        if (result.status === "ok") {
          toast(t("commissions.toastCancelled", { number: commission.orderNumber }));
          router.refresh();
          return true;
        }
        if (result.status !== "demo") {
          refused(result.status);
          return false;
        }
      }
      setLocalCommissions((list) => cancelLocally(list, commission.id));
      toast(t("commissions.toastCancelled", { number: commission.orderNumber }));
      return true;
    } finally {
      setBusy(false);
    }
  };
  const undo = async (payoutId: string, totalCents: number, reason: string): Promise<boolean> => {
    setBusy(true);
    try {
      if (data.onServer) {
        const result = await server(() => undoPayoutAction(payoutId, reason));
        if (!result) return false;
        if (result.status === "ok") {
          toast(t("commissions.toastUndone", { total: formatMoney(totalCents) }));
          router.refresh();
          return true;
        }
        if (result.status !== "demo") {
          refused(result.status);
          return false;
        }
      }
      setLocalCommissions((list) => undoLocally(list, payoutId));
      toast(t("commissions.toastUndone", { total: formatMoney(totalCents) }));
      return true;
    } finally {
      setBusy(false);
    }
  };
  const correct = async (
    accrual: PartnerCommission,
    amountCents: number,
    reason: string,
    expectedOrderTotalCents: number,
  ): Promise<boolean> => {
    setBusy(true);
    const done = () => toast(t("commissions.toastCorrected", { number: accrual.orderNumber }));
    try {
      if (data.onServer) {
        const result = await server(() =>
          correctCommissionAction(accrual.id, amountCents, reason, expectedOrderTotalCents),
        );
        if (!result) return false;
        if (result.status === "ok") {
          done();
          router.refresh();
          return true;
        }
        if (result.status !== "demo") {
          refused(result.status);
          return false;
        }
      }
      setLocalCommissions((list) =>
        correctLocally(list, accrual, amountCents, reason, `demo-correction-${list.length + 1}`),
      );
      done();
      return true;
    } finally {
      setBusy(false);
    }
  };
  const saveStatus = async (status: PartnerStatus): Promise<boolean> => {
    setBusy(true);
    try {
      if (data.onServer) {
        const result = await server(() => setPartnerStatusAction(partner.id, status));
        if (!result) return false;
        if (result.status === "ok" || result.status === "unchanged") {
          toast(t(result.status === "ok" ? "statusEdit.saved" : "statusEdit.unchanged"));
          router.refresh();
          return true;
        }
        if (result.status !== "demo") {
          refused(result.status);
          return false;
        }
      }
      setLocalStatus(status);
      toast(t("statusEdit.saved"));
      return true;
    } finally {
      setBusy(false);
    }
  };
  const link = async (clientId: string, partnerId: string | null): Promise<boolean> => {
    setBusy(true);
    const done = partnerId ? "clientsEdit.linked" : "clientsEdit.unlinked";
    try {
      if (data.onServer) {
        const result = await server(() =>
          setClientPartnerAction(clientId, partnerId, clientPartner[clientId] ?? null),
        );
        if (!result) return false;
        if (result.status === "stale") {
          // The client was moved on another device: show the list as it is now.
          toast.error(t("clientsEdit.stale"));
          router.refresh();
          return false;
        }
        if (result.status === "ok" || result.status === "unchanged") {
          toast(t(result.status === "ok" ? done : "clientsEdit.unchanged"));
          router.refresh();
          return true;
        }
        if (result.status !== "demo") {
          refused(result.status);
          return false;
        }
      }
      setLocalLinks((links) => {
        const next = { ...links };
        if (partnerId) next[clientId] = partnerId;
        else delete next[clientId];
        return next;
      });
      toast(t(done));
      return true;
    } finally {
      setBusy(false);
    }
  };
  const saveTerms = async (terms: TermsValue | null) => {
    setBusy(true);
    try {
      if (data.onServer) {
        const result = await server(() => setPartnerTermsAction(partner.id, terms));
        if (!result) return;
        if (result.status === "ok" || result.status === "unchanged") {
          toast(t(result.status === "ok" ? "termsEdit.saved" : "termsEdit.unchanged"));
          setEditingTerms(false);
          router.refresh();
          return;
        }
        if (result.status !== "demo") return refused(result.status);
      }
      setLocalContract(
        terms
          ? {
              since: terms.since,
              commissionBp: terms.commissionBp,
              b2bPrices: terms.b2bPrices,
              note: partner.contract?.note ?? { ru: "", "pt-BR": "" },
            }
          : null,
      );
      setEditingTerms(false);
      toast(t("termsEdit.saved"));
    } finally {
      setBusy(false);
    }
  };
  const contract = partner.contract;
  const clientName = (clientId: string) => data.clients.find((c) => c.id === clientId)?.firstName ?? "—";

  return (
    <ScreenState skeleton={skeleton} empty={{ text: tPartners("empty") }} errorText={tPartners("error")}>
      <div className="flex flex-col gap-4" data-testid="partner-card">
        <div className="flex flex-col gap-2">
          <BackLink />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h1 className="text-xl font-bold">{partner.name}</h1>
            <PartnerStatusChip status={partner.status} />
            <DiscussButton topic={partner.name} />
          </div>
          <p className="text-sm text-ink-soft">
            {tTypes(partner.type)}
            {partner.cityId && ` · ${tCities(partner.cityId)}`}
          </p>
          {isOwner && (
            <StatusControl key={partner.status} status={partner.status} busy={busy} onSave={saveStatus} />
          )}
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-3">
          <div className="flex flex-col gap-4">
            <Card className="gap-3 p-4" data-testid="partner-contacts">
              <CardLabel>{t("contacts")}</CardLabel>
              <dl className="flex flex-col gap-2">
                <Row label={t("contactName")}>{partner.contactName}</Row>
                <Row label={t("phone")}>{partner.phoneMasked}</Row>
                {partner.note[locale] && <Row label={t("note")}>{partner.note[locale]}</Row>}
              </dl>
            </Card>

            <Card className="gap-3 p-4" data-testid="partner-terms">
              <CardLabel>{t("terms")}</CardLabel>
              {contract ? (
                <dl className="flex flex-col gap-2">
                  <Row label={t("since")}>{formatDate(contract.since)}</Row>
                  <Row label={t("commission")} testId="partner-commission">
                    {commissionText(contract.commissionBp, locale)}
                  </Row>
                  <Row label={t("priceList")}>
                    {contract.b2bPrices ? t("priceListB2b") : t("priceListBase")}
                  </Row>
                  {contract.note[locale] && <Row label={t("termsNote")}>{contract.note[locale]}</Row>}
                </dl>
              ) : (
                <p className="text-sm text-muted-foreground" data-testid="partner-no-terms">
                  {t("noTerms")}
                </p>
              )}
              {isOwner && (
                <Button
                  variant="outline"
                  className="min-h-11 self-start font-semibold"
                  onClick={() => setEditingTerms(true)}
                >
                  {contract ? t("termsEdit.open") : t("termsEdit.add")}
                </Button>
              )}
            </Card>
            {isOwner && (
              <CommissionCard
                key={commissions.map((c) => `${c.id}:${c.status}`).join(",")}
                commissions={commissions}
                today={today}
                busy={busy}
                onPay={pay}
                onCancel={cancel}
                onUndo={undo}
                onCorrect={correct}
              />
            )}
            {isOwner && data.onServer && data.overpayments && (
              <OverpaymentsCard rows={data.overpayments} partnerId={partner.id} />
            )}
            {isOwner && (
              <PartnerClientsCard
                partner={partner}
                partners={partners}
                clients={data.clients}
                clientPartner={clientPartner}
                busy={busy}
                onLink={link}
              />
            )}
          </div>

          <Card className="gap-3 p-4" data-testid="partner-orders">
            <CardLabel>{t("orders")}</CardLabel>
            {row.orders.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noOrders")}</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {row.orders.map((o) => (
                  <li
                    key={o.number}
                    className="flex flex-col gap-0.5 border-b border-border pb-2 last:border-b-0 last:pb-0"
                  >
                    <span className="flex justify-between gap-3">
                      <b className="font-semibold">
                        {o.number} · {clientName(o.clientId)}
                      </b>
                      <span className="tabular-nums">
                        {o.amountCents === null ? "—" : formatMoneyWhole(o.amountCents)}
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {o.title[locale]} · {tStatus(o.status)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <dl className="flex flex-col gap-2 border-t border-border pt-2">
              <Row label={t("revenue")} testId="partner-revenue">
                {formatMoneyWhole(row.revenueCents)}
              </Row>
            </dl>
            <p className="text-xs text-muted-foreground">{tPartners("footnote")}</p>
          </Card>

          <Card className="gap-3 p-4" data-testid="partner-price-list">
            <CardLabel>{t("priceListTitle")}</CardLabel>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="pb-1 font-normal">{t("service")}</th>
                  <th className="pb-1 text-right font-normal">{t("base")}</th>
                  <th className="pb-1 text-right font-normal">{t("b2b")}</th>
                </tr>
              </thead>
              <tbody>
                {offeredServices(priceList).map((s) => (
                  <tr key={s.id} className="border-t border-border">
                    <td className="py-1.5 pr-2">{s.name[locale]}</td>
                    <td className="py-1.5 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                      {priceLabel(s, s.basePriceCents)}
                    </td>
                    <td className="py-1.5 text-right font-semibold whitespace-nowrap tabular-nums">
                      {priceLabel(s, s.b2bPriceCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-muted-foreground">{t("priceListNote")}</p>
          </Card>
        </div>
        <TermsDialog
          open={editingTerms}
          contract={contract}
          today={today}
          busy={busy}
          onClose={() => setEditingTerms(false)}
          onSave={(terms) => void saveTerms(terms)}
        />
      </div>
    </ScreenState>
  );
}
