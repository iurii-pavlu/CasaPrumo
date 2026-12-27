/**
 * Funnel events (B-34, docs/BACKEND.md §20.1): the services that cause a
 * funnel step write it to `metric_events`, in their own transaction, and the
 * job `metric_events_sync` writes every step the data shows and the stream
 * still lacks (a step taken where no service writes it, and every order made
 * before B-34).
 *
 * One event per lead or order and stage: the idempotency key is
 * `lead:<id>:<stage>` or `order:<id>:<stage>`, so a second send of a quote, a
 * replayed webhook or the job never counts a step twice, and every funnel
 * count is a count of leads or orders ("funnel = orders").
 *
 * | Stage | Written by | When |
 * |---|---|---|
 * | `dialog_started` | lead intake | the lead's first message |
 * | `lead_qualified` | lead intake | a lead typed by the owner or a manager: they already have the city and the task |
 * | `referral_lead` | lead intake | a lead from a client's referral |
 * | `dialog_started`, `lead_qualified` | the Instagram bot (`src/server/bot/webhook.ts`, key `bot:<conversation>:<stage>`) | the first event of a contact; once a served city and the service are known |
 * | `quote_sent` | quote send, board move | the order's first quote sent, or its card first moved to «Смета отправлена» |
 * | `quote_accepted` | board move | a sent quote's order moved to «Выезд назначен», or any order to «Монтаж в графике»; the job also counts an order that reached a payment |
 * | `paid` | the job | the order's `paid_at`, valued at its agreed amount |
 * | `repeat_order` | the job | a paid order of a client who already had one |
 * | `review_5star` | review received | a 5★ review of the order |
 *
 * Paid orders are left to the job (every 5 minutes, at the exact `paid_at`)
 * so the money paths (Pix webhook, reconcile, manual payments, the paid mark)
 * stay as they are.
 *
 * Each write runs in a savepoint and never throws: a funnel step must never
 * undo a lead, a quote or a move. A step that cannot be written is taken by
 * the job.
 */
import { sql } from "drizzle-orm";
import type { DbExecutor } from "@/server/audit/types";
import { receivedSql } from "@/server/payments/received";

type OrderStage = "quote_sent" | "quote_accepted" | "review_5star";

/**
 * Order statuses that mean the client agreed: a job or money. A visit counts
 * only after a quote was sent (a visit before any quote is a measurement).
 */
export const AGREED_STATUSES = ["job_scheduled", "awaiting_payment", "partially_paid", "paid"] as const;

async function quietly(tx: DbExecutor, write: (sp: DbExecutor) => Promise<number>): Promise<number> {
  try {
    return await tx.transaction((sp) => write(sp));
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "funnel event not written; metric_events_sync takes it",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return 0;
  }
}

function inserted(result: unknown): number {
  return (result as { rowCount?: number | null }).rowCount ?? 0;
}

/**
 * The lead's steps (`dialog_started`, `lead_qualified`, and `referral_lead`
 * for a referral), at its first message. Returns how many were new.
 */
export async function recordLeadSteps(tx: DbExecutor, leadId: string): Promise<number> {
  return quietly(tx, async (sp) =>
    inserted(
      await sp.execute(sql`
        insert into metric_events
          (ts, stage, channel, campaign_code, city_id, client_id, lead_id, order_id, source, idempotency_key)
        select l.first_message_at, s.stage::funnel_stage, l.source, l.campaign_code,
               coalesce(o.city_id, c.city_id), l.client_id, l.id, o.id, 'app', 'lead:' || l.id || ':' || s.stage
        from leads l
        join clients c on c.id = l.client_id
        left join lateral (
          select id, city_id from orders where lead_id = l.id order by created_at limit 1
        ) o on true
        cross join (values ('dialog_started'), ('lead_qualified'), ('referral_lead')) as s(stage)
        where l.id = ${leadId}
          and (s.stage <> 'referral_lead' or l.source = 'referral')
        on conflict (idempotency_key) do nothing`),
    ),
  );
}

/**
 * One step of the order at `at`: `quote_sent` valued at the quote sent first,
 * `quote_accepted` at the last quote sent (or the agreed amount), and
 * `review_5star`. Returns 1 when the step was new.
 */
export async function recordOrderStep(
  tx: DbExecutor,
  orderId: string,
  stage: OrderStage,
  at: Date,
): Promise<number> {
  const value =
    stage === "quote_sent"
      ? sql`(select q.total_cents from quotes q where q.order_id = o.id and q.sent_at is not null order by q.sent_at, q.id limit 1)`
      : stage === "quote_accepted"
        ? sql`coalesce(o.final_amount_cents, (select q.total_cents from quotes q where q.order_id = o.id and q.sent_at is not null order by q.sent_at desc, q.id limit 1))`
        : sql`null::bigint`;
  return quietly(tx, async (sp) =>
    inserted(
      await sp.execute(sql`
        insert into metric_events
          (ts, stage, channel, campaign_code, city_id, client_id, lead_id, order_id, value_cents, source, idempotency_key)
        select ${at.toISOString()}::timestamptz, ${stage}::funnel_stage,
               coalesce(l.source, c.source), coalesce(l.campaign_code, c.campaign_code),
               o.city_id, o.client_id, o.lead_id, o.id, ${value}, 'app', 'order:' || o.id || ':' || ${stage}
        from orders o
        join clients c on c.id = o.client_id
        left join leads l on l.id = o.lead_id
        where o.id = ${orderId}
        on conflict (idempotency_key) do nothing`),
    ),
  );
}

