import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { smallN } from "./logic";

/** Percentage with its counts ("36% · 5 из 14"), greyed below min_n. */
export function SmallNValue({
  numerator,
  denominator,
  minN,
}: {
  numerator: number;
  denominator: number;
  minN: number;
}) {
  const t = useTranslations("blocks");
  const { percent, belowMinN } = smallN(numerator, denominator, minN);
  return (
    <span
      className={cn("tabular-nums", belowMinN && "text-muted-foreground/70")}
      title={belowMinN ? t("smallNHint", { minN }) : undefined}
      data-below-min-n={belowMinN || undefined}
    >
      {percent === null ? "—" : `${percent}%`}{" "}
      <span className="text-xs text-muted-foreground">· {t("counts", { numerator, denominator })}</span>
    </span>
  );
}
