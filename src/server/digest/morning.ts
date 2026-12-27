/**
 * Morning digest (B-33, docs/BACKEND.md §4.6, PLANNER_DEV feature 5): one plain Telegram message
 * to the owner before the working day, made from a template, no LLM. What it holds:
 * - today's jobs, by installer, with the time, the order and the city;
 * - yesterday's money: income in the ledger, confirmed payments, Pix still without an order;
 * - quotes sent and still waiting for the client's answer;
 * - follow-ups due today (and overdue ones);
 * - open cases, and how many are past their deadline;
 * - risks: a key result of the current sprint behind its pace, an order still unpaid more than
 *   24 hours after its job finished, no successful backup in the last 26 hours.
 * Never a client's name or phone: orders by number (LGPD). Days are São Paulo days (UTC−03:00).
 *
 * `loadMorningDigest` reads as the server (`system` row scope); `morningDigestText` is pure, so the
 * message is checked by snapshot tests. The job `morning_digest` queues it (src/server/jobs).
 */
import { sql } from "drizzle-orm";
import { krScoreBp, FULL_SCORE_BP } from "@/features/goals/scoring";
import { formatMoney } from "@/lib/format";
import { setRowScope, systemScope } from "@/server/access/rows";
import type { DbExecutor } from "@/server/audit/types";
import { boundMetricValues, isBoundMetric } from "@/server/goals/metric-values";
import type { BotLocale } from "@/server/telegram";

export interface DigestJob {
  /** "09:00", São Paulo time; null when the job has no time. */
  time: string | null;
  order: string;
  city: string;
}

export type DigestRisk =
  | { kind: "kr"; labelRu: string; labelPt: string; scoreBp: number; expectedBp: number }
  | { kind: "unpaid"; order: string; hoursSinceFinish: number }
  | { kind: "backup"; lastOkAt: Date | null };

export interface MorningDigest {
  /** São Paulo day the digest is for, "2026-12-21". */
  day: string;
  jobs: { installer: string; items: DigestJob[] }[];
  yesterday: { incomeCents: number; payments: number; paymentsCents: number; unmatchedOpen: number };
  quotesWaiting: { count: number; cents: number };
  followUpsDue: number;
  cases: { open: number; overdue: number };
  risks: DigestRisk[];
}

const DAY_MS = 86_400_000;
const OFFSET = "-03:00";