export interface FunnelSync {
  /** New events by stage. */
  added: Record<string, number>;
  /** All new events. */
  total: number;
}

/**
 * Writes every funnel step the data shows that the stream still lacks, at the
 * time the data gives (see the table above). Idempotent; run by the job
 * `metric_events_sync` and by the demo seed. Leads and orders that were
 * deleted, and leads marked duplicate, are left out.
 */
export async function syncFunnelEvents(db: Pick<DbExecutor, "execute">): Promise<FunnelSync> {
  const rows = await db.execute<{ stage: string; n: number }>(sql`
    with steps as (
      -- The lead's first message: a dialog, a qualified lead (typed or carried to an order), a referral.
      select l.first_message_at as ts, s.stage, l.source as channel, l.campaign_code,
             coalesce(o.city_id, c.city_id) as city_id, l.client_id, l.id as lead_id, o.id as order_id,
             null::bigint as value_cents, 'lead:' || l.id || ':' || s.stage as key
      from leads l
      join clients c on c.id = l.client_id
      left join lateral (
        select id, city_id from orders where lead_id = l.id and deleted_at is null order by created_at limit 1
      ) o on true
      cross join (values ('dialog_started'), ('lead_qualified'), ('referral_lead')) as s(stage)
      where l.deleted_at is null and l.status <> 'duplicate'
        and (s.stage <> 'lead_qualified' or o.id is not null)
        -- The Instagram bot wrote these steps itself, keyed by its conversation (C-09).
        and not exists (select 1 from bot_conversations b where b.lead_id = l.id)
        and (s.stage <> 'referral_lead' or l.source = 'referral')

      union all
      -- The order's first quote sent.
      select q.sent_at, 'quote_sent', null, null, null, null, null, o.id, q.total_cents, 'order:' || o.id || ':quote_sent'
      from orders o
      join lateral (
        select sent_at, total_cents from quotes
        where order_id = o.id and sent_at is not null order by sent_at, id limit 1
      ) q on true
      where o.deleted_at is null

      union all
      -- The client agreed: the order reached a job or a payment, or a visit after a quote. The time is
      -- the quote's recorded acceptance, else the first confirmed payment, else the paid mark, else the
      -- order's creation (its last change would move with every edit), and never before its first quote.
      select greatest(a.at, coalesce((select min(q.sent_at) from quotes q where q.order_id = o.id), a.at)),
             'quote_accepted', null, null, null, null, null, o.id,
             coalesce(o.final_amount_cents,
               (select q.total_cents from quotes q where q.order_id = o.id and q.sent_at is not null
                order by q.sent_at desc, q.id limit 1)),
             'order:' || o.id || ':quote_accepted'
      from orders o
      cross join lateral (
        select coalesce(
          (select min(q.responded_at) from quotes q where q.order_id = o.id and q.response = 'accepted'),
          (select min(p.paid_at) from payments p where p.order_id = o.id and p.status = 'confirmed'),
          o.paid_at,
          o.created_at
        ) as at
      ) a
      where o.deleted_at is null
        and (
          o.status::text in (${sql.join(
            AGREED_STATUSES.map((s) => sql`${s}`),
            sql`, `,
          )})
          or (o.status = 'visit_scheduled' and exists (select 1 from quotes q where q.order_id = o.id and q.sent_at is not null))
        )

      union all
      -- Paid, at the agreed amount.
      select o.paid_at, 'paid', null, null, null, null, null, o.id,
             coalesce(o.final_amount_cents, ${receivedSql(sql`o.id`)}, 0),
             'order:' || o.id || ':paid'
      from orders o
      where o.deleted_at is null and o.status = 'paid' and o.paid_at is not null

      union all
      -- A paid order of a client who had a paid order before.
      select o.paid_at, 'repeat_order', null, null, null, null, null, o.id, o.final_amount_cents,
             'order:' || o.id || ':repeat_order'
      from orders o
      where o.deleted_at is null and o.status = 'paid' and o.paid_at is not null
        and exists (
          select 1 from orders e
          where e.client_id = o.client_id and e.id <> o.id and e.deleted_at is null
            and e.status = 'paid' and e.paid_at is not null
            and (e.paid_at, e.id) < (o.paid_at, o.id)
        )

      union all
      -- A 5★ review of the order.
      select r.received_at, 'review_5star', null, null, null, null, null, o.id, null,
             'order:' || o.id || ':review_5star'
      from reviews r
      join orders o on o.id = r.order_id
      where r.rating = 5 and o.deleted_at is null
    ),
    added as (
      insert into metric_events
        (ts, stage, channel, campaign_code, city_id, client_id, lead_id, order_id, value_cents, source, idempotency_key)
      select s.ts, s.stage::funnel_stage,
             coalesce(s.channel, l.source, c.source),
             coalesce(s.campaign_code, l.campaign_code, c.campaign_code),
             coalesce(s.city_id, o.city_id),
             coalesce(s.client_id, o.client_id),
             coalesce(s.lead_id, o.lead_id),
             s.order_id, s.value_cents, 'job', s.key
      from steps s
      left join orders o on o.id = s.order_id
      left join leads l on l.id = o.lead_id
      left join clients c on c.id = coalesce(s.client_id, o.client_id)
      where s.ts is not null
        and not exists (select 1 from metric_events m where m.idempotency_key = s.key)
      on conflict (idempotency_key) do nothing
      returning stage
    )
    select stage::text as stage, count(*)::int as n from added group by stage`);
  const added: Record<string, number> = {};
  let total = 0;
  for (const row of rows.rows) {
    added[row.stage] = Number(row.n);
    total += Number(row.n);
  }
  return { added, total };
}
