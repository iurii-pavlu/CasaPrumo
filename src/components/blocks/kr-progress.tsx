import { cn } from "@/lib/utils";
import { scoreBand } from "./logic";

interface Props {
  label: string;
  /** Already formatted "7 / 25" or "R$ 812 / R$ 750". */
  valueText: string;
  /** 0–1 share of the target reached; capped at 1 for the bar. */
  progress: number;
  /** Bar colour; accent by default, green when the target is met. */
  tone?: "accent" | "success" | "gold";
}

/** Key-result progress bar (docs/mockups/Main.dc.html). */
export function KrProgress({ label, valueText, progress, tone }: Props) {
  const pct = Math.max(0, Math.min(1, progress)) * 100;
  const colour = tone ?? (progress >= 1 ? "success" : "accent");
  return (
    <div className="flex flex-col gap-1.5 text-[13px]" data-slot="kr-progress">
      <div className="flex justify-between gap-2">
        <span>{label}</span>
        <b className="font-semibold tabular-nums">{valueText}</b>
      </div>
      <div
        className="h-2 rounded bg-[#E6EAEE]"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
      >
        <div
          className={cn(
            "h-2 rounded",
            colour === "accent" && "bg-primary",
            colour === "success" && "bg-success",
            colour === "gold" && "bg-gold",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/** OKR score chip "0,64", coloured as in docs/mockups/Main.dc.html (see `scoreBand`). */
export function ScoreChip({ score, locale }: { score: number; locale: string }) {
  const band = scoreBand(score);
  return (
    <span
      className={cn(
        "rounded-md px-2 py-0.5 text-[13px] font-bold tabular-nums",
        band === "good" && "bg-success-soft text-success",
        band === "onTrack" && "bg-accent-soft text-primary",
        band === "mid" && "bg-warning-soft text-warning",
        band === "low" && "bg-[#FDECEC] text-destructive",
      )}
    >
      {score.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
    </span>
  );
}
