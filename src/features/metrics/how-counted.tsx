"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CircleHelp } from "lucide-react";
import { Drawer } from "@/components/blocks/drawer";
import { useCompanySettings } from "@/features/settings/use-company-settings";
import type { Messages } from "@/i18n/messages";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { MetricDefinition } from "./definitions";
import { useMetricsData } from "./metrics-context";

type HowMessages = Messages["metrics"]["how"];
/** The metrics with an explanation: those the screen shows (a test checks they are in the registry). */
export type HowMetric = keyof HowMessages["formula"];
/** Where the number stands: its period, and what is counted differently there. */
export type HowPlace = keyof HowMessages["place"];

interface Question {
  /** The number, then the share next to it, if any. */
  metrics: readonly HowMetric[];
  place: HowPlace;
}

const HowContext = createContext<((question: Question) => void) | null>(null);

/** Holds the one «Как считается» drawer of the screen (C-11, docs/BACKEND.md §20.1). */
export function HowCountedProvider({ children }: { children: ReactNode }) {
  const t = useTranslations("metrics.how");
  const locale = useLocale();
  const definitions = useDefinitions();
  // The question stays while the drawer closes, so its text does not vanish first.
  const [question, setQuestion] = useState<Question | null>(null);
  const [open, setOpen] = useState(false);
  const shown = (question?.metrics ?? []).flatMap((key) => {
    const definition = definitions.get(key);
    return definition ? [{ key, definition }] : [];
  });

  return (
    <HowContext.Provider
      value={(next) => {
        setQuestion(next);
        setOpen(true);
      }}
    >
      {children}
      <Drawer
        open={open}
        onOpenChange={setOpen}
        title={shown[0]?.definition.name[locale] ?? ""}
        description={t("title")}
      >
        {question && (
          <div className="flex flex-col gap-4 text-sm" data-testid="how-counted">
            {shown.map(({ key, definition }, i) => (
              <section
                key={key}
                className={cn("flex flex-col gap-2", i > 0 && "border-t border-border pt-4")}
              >
                {i > 0 && <h3 className="font-semibold">{definition.name[locale]}</h3>}
                <p>{t(`formula.${key}`)}</p>
                <Facts definition={definition} />
                {/* The leading tiles say it for all of them below. */}
                {definition.formulaView === null && question.place !== "leading" && (
                  <p className="rounded-xl bg-[#FFF8EA] p-3 text-[13px]">{t("notCounted")}</p>
                )}
              </section>
            ))}
            <p className="border-t border-border pt-4 text-[13px] text-ink-soft">
              {t(`place.${question.place}`)}
            </p>
          </div>
        )}
      </Drawer>
    </HowContext.Provider>
  );
}

function useDefinitions(): Map<string, MetricDefinition> {
  const { definitions } = useMetricsData();
  return new Map(definitions.map((d) => [d.key, d]));
}

/** Which way is good, the norm in force and how many cases are enough. */
function Facts({ definition: d }: { definition: MetricDefinition }) {
  const t = useTranslations("metrics.how");
  const { omtm } = useMetricsData();
  const [company] = useCompanySettings();
  // The sprint's key result and the company's setting come before the registry's norm.
  const target =
    d.key === "lead_to_agreed_quote"
      ? omtm.targetPercent
      : d.key === "avg_ticket"
        ? company.targetTicketCents
        : d.target;
  const facts = [
    d.goodDirection && { label: t("good"), value: t(`direction.${d.goodDirection}`) },
    target !== null && {
      label: t("norm"),
      value: t("from", {
        value:
          d.unit === "cents" ? formatMoneyWhole(target) : d.unit === "ratio" ? `${target}×` : `${target}%`,
      }),
    },
    d.minN !== null && { label: t("enough"), value: t("cases", { min: d.minN }) },
  ].filter((f) => !!f);
  if (facts.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[13px]">
      {facts.map((f) => (
        <div key={f.label} className="contents">
          <dt className="text-muted-foreground">{f.label}</dt>
          <dd>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The «?» beside a number: opens how it is counted. Nothing for a metric the
 * server did not send, which is how a manager gets none for the margin.
 */
export function How({
  of,
  place,
  dense = false,
}: {
  of: HowMetric | readonly HowMetric[];
  place: HowPlace;
  dense?: boolean;
}) {
  const t = useTranslations("metrics.how");
  const locale = useLocale();
  const ask = useContext(HowContext);
  const definitions = useDefinitions();
  const metrics: readonly HowMetric[] = typeof of === "string" ? [of] : of;
  const name = definitions.get(metrics[0])?.name[locale];
  if (!ask || !name) return null;
  return (
    <button
      type="button"
      onClick={() => ask({ metrics, place })}
      aria-label={t("open", { name })}
      title={t("title")}
      className={cn(
        // A small sign with a 44 px target around it; narrower where another button is next to it.
        "relative inline-flex size-4 shrink-0 items-center justify-center rounded-full align-middle text-muted-foreground after:absolute after:content-[''] hover:text-primary",
        dense ? "after:-inset-x-1 after:-inset-y-3.5" : "after:-inset-3.5",
      )}
    >
      <CircleHelp className="size-4" aria-hidden="true" />
    </button>
  );
}
