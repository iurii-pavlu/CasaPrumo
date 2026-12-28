import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { CardLabel } from "@/components/ui/card";
import type { AiAnswer } from "@/lib/ai-visibility";
import { formatDate, localDateOf } from "@/lib/dates";
import { screenshotPath } from "./check-upload";

/** The site of a cited page; the server keeps http and https addresses only. */
function siteOf(url: string): string | null {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

/** One answer of an assistant in a drawer: a phone check's, or the weekly check's (`auto`). */
export function AnswerItem({
  answer: a,
  auto = false,
  pending,
  onRemove,
}: {
  answer: AiAnswer;
  auto?: boolean;
  pending: boolean;
  /** Absent for who may not put a record away. */
  onRemove?: () => void;
}) {
  const t = useTranslations("aiVisibility");
  const cited = (a.cited ?? []).flatMap((url) => {
    const site = siteOf(url);
    return site ? [{ url, site }] : [];
  });
  return (
    <article className="flex flex-col gap-1.5 rounded-xl bg-surface p-3" data-testid="ai-answer">
      <div className="flex items-center justify-between gap-2">
        <CardLabel>
          {t(`check.engines.${a.engine}`)} · {formatDate(localDateOf(a.checkedAt)).slice(0, 5)}
        </CardLabel>
        <span className="flex flex-wrap justify-end gap-1.5">
          {auto && <Badge variant="info">{t("auto.badge")}</Badge>}
          <Badge variant={a.mentioned ? "success" : "neutral"}>
            {!a.mentioned
              ? t("notNamed")
              : a.position === null
                ? t("named")
                : t("namedAt", { position: a.position })}
          </Badge>
        </span>
      </div>
      <b className="break-words">{a.question}</b>
      {a.excerpt && <p className="break-words text-ink-soft">{a.excerpt}</p>}
      {a.competitors.length > 0 && (
        <p className="text-xs break-words text-muted-foreground">
          {t("insteadOfUs", { names: a.competitors.join(", ") })}
        </p>
      )}
      {cited.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
          <span>{t("auto.sources")}</span>
          {cited.map(({ url, site }) => (
            <a
              key={url}
              href={url}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="py-1.5 font-semibold break-all text-primary"
            >
              {site}
            </a>
          ))}
        </p>
      )}
      {(a.hasScreenshot || onRemove) && (
        <div className="flex flex-wrap items-center gap-4">
          {a.hasScreenshot && (
            <a
              href={screenshotPath(a.id)}
              target="_blank"
              rel="noopener"
              className="py-2 font-semibold text-primary"
            >
              {t("openScreenshot")}
            </a>
          )}
          {onRemove && (
            <button
              type="button"
              className="py-2 font-semibold text-destructive"
              disabled={pending}
              onClick={onRemove}
            >
              {t("remove")}
            </button>
          )}
        </div>
      )}
    </article>
  );
}
