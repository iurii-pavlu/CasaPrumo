"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { StatusChip } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDate, localDateOf } from "@/lib/dates";
import { formatMoneyWhole } from "@/lib/format";
import { findArchives, type ArchiveListItem, type OpenedArchive } from "./archive";
import { ArchiveView } from "./archive-view";
import { OpenArchiveDialog } from "./open-archive-dialog";

const day = (instant: string) => formatDate(localDateOf(instant));

/**
 * Settings → «Архив клиентов» (C-30c, LGPD; docs/LGPD.md «Archive»): the closed archives of clients
 * erased at their request, found by the number of an order, each with the day it is deleted. Opening
 * one asks for a reason; the messages and photos are here only while the page stays open.
 */
export function ClientArchivesTab({ archives }: { archives: readonly ArchiveListItem[] }) {
  const t = useTranslations("clientArchives");
  const tCities = useTranslations("cities");
  const [typed, setTyped] = useState("");
  const [asking, setAsking] = useState<ArchiveListItem | null>(null);
  const [opened, setOpened] = useState<{ clientId: string; archive: OpenedArchive } | null>(null);
  const shown = findArchives(archives, typed);

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-4">
          <SkeletonBlock className="h-16" />
          <SkeletonBlock className="h-40" />
        </div>
      }
      empty={{ text: t("empty") }}
      isEmpty={archives.length === 0}
    >
      <div className="flex flex-col gap-4" data-testid="client-archives">
        <Card className="gap-3 p-4 text-[13px]">
          <h1 className="text-lg font-bold">{t("title")}</h1>
          <p>{t("intro")}</p>
          <label className="flex max-w-sm flex-col gap-1">
            {t("find")}
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              inputMode="numeric"
              autoComplete="off"
              maxLength={20}
              placeholder="#0142"
              className="min-h-11 rounded-md border border-input bg-card px-3 text-base"
            />
          </label>
          {shown.length === 0 && <p className="text-ink-soft">{t("nothingFound")}</p>}
        </Card>

        {shown.map((a) => (
          <Card key={a.clientId} className="gap-3 p-4 text-[13px]" data-testid="client-archive">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold">
                {t("orders", { orders: a.orders.map((o) => o.label).join(", ") || "—" })}
              </h2>
              <StatusChip tone={a.destroyedAt ? "neutral" : "amber"}>
                {a.destroyedAt
                  ? t("destroyed", { date: day(a.destroyedAt) })
                  : t("keptUntil", { date: day(a.keepUntil) })}
              </StatusChip>
            </div>
            <ul className="flex flex-col gap-1">
              {a.orders.map((o) => (
                <li key={o.label} className="tabular-nums">
                  {[
                    o.label,
                    day(o.createdAt),
                    tCities(o.citySlug),
                    o.amountCents === null ? null : formatMoneyWhole(o.amountCents),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </li>
              ))}
            </ul>
            <p className="text-ink-soft">
              {t("erased", { date: day(a.erasedAt) })}{" "}
              {!a.destroyedAt &&
                t("holds", {
                  photos: a.photos === null ? t("moving") : String(a.photos),
                  messages: a.messages === null ? "?" : String(a.messages),
                })}
            </p>
            {a.openings.length > 0 && (
              <div>
                <p className="font-semibold">{t("openings")}</p>
                <ul className="flex flex-col gap-0.5 text-ink-soft">
                  {a.openings.map((o) => (
                    <li key={o.at}>
                      {day(o.at)} · {o.by} · {t(`reasons.${o.reason}`)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {opened?.clientId === a.clientId ? (
              <ArchiveView archive={opened.archive} onClose={() => setOpened(null)} />
            ) : (
              !a.destroyedAt && (
                <Button variant="outline" className="min-h-11 self-start" onClick={() => setAsking(a)}>
                  {t("open")}
                </Button>
              )
            )}
          </Card>
        ))}
      </div>
      {asking && (
        <OpenArchiveDialog
          item={asking}
          onClose={() => setAsking(null)}
          onOpened={(archive) => {
            setOpened({ clientId: asking.clientId, archive });
            setAsking(null);
          }}
        />
      )}
    </ScreenState>
  );
}
