import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

export type EventType = "lead" | "pix" | "paid" | "risk" | "complaint" | "review";

const colours: Record<EventType, string> = {
  lead: "#1F5FAE",
  pix: "#1C7A4C",
  paid: "#1C7A4C",
  risk: "#B26A00",
  complaint: "#B42318",
  review: "#B7791F",
};

interface Props {
  type: EventType;
  /** Already formatted date/time, e.g. "07/12 · 16:20". */
  when: string;
  text: string;
  /** Optional second line under the text (source, consequence). */
  detail?: string;
  /** `href`: the page the event opens; else `onClick`. */
  action?: { label: string; onClick?: () => void; href?: string };
}

/** Events-feed card: coloured left border, type label, date, text, one action (docs/03_screens.md §5). */
export function EventCard({ type, when, text, detail, action }: Props) {
  const t = useTranslations("blocks.eventTypes");
  return (
    <article
      data-slot="event-card"
      data-type={type}
      className="flex flex-col gap-1.5 rounded-xl border border-l-4 border-border bg-card p-3 text-[13px]"
      style={{ borderLeftColor: colours[type] }}
    >
      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold tracking-[0.06em] uppercase">
        <span style={{ color: colours[type] }}>{t(type)}</span>
        <span className="font-normal tracking-normal text-muted-foreground normal-case">{when}</span>
      </div>
      <p className="font-semibold break-words">{text}</p>
      {detail && <p className="text-muted-foreground">{detail}</p>}
      {action &&
        (action.href ? (
          <Button asChild variant="outline" size="sm" className="self-start">
            <Link href={action.href}>{action.label}</Link>
          </Button>
        ) : (
          <Button variant="outline" size="sm" className="self-start" onClick={action.onClick}>
            {action.label}
          </Button>
        ))}
    </article>
  );
}
