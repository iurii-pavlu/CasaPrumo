import { Badge } from "@/components/ui/badge";

export type StatusTone = "neutral" | "green" | "amber" | "red";

const variant = { neutral: "neutral", green: "success", amber: "warning", red: "destructive" } as const;

/** Status pill: "в работе", "готово", "ждём пропуск" (docs/03_screens.md §5). */
export function StatusChip({ tone, children }: { tone: StatusTone; children: React.ReactNode }) {
  return (
    <Badge
      variant={variant[tone]}
      className={tone === "red" ? "border-transparent bg-[#FDECEC] text-destructive" : undefined}
    >
      {children}
    </Badge>
  );
}
