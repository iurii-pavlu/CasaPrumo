"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Clock, X } from "lucide-react";
import { toast } from "sonner";
import { StatusChip } from "@/components/blocks/status-chip";
import { DiscussButton } from "@/components/shell/discuss-button";
import { Button } from "@/components/ui/button";
import { CardLabel } from "@/components/ui/card";
import type { ClientProfile } from "@/demo/orders-board";
import { orderStatuses, type Client, type OrderStatus } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatDate } from "@/lib/dates";
import { formatMoney, formatMoneyWhole } from "@/lib/format";
import type { OrderAgreement, OrderPaymentState } from "./data";
import { quoteHref, type BoardOrder } from "./logic";
import type { PhotoConsent } from "@/features/photo-consent/consent";
import { PhotoConsentField } from "./photo-consent-field";
import { TravelDistanceField } from "./travel-distance-field";

interface Props {
  order: BoardOrder;
  client: Client;
  /** All orders of this client, newest first. */
  clientOrders: BoardOrder[];
  /** Drawer details from the Orders data (B-06a). */
  profile?: ClientProfile;
  showMargin: boolean;
  /** Moves the order; absent when the person may only view Orders (B-12c matrix). */
  onMove?: (to: OrderStatus) => void;
  onPix: () => void;
  /** What the order took so far and may still take (B-27c); absent when it takes no payment. */
  payment?: OrderPaymentState;
  /** Owner: «Оплата получена» (cash, card, transfer). */
  onRecordPayment?: () => void;
  /** Close button; the mobile sheet has its own. */
  onClose?: () => void;
  /** «Изменить» next to the phone (C-29): the owner and a manager who may edit Orders. */
  onChangePhone?: () => void;
  /** «Изменить» next to the address (MAP-1): the owner and a manager who may edit Orders. */
  onChangePlace?: () => void;
  /** The point on the map is known (MAP-1); undefined where the screen does not know. */
  hasPoint?: boolean;
  /** LGPD actions (owner only): data export and erasure on request. */
  lgpd?: { onExport: () => void; onErase: () => void };
  /** The order's distance for the fuel (B-49b, owner and manager, database only). */
  travel?: { origin: string; metres: number | null; destination: string | null; readOnly: boolean };
  /** The client's answer about job photos in marketing (C-03, owner and manager); null: not asked. */
  photoConsent?: { consent: PhotoConsent | null; readOnly: boolean };
  /** What the client agreed to (B1b); with the database, for the owner and a manager. */
  agreement?: OrderAgreement;
  /** «Клиент согласился». */
  onAgree?: () => void;
  /** «Изменить сумму» until Finish. */
  onChangeAmount?: () => void;
}

const accessTone = { cleared: "green", pending: "amber", house: "neutral" } as const;

