"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft, Download, ImageIcon } from "lucide-react";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useCityFilter } from "@/components/shell/city-filter";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { formatDate } from "@/lib/dates";
import { canDownloadPortfolio } from "@/lib/permissions";
import { worksForKr, type PortfolioData, type PortfolioPhoto, type PortfolioWork } from "./data";

/** Saves one photo through the browser; the server checks the consent again and writes the journal. */
async function download(photo: PortfolioPhoto): Promise<"ok" | "gone" | "failed"> {
  const response = await fetch(`/api/exports/portfolio-photo?file=${encodeURIComponent(photo.fileId)}`);
  if (!response.ok) return response.status === 404 ? "gone" : "failed";
  const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1];
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name ?? "casa-prumo-obra.jpg";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "ok";
}

function Work({
  work,
  onServer,
  canDownload,
}: {
  work: PortfolioWork;
  onServer: boolean;
  canDownload: boolean;
}) {
  const t = useTranslations("portfolio");
  const tCities = useTranslations("cities");
  const locale = useLocale();
  const [busy, setBusy] = useState<string | null>(null);

  const save = async (photo: PortfolioPhoto) => {
    if (!onServer) {
      toast(t("downloadDemo"));
      return;
    }
    setBusy(photo.fileId);
    const result = await download(photo).catch(() => "failed" as const);
    setBusy(null);
    if (result === "ok") toast(t("downloaded"));
    else toast.error(t(result));
  };

  return (
    <Card className="gap-3 p-4" data-testid="portfolio-work" data-order={work.orderNumber}>
      <div className="flex flex-col gap-0.5">
        <h2 className="text-base font-bold">{work.title[locale]}</h2>
        <span className="text-[13px] text-ink-soft">
          {tCities(work.cityId)} · {t("finished", { date: formatDate(work.finishedOn) })} · {work.orderNumber}
        </span>
        <span className="text-xs text-muted-foreground">{t(work.hasBefore ? "hasBefore" : "noBefore")}</span>
      </div>
      <ul className="grid grid-cols-2 gap-2">
        {work.photos.map((photo, i) => (
          <li key={photo.fileId} className="flex flex-col gap-1.5" data-testid="portfolio-photo">
            {onServer ? (
              // eslint-disable-next-line @next/next/no-img-element -- a private photo from our own route, not a static asset
              <img
                src={`/api/jobs/${photo.jobId}/photos/${photo.fileId}?size=thumb`}
                alt={t("photoAlt", { title: work.title[locale], index: i + 1 })}
                loading="lazy"
                className="aspect-[4/3] w-full rounded-lg bg-surface object-cover"
              />
            ) : (
              <div
                role="img"
                aria-label={t("photoAlt", { title: work.title[locale], index: i + 1 })}
                className="flex aspect-[4/3] w-full items-center justify-center rounded-lg bg-surface text-muted-foreground"
              >
                <ImageIcon className="size-7" aria-hidden="true" />
              </div>
            )}
            {canDownload && (
              <Button
                variant="outline"
                className="min-h-11"
                disabled={busy !== null}
                onClick={() => save(photo)}
                aria-label={t("downloadPhoto", { order: work.orderNumber, index: i + 1 })}
              >
                <Download className="size-4" aria-hidden="true" />
                {t("download")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * Marketing → «Портфолио» (S-16, C-03): finished works whose client agreed to
 * show the photos «без имени и адреса», after-photos only. The owner downloads
 * a photo to post it; each download is in the journal.
 */
export function PortfolioScreen({ data }: { data: PortfolioData }) {
  const t = useTranslations("portfolio");
  const [city] = useCityFilter();
  const [role] = useDemoRole();
  const works = data.works.filter((w) => city === "all" || w.cityId === city);

  return (
    <div className="flex flex-col gap-3">
      <Link
        href="/marketing"
        className="inline-flex min-h-11 items-center gap-1.5 self-start text-sm font-semibold text-primary underline-offset-2 hover:underline md:min-h-0"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t("back")}
      </Link>
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-bold">{t("title")}</h1>
        <p className="max-w-prose text-[13px] text-ink-soft">{t("rule")}</p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:max-w-xl">
        <Card className="gap-1 p-4">
          <CardLabel>{t("forKr")}</CardLabel>
          {/* Every city: the key result is the company's. */}
          <b className="text-2xl font-bold tabular-nums" data-testid="portfolio-kr">
            {worksForKr(data.works)}
          </b>
          <span className="text-xs text-muted-foreground">{t("forKrHint")}</span>
        </Card>
        <Card className="gap-1 p-4">
          <CardLabel>{t("withoutConsent")}</CardLabel>
          <b className="text-2xl font-bold tabular-nums" data-testid="portfolio-without-consent">
            {data.withoutConsent}
          </b>
          <span className="text-xs text-muted-foreground">{t("withoutConsentHint")}</span>
        </Card>
      </div>
      <ScreenState
        skeleton={
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <SkeletonBlock className="h-72" />
            <SkeletonBlock className="h-72" />
          </div>
        }
        empty={{ text: t("empty") }}
        isEmpty={works.length === 0}
        errorText={t("error")}
      >
        <div className="flex flex-col gap-3">
          <p className="rounded-lg bg-warning-soft px-3 py-2 text-[13px]" role="note">
            {t("checkPhoto")}
          </p>
          <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
            {works.map((work) => (
              <Work
                key={work.orderNumber}
                work={work}
                onServer={data.onServer}
                canDownload={canDownloadPortfolio(role)}
              />
            ))}
          </div>
        </div>
      </ScreenState>
    </div>
  );
}
