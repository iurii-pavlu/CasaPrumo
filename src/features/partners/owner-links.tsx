"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { partnerStatuses, type Partner, type PartnerStatus } from "@/demo/partners";
import type { Client } from "@/demo/types";

const field = "min-h-11 rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";

/**
 * The owner's partner status control (B-42c): a select and «Сохранить».
 * Only an active partner's clients earn a commission (B-42a), so the screen
 * says what each status means for new payments.
 */
export function StatusControl({
  status,
  busy,
  onSave,
}: {
  status: PartnerStatus;
  busy: boolean;
  onSave: (status: PartnerStatus) => Promise<boolean>;
}) {
  const t = useTranslations("partners.card.statusEdit");
  const tStatus = useTranslations("partners.statuses");
  const [next, setNext] = useState<PartnerStatus>(status);
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid="partner-status-edit">
      <label className="flex flex-col gap-1 text-[13px]">
        <span className="text-ink-soft">{t("label")}</span>
        <select value={next} onChange={(e) => setNext(e.target.value as PartnerStatus)} className={field}>
          {partnerStatuses.map((s) => (
            <option key={s} value={s}>
              {tStatus(s)}
            </option>
          ))}
        </select>
      </label>
      <Button
        variant="outline"
        className="min-h-11 font-semibold md:min-h-9"
        disabled={busy || next === status}
        onClick={() => void onSave(next)}
      >
        {t("save")}
      </Button>
      <p className="basis-full text-xs text-muted-foreground">{t(`hint.${next}`)}</p>
    </div>
  );
}

interface ClientsProps {
  partner: Partner;
  partners: readonly Partner[];
  clients: readonly Client[];
  clientPartner: Readonly<Record<string, string>>;
  busy: boolean;
  onLink: (clientId: string, partnerId: string | null) => Promise<boolean>;
}

/**
 * «Клиенты партнёра» (B-42c, owner only): the clients this partner brought,
 * each with «Отвязать», and «Привязать» for any other client (a client of
 * another partner moves here). Which partner a client came from decides
 * who earns the commission on its next paid orders; commissions already
 * accrued stay with their partner.
 */
export function PartnerClientsCard({
  partner,
  partners,
  clients,
  clientPartner,
  busy,
  onLink,
}: ClientsProps) {
  const t = useTranslations("partners.card.clientsEdit");
  const tCities = useTranslations("cities");
  const linked = clients.filter((c) => clientPartner[c.id] === partner.id);
  const others = clients
    .filter((c) => clientPartner[c.id] !== partner.id)
    .sort((a, b) => a.firstName.localeCompare(b.firstName));
  const [pick, setPick] = useState("");
  const [unlinking, setUnlinking] = useState<Client | null>(null);
  const nameOf = (partnerId: string | undefined) => partners.find((p) => p.id === partnerId)?.name;
  const picked = others.find((c) => c.id === pick);
  const movingFrom = picked ? nameOf(clientPartner[picked.id]) : undefined;

  return (
    <Card className="gap-3 p-4" data-testid="partner-clients">
      <CardLabel>{t("title")}</CardLabel>
      {linked.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <ul className="flex flex-col gap-1 text-sm" aria-label={t("title")}>
          {linked.map((c) => (
            <li
              key={c.id}
              className="flex items-center justify-between gap-2 border-b border-border pb-1 last:border-b-0 last:pb-0"
              data-testid={`partner-client-${c.id}`}
            >
              <span>
                <b className="font-semibold">{c.firstName}</b>
                <span className="text-xs text-muted-foreground">
                  {" "}
                  · {tCities(c.cityId)} · {c.phoneMasked}
                </span>
              </span>
              <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => setUnlinking(c)}>
                {t("unlink")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-[13px]">
          <span className="text-ink-soft">{t("pick")}</span>
          <select value={pick} onChange={(e) => setPick(e.target.value)} className={`${field} w-full`}>
            <option value="">{t("choose")}</option>
            {others.map((c) => {
              const from = nameOf(clientPartner[c.id]);
              return (
                <option key={c.id} value={c.id}>
                  {`${c.firstName} · ${tCities(c.cityId)} · ${c.phoneMasked}${from ? ` (${t("ofPartner", { name: from })})` : ""}`}
                </option>
              );
            })}
          </select>
        </label>
        <Button
          variant="outline"
          className="min-h-11 font-semibold md:min-h-9"
          disabled={busy || !picked}
          onClick={async () => {
            if (picked && (await onLink(picked.id, partner.id))) setPick("");
          }}
        >
          {t("link")}
        </Button>
      </div>
      {movingFrom && <p className="text-xs text-ink-soft">{t("moves", { name: movingFrom })}</p>}
      <p className="text-xs text-muted-foreground">{t("note")}</p>

      <Dialog open={unlinking !== null} onOpenChange={(open) => !open && setUnlinking(null)}>
        <DialogContent data-testid="unlink-client">
          <DialogHeader>
            <DialogTitle>
              {t("unlinkTitle", {
                name: unlinking ? `${unlinking.firstName} (${unlinking.phoneMasked})` : "",
              })}
            </DialogTitle>
            <DialogDescription>{t("unlinkBody", { partner: partner.name })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" className="min-h-11" onClick={() => setUnlinking(null)}>
              {t("back")}
            </Button>
            <Button
              variant="destructive"
              className="min-h-11"
              disabled={busy}
              onClick={async () => {
                if (unlinking && (await onLink(unlinking.id, null))) setUnlinking(null);
              }}
            >
              {t("unlink")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
