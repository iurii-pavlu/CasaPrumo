import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardLabel } from "@/components/ui/card";
import { MIN_N, pct } from "@/features/metrics/logic";
import { aiEngines, roundTotals, type AiAutoCheck, type AiEngine, type AiWeek } from "@/lib/ai-visibility";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";

const dayMonth = (isoDate: string) => formatDate(isoDate).slice(0, 5);

/** `AiEngineErrorCode` as the person reads it; a code this list does not know is «no answer». */
const errorTexts = {
  ACCESS_DENIED: "accessDenied",
  BILLING: "billing",
  RATE_LIMITED: "rateLimited",
  MODEL_UNKNOWN: "modelUnknown",
  KEY_UNREADABLE: "keyUnreadable",
  INCOMPLETE: "incomplete",
  DECLINED: "incomplete",
} as const;
const errorText = (code: string) =>
  code in errorTexts ? errorTexts[code as keyof typeof errorTexts] : ("unavailable" as const);

/**
 * The weekly check on the card «Видимость в ИИ» (C-25): its own figures, marked «авто» and never
 * added to the phone checks; a week that is not complete says why, and an assistant that is off
 * says so. The database tells only the owner which assistants are on.
 */
export function AutoWeek({
  auto,
  isOwner,
  onAnswers,
}: {
  auto: AiAutoCheck;
  isOwner: boolean;
  onAnswers: () => void;
}) {
  const t = useTranslations("aiVisibility.auto");
  const tCard = useTranslations("aiVisibility");
  const { week, previous, on } = auto;

  return (
    <section
      className="flex flex-col gap-3 border-t border-border pt-4 md:col-span-3"
      aria-labelledby="ai-auto-title"
      data-testid="ai-auto"
    >
      <div className="flex flex-wrap items-center gap-2">
        <CardLabel id="ai-auto-title">
          {week ? t("title", { date: dayMonth(week.weekStart) }) : t("titleEmpty")}
        </CardLabel>
        <Badge variant="info">{t("badge")}</Badge>
        {week?.status === "incomplete" && <Badge variant="warning">{t("incomplete")}</Badge>}
        {week?.status === "running" && <Badge variant="neutral">{t("running")}</Badge>}
      </div>

      {week ? (
        <div className="grid gap-5 md:grid-cols-3">
          <Rate week={week} previous={previous} />
          <div className="flex flex-col gap-1.5">
            {aiEngines.map((engine) => (
              <EngineLine key={engine} engine={engine} week={week} on={isOwner ? on : []} />
            ))}
          </div>
          <div className="flex flex-col items-start gap-2 text-sm">
            {week.stopReason && (
              <p className="text-warning">
                {t(`stop.${week.stopReason}`, {
                  n: week.engines.reduce((sum, e) => sum + e.answers, 0),
                  d: week.engines.reduce((sum, e) => sum + e.planned, 0),
                })}
              </p>
            )}
            {week.competitors.length > 0 && (
              <p className="break-words text-ink-soft">
                {t("often", {
                  names: week.competitors
                    .slice(0, 3)
                    .map((c) => `${c.name} (${c.mentions})`)
                    .join(", "),
                })}
              </p>
            )}
            <p className="text-xs text-muted-foreground">{t("caveat")}</p>
            {week.answers.length > 0 && (
              <Button variant="outline" size="sm" className="min-h-11 md:min-h-8" onClick={onAnswers}>
                {t("answers")}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <p className="text-sm">
          {!isOwner
            ? t("emptyManager")
            : on.length > 0
              ? t("emptyOn", { names: on.map((e) => tCard(`check.engines.${e}`)).join(", ") })
              : t("emptyOff")}
        </p>
      )}
      {isOwner && (
        <Link href="/settings/marketing" className="self-start py-1 text-sm font-semibold text-primary">
          {t("setUp")}
        </Link>
      )}
    </section>
  );
}

function Rate({ week, previous }: { week: AiWeek; previous: AiAutoCheck["previous"] }) {
  const t = useTranslations("aiVisibility");
  const total = roundTotals(week);
  return (
    <div className="flex flex-col gap-1">
      {total.answers > 0 ? (
        <div className="flex items-baseline gap-2">
          <span
            className={cn("text-2xl font-bold", total.answers < MIN_N && "text-muted-foreground")}
            data-testid="ai-auto-rate"
          >
            {pct(total.mentions, total.answers)}%
          </span>
          <span className="text-sm text-muted-foreground">
            {t("answers", { n: total.mentions, d: total.answers })}
          </span>
        </div>
      ) : (
        <p className="text-sm">{t("auto.noAnswers")}</p>
      )}
      {total.answers > 0 && total.answers < MIN_N && (
        <p className="text-xs text-muted-foreground">{t("fewData", { min: MIN_N })}</p>
      )}
      {previous && (
        <p className="text-sm">
          {t("previous", {
            date: dayMonth(previous.weekStart),
            n: previous.mentions,
            d: previous.answers,
          })}
        </p>
      )}
    </div>
  );
}

function EngineLine({ engine, week, on }: { engine: AiEngine; week: AiWeek; on: AiAutoCheck["on"] }) {
  const t = useTranslations("aiVisibility");
  const asked = week.engines.find((e) => e.engine === engine);
  const state = () => {
    if (engine === "gemini") return t("auto.phoneOnly");
    return on.includes(engine) ? t("auto.nextTime") : t("auto.off");
  };
  return (
    <div className="flex flex-col text-sm" data-testid={`ai-auto-${engine}`}>
      <span className="flex justify-between gap-2">
        <span>{t(`check.engines.${engine}`)}</span>
        {asked ? (
          <b className="tabular-nums">
            {asked.answers > 0 ? t("counts", { n: asked.mentions, d: asked.answers }) : "—"}
          </b>
        ) : (
          <span className="text-right text-muted-foreground">{state()}</span>
        )}
      </span>
      {asked?.error && (
        <span className="text-xs text-warning">
          {t(`auto.errors.${errorText(asked.error)}`)}{" "}
          {t("auto.missing", { n: asked.planned - asked.answers, d: asked.planned })}
        </span>
      )}
    </div>
  );
}
