/**
 * Rules of Orders → Кейсы (S-06): answer-time state, actions on a case and
 * the PT-BR WhatsApp text. Pure and unit-tested; Phase B keeps the same rules
 * in the cases service (docs/BACKEND.md §2 `cases`).
 */
import type { CaseEvent, CaseStatus, CaseType, ServiceCase } from "@/demo/cases";
import type { LocalizedText } from "@/demo/types";

/** Within this many hours of the deadline an open case turns amber. */
export const DUE_SOON_HOURS = 6;

/**
 * overdue: open and past the answer time (red); dueSoon: open, less than
 * DUE_SOON_HOURS left (amber); ok: open with time left; answered: the client
 * got an answer; resolved: closed.
 */
export type SlaState = "overdue" | "dueSoon" | "ok" | "answered" | "resolved";

export function slaState(c: Pick<ServiceCase, "status" | "slaDueAt">, now: string): SlaState {
  if (c.status === "resolved") return "resolved";
  if (c.status === "in_progress") return "answered";
  const left = Date.parse(c.slaDueAt) - Date.parse(now);
  if (left < 0) return "overdue";
  if (left < DUE_SOON_HOURS * 3_600_000) return "dueSoon";
  return "ok";
}

export function openCaseCount(cases: readonly ServiceCase[]): number {
  return cases.filter((c) => c.status !== "resolved").length;
}

const statusRank: Record<CaseStatus, number> = { open: 0, in_progress: 1, resolved: 2 };

/** Open first, then in progress, then closed; within a group the earliest deadline first. */
export function sortCases(cases: readonly ServiceCase[]): ServiceCase[] {
  return [...cases].sort(
    (a, b) =>
      statusRank[a.status] - statusRank[b.status] ||
      (a.status === "resolved"
        ? Date.parse(b.resolvedAt ?? b.openedAt) - Date.parse(a.resolvedAt ?? a.openedAt)
        : Date.parse(a.slaDueAt) - Date.parse(b.slaDueAt)),
  );
}

const ev = (at: string, ru: string, pt: string): CaseEvent => ({ at, text: { ru, "pt-BR": pt } });

/** "Написать в WhatsApp": logs the message; an open case moves to "в работе". */
export function markAnswered(cases: readonly ServiceCase[], id: string, now: string): ServiceCase[] {
  return cases.map((c) =>
    c.id !== id || c.status === "resolved"
      ? c
      : {
          ...c,
          status: "in_progress",
          timeline: [
            ...c.timeline,
            ev(now, "Отправлено сообщение клиенту в WhatsApp", "Mensagem enviada ao cliente pelo WhatsApp"),
          ],
        },
  );
}

/** Closes a case with its resolution; an empty resolution is refused. */
export function resolveCase(
  cases: readonly ServiceCase[],
  id: string,
  resolution: string,
  now: string,
): ServiceCase[] {
  const text = resolution.trim();
  if (!text) return [...cases];
  return cases.map((c) =>
    c.id !== id || c.status === "resolved"
      ? c
      : {
          ...c,
          status: "resolved",
          resolution: { ru: text, "pt-BR": text } satisfies LocalizedText,
          resolvedAt: now,
          timeline: [...c.timeline, ev(now, "Кейс закрыт", "Caso encerrado")],
        },
  );
}

/** Message to the client, always PT-BR (CLAUDE.md: client-facing texts in Portuguese). */
export function caseWhatsAppText(type: CaseType, firstName: string): string {
  const intro = `Olá, ${firstName}! Aqui é o Iurii, da Casa Prumo.`;
  return type === "complaint"
    ? `${intro} Recebi sua mensagem e as fotos, obrigado por avisar, e peço desculpas pelo transtorno. Vamos resolver sem nenhum custo para você. Qual dia e horário ficam melhores para o instalador passar aí?`
    : `${intro} Recebi sua mensagem. O serviço está na garantia, então o ajuste é por nossa conta. Qual dia e horário ficam melhores para o instalador passar aí?`;
}