/** Client drawer content (S-04): contacts, site details, orders, margin, reminder, note. */
export function ClientPanel({
  order,
  client,
  clientOrders,
  profile: profileProp,
  showMargin,
  onMove,
  onPix,
  payment,
  onRecordPayment,
  onClose,
  lgpd,
  travel,
  photoConsent,
  agreement,
  onAgree,
  onChangeAmount,
  onChangePhone,
  onChangePlace,
  hasPoint,
}: Props) {
  const t = useTranslations("orders");
  const tCities = useTranslations("cities");
  const tCommon = useTranslations("common");
  const locale = useLocale() as Locale;
  const profile = profileProp ?? {};
  const place = [tCities(client.cityId), client.district].filter(Boolean).join(" · ");

  const rows: { label: string; value: React.ReactNode }[] = [];
  if (profile.address || onChangePlace)
    rows.push({
      label: t("drawer.address"),
      value: (
        <span className="flex flex-wrap items-center justify-end gap-x-2">
          <span data-testid="client-address">{profile.address || t("clientPlace.none")}</span>
          {hasPoint && <span className="text-xs text-muted-foreground">{t("clientPlace.onMap")}</span>}
          {onChangePlace && (
            <Button
              variant="link"
              onClick={onChangePlace}
              className="-my-2 min-h-11 px-0 text-[13px]"
              aria-label={t("clientPlace.changeLabel")}
              data-testid="change-place"
            >
              {t(profile.address ? "clientPlace.change" : "clientPlace.add")}
            </Button>
          )}
        </span>
      ),
    });
  if (profile.accessStatus)
    rows.push({
      label: t("drawer.access"),
      value: (
        <StatusChip tone={accessTone[profile.accessStatus]}>{t(`access.${profile.accessStatus}`)}</StatusChip>
      ),
    });
  if (profile.walls) rows.push({ label: t("drawer.walls"), value: profile.walls[locale] });
  if (profile.ceilingCm)
    rows.push({
      label: t("drawer.ceiling"),
      value: t("drawer.metres", {
        value: (profile.ceilingCm / 100).toLocaleString(locale, { minimumFractionDigits: 2 }),
      }),
    });
  rows.push({
    label: t("drawer.phone"),
    value: (
      <span className="flex flex-wrap items-center justify-end gap-x-2">
        <span className="tabular-nums" data-testid="client-phone">
          {client.phoneMasked}
        </span>
        {onChangePhone && (
          <Button
            variant="link"
            onClick={onChangePhone}
            className="-my-2 min-h-11 px-0 text-[13px]"
            aria-label={t("clientPhone.changeLabel")}
            data-testid="change-phone"
          >
            {t("clientPhone.change")}
          </Button>
        )}
      </span>
    ),
  });
  rows.push({ label: t("drawer.source"), value: (profile.source ?? order.source)[locale] });
  if (profile.consentSince !== undefined)
    rows.push({
      label: t("drawer.consent"),
      value: profile.consentSince
        ? t("drawer.consentYes", { date: formatDate(profile.consentSince) })
        : t("drawer.consentNo"),
    });
  if (profile.birthday)
    rows.push({
      label: t("drawer.birthday"),
      value: `${profile.birthday.slice(3)}/${profile.birthday.slice(0, 2)}`,
    });

  const whatsApp = () =>
    toast(t("drawer.whatsAppToast", { link: `wa.me/${client.phoneMasked.replace(/[^\d·]/g, "")}` }));

  return (
    <div className="flex flex-col gap-3 text-[13px]" data-testid="client-panel">
      <div className="flex items-start gap-2">
        <div className="flex flex-1 flex-col gap-0.5">
          {/* The phone sheet already says "Клиент" in its title. */}
          {onClose && <CardLabel>{t("drawer.label")}</CardLabel>}
          <h2 className="text-xl font-bold">{client.firstName}</h2>
          <span className="text-ink-soft">{place}</span>
        </div>
        {onClose && (
          <Button variant="outline" size="icon" onClick={onClose} aria-label={tCommon("close")}>
            <X aria-hidden="true" />
          </Button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Button
          onClick={whatsApp}
          className="min-h-11 bg-whatsapp font-semibold text-whatsapp-ink hover:bg-whatsapp/90"
        >
          {t("drawer.whatsApp")}
        </Button>
        <Button asChild variant="outline" className="min-h-11 font-semibold">
          <Link href={quoteHref(order.number)} prefetch={false}>
            {t("drawer.quote")}
          </Link>
        </Button>
        <Button
          onClick={onPix}
          disabled={order.amountCents === null}
          className="col-span-2 min-h-11 font-semibold"
        >
          {t("drawer.pix")}
        </Button>
        {agreement?.agreeable && onAgree && (
          <Button onClick={onAgree} className="col-span-2 min-h-11 font-semibold" data-testid="agree-order">
            {t("drawer.agree")}
          </Button>
        )}
        {agreement?.amountChangeable && onChangeAmount && (
          <Button
            variant="outline"
            onClick={onChangeAmount}
            className="col-span-2 min-h-11 font-semibold"
            data-testid="change-amount"
          >
            {t("drawer.changeAmount")}
          </Button>
        )}
        {onRecordPayment && payment && (
          <Button
            variant="outline"
            onClick={onRecordPayment}
            className="col-span-2 min-h-11 font-semibold"
            data-testid="record-payment"
          >
            {t("drawer.recordPayment")}
          </Button>
        )}
      </div>
      {agreement && (
        <p className="text-ink-soft" data-testid="order-agreement">
          {agreement.agreedCents === null
            ? t("drawer.notAgreed")
            : t("drawer.agreed", { amount: formatMoney(agreement.agreedCents) })}
        </p>
      )}
      {payment && payment.confirmedCents > 0 && (
        <p className="text-ink-soft" data-testid="order-paid-so-far">
          {t("drawer.paidSoFar", {
            paid: formatMoney(payment.confirmedCents),
            total: formatMoney(payment.finalCents),
          })}
        </p>
      )}

      <dl className="flex flex-col gap-2">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between gap-3">
            <dt className="text-ink-soft">{r.label}</dt>
            <dd className="text-right">{r.value}</dd>
          </div>
        ))}
      </dl>

      {travel && (
        <TravelDistanceField
          key={`${order.number}:${travel.metres ?? ""}`}
          orderNumber={order.number}
          origin={travel.origin}
          metres={travel.metres}
          destination={travel.destination}
          readOnly={travel.readOnly}
        />
      )}

      {photoConsent && (
        <PhotoConsentField
          key={`photo-consent-${order.number}`}
          orderNumber={order.number}
          consent={photoConsent.consent}
          readOnly={photoConsent.readOnly}
        />
      )}

      <div className="flex flex-col gap-1.5 border-t border-border pt-3">
        <CardLabel>{t("drawer.orders")}</CardLabel>
        {clientOrders.map((o) => (
          <div key={o.number} className="flex items-start justify-between gap-2">
            <div className="flex flex-col">
              <span>{o.title[locale]}</span>
              <span className="text-[11.5px] text-muted-foreground">
                {o.number} · {t(`status.${o.status}`)}
                {o.number === order.number &&
                  profile.statusSince &&
                  ` ${formatDate(profile.statusSince).slice(0, 5)}`}
              </span>
            </div>
            {o.amountCents !== null && (
              <b className="font-semibold tabular-nums">{formatMoneyWhole(o.amountCents)}</b>
            )}
          </div>
        ))}
        {profile.firstOrder && <span className="text-xs text-ink-soft">{t("drawer.firstOrder")}</span>}
      </div>

      {showMargin && profile.margin && (
        <div
          className="flex items-center justify-between rounded-lg bg-success-soft px-3 py-2"
          data-testid="order-margin"
        >
          <span>{t("drawer.margin")}</span>
          <b className="font-bold text-success tabular-nums">
            {formatMoneyWhole(profile.margin.cents)} · {profile.margin.percent}%
          </b>
        </div>
      )}

      {onMove && (
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("drawer.moveTo")}</span>
          <select
            value={order.status}
            onChange={(e) => onMove(e.target.value as OrderStatus)}
            className="min-h-11 rounded-md border border-input bg-card px-2"
          >
            {orderStatuses.map((s) => (
              <option key={s} value={s}>
                {t(`status.${s}`)}
              </option>
            ))}
          </select>
        </label>
      )}

      {profile.reminderAt && (
        <p className="flex items-start gap-2 text-ink-soft">
          <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {t("drawer.reminder", {
            date: formatDate(profile.reminderAt).slice(0, 5),
            time: profile.reminderAt.slice(11, 16),
          })}
        </p>
      )}

      {profile.note && (
        <p className="rounded-lg bg-surface px-3 py-2">
          <b>{t("drawer.note")}</b> {profile.note[locale]}
        </p>
      )}

      <DiscussButton topic={client.firstName} className="self-start" />

      {lgpd && (
        <div className="flex flex-col gap-1.5 border-t border-border pt-3" data-testid="client-lgpd">
          <CardLabel>{t("lgpd.label")}</CardLabel>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" onClick={lgpd.onExport} className="min-h-11 text-[12.5px]">
              {t("lgpd.export")}
            </Button>
            <Button
              variant="outline"
              onClick={lgpd.onErase}
              className="min-h-11 text-[12.5px] text-destructive hover:text-destructive"
            >
              {t("lgpd.erase")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