/** São Paulo day of an instant. */
export function saoPauloDay(at: Date): string {
  return new Date(at.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
}

const startOf = (day: string) => new Date(`${day}T00:00:00${OFFSET}`);
const shiftDay = (day: string, days: number) => saoPauloDay(new Date(startOf(day).getTime() + days * DAY_MS));

/** Hours a successful full backup may be old before the digest calls it a risk. */
export const BACKUP_RISK_HOURS = 26;
/** An order still unpaid this long after its last job finished is a risk (BACKEND §16.3). */
export const UNPAID_RISK_HOURS = 24;
/** At most this many lines per list, so the message stays short (and under Telegram's 4096). */
export const MAX_LINES = 8;

type Row = Record<string, unknown>;
const num = (v: unknown) => Number(v ?? 0);

/** Everything the digest says, for the São Paulo day of `at`. */
export async function loadMorningDigest(db: DbExecutor, at: Date = new Date()): Promise<MorningDigest> {
  return db.transaction(async (tx) => {
    await setRowScope(tx, systemScope);
    const day = saoPauloDay(at);
    const from = startOf(day);
    const to = new Date(from.getTime() + DAY_MS);
    const yesterday = shiftDay(day, -1);
    const yFrom = startOf(yesterday);
    const rows = async (query: ReturnType<typeof sql>) => (await tx.execute<Row>(query)).rows;

    const jobRows = await rows(sql`
      select u.name as installer, j.scheduled_at, o.number, c.name as city
      from jobs j
      join orders o on o.id = j.order_id
      join cities c on c.id = o.city_id
      join users u on u.id = j.installer_id
      where j.deleted_at is null and j.scheduled_at >= ${from} and j.scheduled_at < ${to}
      order by u.name, j.scheduled_at, o.number`);
    const byInstaller = new Map<string, DigestJob[]>();
    for (const r of jobRows) {
      const list = byInstaller.get(String(r.installer)) ?? [];
      const when = r.scheduled_at ? new Date(r.scheduled_at as string) : null;
      list.push({
        time: when ? new Date(when.getTime() - 3 * 3_600_000).toISOString().slice(11, 16) : null,
        order: `#${String(r.number).padStart(4, "0")}`,
        city: String(r.city),
      });
      byInstaller.set(String(r.installer), list);
    }

    const [money] = await rows(sql`
      select
        (select coalesce(sum(amount_cents), 0) from ledger_entries
          where type = 'income' and deleted_at is null and date = ${yesterday}::date) as income,
        (select count(*) from payments
          where status = 'confirmed' and paid_at >= ${yFrom} and paid_at < ${from}) as payments,
        (select coalesce(sum(amount_cents), 0) from payments
          where status = 'confirmed' and paid_at >= ${yFrom} and paid_at < ${from}) as payments_cents,
        (select count(*) from unmatched_payments where resolved_at is null) as unmatched,
        (select count(*) from quotes q join orders o on o.id = q.order_id
          where q.deleted_at is null and q.sent_at is not null and q.response is null
            and o.status = 'quote_sent'
            and q.id = (select q2.id from quotes q2 where q2.order_id = q.order_id and q2.deleted_at is null
                        and q2.sent_at is not null order by q2.sent_at desc limit 1)) as quotes,
        (select coalesce(sum(q.total_cents), 0) from quotes q join orders o on o.id = q.order_id
          where q.deleted_at is null and q.sent_at is not null and q.response is null
            and o.status = 'quote_sent'
            and q.id = (select q2.id from quotes q2 where q2.order_id = q.order_id and q2.deleted_at is null
                        and q2.sent_at is not null order by q2.sent_at desc limit 1)) as quotes_cents,
        (select count(*) from follow_ups where status = 'pending' and due_at < ${to}) as follow_ups,
        (select count(*) from cases where deleted_at is null and status <> 'resolved') as cases_open,
        (select count(*) from cases where deleted_at is null and status <> 'resolved' and sla_due_at < ${at}) as cases_overdue`);

    const risks: DigestRisk[] = [];
    // Key results of the sprint running today, behind a straight-line pace through the sprint.
    const krRows = await rows(sql`
      select k.label_ru, k.label_pt, k.unit, k.current_value, k.target_value, k.metric_binding,
             s.starts_on::text as starts_on, s.ends_on::text as ends_on
      from key_results k
      join objectives ob on ob.id = k.objective_id
      join sprints s on s.id = ob.sprint_id
      where k.deleted_at is null and ob.deleted_at is null and not k.is_later
        and s.starts_on <= ${day}::date and s.ends_on >= ${day}::date
      order by ob.position, k.position`);
    // A KR bound to a metric is counted from the data, as on Goals; the others are at their last check-in.
    const counted = krRows.some((r) => isBoundMetric(r.metric_binding as string | null))
      ? await boundMetricValues(
          tx,
          { startsOn: String(krRows[0]!.starts_on), endsOn: String(krRows[0]!.ends_on) },
          at,
        )
      : new Map<string, number>();
    for (const r of krRows) {
      const starts = startOf(String(r.starts_on)).getTime();
      const ends = startOf(String(r.ends_on)).getTime() + DAY_MS;
      const expectedBp = Math.round(((from.getTime() - starts) / (ends - starts)) * FULL_SCORE_BP);
      const scoreBp = krScoreBp(
        r.unit as Parameters<typeof krScoreBp>[0],
        counted.get(String(r.metric_binding)) ?? num(r.current_value),
        num(r.target_value),
      );
      if (scoreBp < expectedBp)
        risks.push({
          kind: "kr",
          labelRu: String(r.label_ru ?? r.label_pt),
          labelPt: String(r.label_pt ?? r.label_ru),
          scoreBp,
          expectedBp,
        });
    }
    const unpaid = await rows(sql`
      select o.number, max(j.finished_at) as finished
      from orders o join jobs j on j.order_id = o.id and j.deleted_at is null
      where o.status in ('awaiting_payment', 'partially_paid') and o.deleted_at is null
      group by o.id, o.number
      having max(j.finished_at) < ${new Date(at.getTime() - UNPAID_RISK_HOURS * 3_600_000)}
      order by max(j.finished_at)`);
    for (const r of unpaid)
      risks.push({
        kind: "unpaid",
        order: `#${String(r.number).padStart(4, "0")}`,
        hoursSinceFinish: Math.floor((at.getTime() - new Date(r.finished as string).getTime()) / 3_600_000),
      });
    const [backup] = await rows(sql`
      select max(started_at) as last_ok from backup_runs where kind = 'full' and status = 'ok'`);
    const lastOk = backup?.last_ok ? new Date(backup.last_ok as string) : null;
    if (!lastOk || at.getTime() - lastOk.getTime() > BACKUP_RISK_HOURS * 3_600_000)
      risks.push({ kind: "backup", lastOkAt: lastOk });

    return {
      day,
      jobs: [...byInstaller].map(([installer, items]) => ({ installer, items })),
      yesterday: {
        incomeCents: num(money.income),
        payments: num(money.payments),
        paymentsCents: num(money.payments_cents),
        unmatchedOpen: num(money.unmatched),
      },
      quotesWaiting: { count: num(money.quotes), cents: num(money.quotes_cents) },
      followUpsDue: num(money.follow_ups),
      cases: { open: num(money.cases_open), overdue: num(money.cases_overdue) },
      risks,
    };
  });
}

const WEEKDAYS: Record<BotLocale, string[]> = {
  ru: ["вс", "пн", "вт", "ср", "чт", "пт", "сб"],
  "pt-BR": ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"],
};

const score = (bp: number) => (bp / FULL_SCORE_BP).toFixed(2).replace(".", ",");

/** Keeps a list to MAX_LINES, with "… и ещё N" for the rest. */
function capped(lines: string[], locale: BotLocale): string[] {
  if (lines.length <= MAX_LINES) return lines;
  const rest = lines.length - (MAX_LINES - 1);
  return [...lines.slice(0, MAX_LINES - 1), locale === "ru" ? `• … и ещё ${rest}` : `• … e mais ${rest}`];
}

/** The message in one language. Plain text (B-30: no parse mode). */
export function morningDigestText(d: MorningDigest, locale: BotLocale): string {
  const ru = locale === "ru";
  const date = new Date(`${d.day}T12:00:00${OFFSET}`);
  const head = `Casa Prumo · ${ru ? "утро" : "manhã"}, ${WEEKDAYS[locale][date.getUTCDay()]} ${d.day.slice(8, 10)}.${d.day.slice(5, 7)}`;
  const out: string[] = [head, ""];

  const jobCount = d.jobs.reduce((n, j) => n + j.items.length, 0);
  if (jobCount === 0) out.push(ru ? "Работ сегодня нет." : "Nenhum serviço hoje.");
  else {
    out.push(ru ? `Работы сегодня (${jobCount}):` : `Serviços hoje (${jobCount}):`);
    out.push(
      ...capped(
        d.jobs.map(
          (j) =>
            `• ${j.installer}: ${j.items.map((i) => `${i.time ?? (ru ? "без времени" : "sem horário")} ${i.order} ${i.city}`).join(", ")}`,
        ),
        locale,
      ),
    );
  }
  out.push("");

  const y = d.yesterday;
  out.push(
    ru
      ? `Вчера: выручка ${formatMoney(y.incomeCents)}; оплат ${y.payments} на ${formatMoney(y.paymentsCents)}.`
      : `Ontem: receita ${formatMoney(y.incomeCents)}; ${y.payments} pagamentos, ${formatMoney(y.paymentsCents)}.`,
  );
  if (y.unmatchedOpen > 0)
    out.push(
      ru
        ? `Pix без заказа ждут сопоставления: ${y.unmatchedOpen}.`
        : `Pix sem pedido aguardando associação: ${y.unmatchedOpen}.`,
    );
  out.push(
    ru
      ? `Сметы ждут ответа: ${d.quotesWaiting.count}${d.quotesWaiting.count ? ` на ${formatMoney(d.quotesWaiting.cents)}` : ""}.`
      : `Orçamentos aguardando resposta: ${d.quotesWaiting.count}${d.quotesWaiting.count ? `, ${formatMoney(d.quotesWaiting.cents)}` : ""}.`,
  );
  out.push(ru ? `Follow-ups на сегодня: ${d.followUpsDue}.` : `Follow-ups para hoje: ${d.followUpsDue}.`);
  out.push(
    ru
      ? `Открытые кейсы: ${d.cases.open}${d.cases.overdue ? `, просрочено ${d.cases.overdue}` : ""}.`
      : `Casos abertos: ${d.cases.open}${d.cases.overdue ? `, ${d.cases.overdue} ${d.cases.overdue === 1 ? "atrasado" : "atrasados"}` : ""}.`,
  );

  out.push("");
  if (d.risks.length === 0) out.push(ru ? "Рисков нет." : "Sem riscos.");
  else {
    out.push(ru ? "Риски:" : "Riscos:");
    const lines = d.risks.map((r) => {
      switch (r.kind) {
        case "kr":
          return ru
            ? `• KR «${r.labelRu}» отстаёт: ${score(r.scoreBp)} при плане ${score(r.expectedBp)}`
            : `• KR «${r.labelPt}» atrasado: ${score(r.scoreBp)}, previsto ${score(r.expectedBp)}`;
        case "unpaid":
          return ru
            ? `• Заказ ${r.order} не оплачен ${r.hoursSinceFinish} ч после работы`
            : `• Pedido ${r.order} sem pagamento ${r.hoursSinceFinish} h após o serviço`;
        case "backup":
          return r.lastOkAt
            ? ru
              ? `• Бэкап: нет удачной копии больше ${BACKUP_RISK_HOURS} ч`
              : `• Backup: nenhuma cópia bem-sucedida há mais de ${BACKUP_RISK_HOURS} h`
            : ru
              ? "• Бэкап: удачных копий ещё не было"
              : "• Backup: ainda não houve nenhuma cópia bem-sucedida";
      }
    });
    out.push(...capped(lines, locale));
  }
  return out.join("\n");
}
