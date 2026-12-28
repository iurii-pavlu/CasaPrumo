"use client";

import { useLocale } from "next-intl";
import { formatDayParts } from "@/lib/dates";
import { cn } from "@/lib/utils";

interface Props {
  days: readonly string[];
  today: string;
  /** What stands on today's button instead of the weekday. */
  todayLabel: string;
  value: string;
  onChange: (day: string) => void;
  /** How many visits a day has; none is shown without a number. */
  countOn: (day: string) => number;
  label: string;
  testId: string;
  className?: string;
}

/** A row of big day buttons for choosing the day of the map (MAP-2, MAP-3). */
export function DayStrip({
  days,
  today,
  todayLabel,
  value,
  onChange,
  countOn,
  label,
  testId,
  className,
}: Props) {
  const locale = useLocale();
  return (
    <div
      role="group"
      aria-label={label}
      className={cn("flex shrink-0 gap-1.5 overflow-x-auto pb-1", className)}
    >
      {days.map((day) => {
        const { weekday, date } = formatDayParts(day, locale);
        const count = countOn(day);
        const active = day === value;
        return (
          <button
            key={day}
            type="button"
            aria-pressed={active}
            data-testid={testId}
            onClick={() => onChange(day)}
            className={cn(
              "flex min-h-14 min-w-[66px] shrink-0 flex-col items-center justify-center rounded-xl border px-2 text-[13px]",
              active ? "border-primary bg-primary text-white" : "border-border bg-card",
              !active && count === 0 && "text-muted-foreground",
            )}
          >
            <b className="font-semibold">{day === today ? todayLabel : weekday}</b>
            <span className="text-xs">
              {date}
              {count > 0 && ` · ${count}`}
            </span>
          </button>
        );
      })}
    </div>
  );
}
