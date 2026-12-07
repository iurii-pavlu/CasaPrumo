import { Card, CardLabel } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { deltaTone } from "./logic";

interface Props {
  label: string;
  value: string;
  /** Sub-line next to the value, e.g. "+3 к прошлой" or "цель 25%". */
  sub?: string;
  /** Signed change that colours the sub-line. */
  delta?: number;
  goodDirection?: "up" | "down";
  className?: string;
}

/** KPI tile (docs/03_screens.md §5): small-caps label, big value, coloured sub-line. */
export function KpiTile({ label, value, sub, delta, goodDirection = "up", className }: Props) {
  const tone = delta === undefined ? "neutral" : deltaTone(delta, goodDirection);
  return (
    <Card className={cn("gap-1.5 p-4", className)} data-slot="kpi-tile">
      <CardLabel>{label}</CardLabel>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-2xl font-bold tabular-nums">{value}</span>
        {sub && (
          <span
            className={cn(
              "text-[13px]",
              tone === "good" && "text-success",
              tone === "bad" && "text-destructive",
              tone === "neutral" && "text-muted-foreground",
            )}
          >
            {sub}
          </span>
        )}
      </div>
    </Card>
  );
}
