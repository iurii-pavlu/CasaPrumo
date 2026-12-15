"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft } from "lucide-react";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Card, CardLabel } from "@/components/ui/card";
import { offeredServices } from "@/features/quote/price-list";
import { usePriceList } from "@/features/quote/price-list-context";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import type { PartnersData } from "./data";
import { commissionText, partnerRows } from "./logic";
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
  const tPartners = useTranslations("partners");
  const tTypes = useTranslations("partners.types");
  const tCities = useTranslations("cities");
  const tStatus = useTranslations("orders.status");
  const locale = useLocale() as Locale;
  const { partners } = usePartners(data.partners);
  const partner = partners.find((p) => p.id === id);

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

  const [row] = partnerRows([partner], data.orders, data.ledger, data.clientPartner);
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
              <p className="text-xs text-muted-foreground">{t("commissionNote")}</p>
            </Card>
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
                      {formatMoneyWhole(s.basePriceCents)}
                    </td>
                    <td className="py-1.5 text-right font-semibold whitespace-nowrap tabular-nums">
                      {formatMoneyWhole(s.b2bPriceCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-muted-foreground">{t("priceListNote")}</p>
          </Card>
        </div>
      </div>
    </ScreenState>
  );
}
