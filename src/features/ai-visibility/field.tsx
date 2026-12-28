import { useTranslations } from "next-intl";
import { AI_LIMITS, type AiFieldError } from "@/lib/ai-visibility";

export const inputClass =
  "min-h-11 w-full rounded-md border border-input bg-card px-2.5 py-2 text-base text-ink aria-invalid:border-destructive";

/** A labelled field with its error under it. */
export function Field({
  label,
  hint,
  error,
  max,
  children,
}: {
  label: string;
  hint?: string;
  error?: AiFieldError;
  /** The limit named by «too long». */
  max?: number;
  children: React.ReactNode;
}) {
  const t = useTranslations("aiVisibility.errors");
  return (
    <label className="flex flex-col gap-1.5 text-sm font-semibold text-ink-soft">
      {label}
      {children}
      {hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
      {error && (
        <span className="text-sm font-normal text-destructive" role="alert">
          {t(error, { min: AI_LIMITS.minQuestion, max: max ?? AI_LIMITS.maxCompetitors })}
        </span>
      )}
    </label>
  );
}
