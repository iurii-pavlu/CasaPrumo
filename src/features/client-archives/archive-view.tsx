"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { formatClock, formatDate, localDateOf } from "@/lib/dates";
import type { OpenedArchive } from "./archive";

const when = (instant: string) => `${formatDate(localDateOf(instant))} ${formatClock(instant)}`;

/** An opened archive: who the client was, the messages and the photos. */
export function ArchiveView({ archive, onClose }: { archive: OpenedArchive; onClose: () => void }) {
  const t = useTranslations("clientArchives");
  return (
    <div
      className="flex flex-col gap-3 rounded-md border border-border bg-warning-soft p-3"
      data-testid="archive-view"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold">{[archive.name, archive.phone].filter(Boolean).join(" · ")}</h3>
        <Button variant="outline" className="min-h-11" onClick={onClose}>
          {t("view.close")}
        </Button>
      </div>
      <p>{t("view.note")}</p>
      <div>
        <p className="font-semibold">{t("view.messages", { n: archive.messages.length })}</p>
        <ul className="flex flex-col gap-2">
          {archive.messages.map((m, i) => (
            <li key={i} className="rounded-md bg-card p-2">
              <span className="text-ink-soft">
                {[m.orderLabel, when(m.at), m.sent ? t("view.sent") : t("view.notSent")]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              <p className="break-words whitespace-pre-wrap">{m.text}</p>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <p className="font-semibold">{t("view.photos", { n: archive.photos.length })}</p>
        <ul className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {archive.photos.map((p, i) => {
            const src = `/api/client-archives/${archive.openingId}/${i}`;
            const caption = [p.orderLabel, t(`view.kinds.${p.kind}`), p.at && when(p.at)]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={i} className="flex flex-col gap-1">
                <a href={src} target="_blank" rel="noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element -- private, read through the app only */}
                  <img
                    src={src}
                    alt={caption}
                    loading="lazy"
                    className="aspect-square w-full rounded-md object-cover"
                  />
                </a>
                <span className="text-xs text-ink-soft">{caption}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
