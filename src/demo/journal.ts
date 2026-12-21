/**
 * Activity journal behind Reports → Журнал (S-21, docs/mockups/Log.dc.html),
 * shaped like `audit_events` in docs/BACKEND.md §8.1. Append-only: the app
 * has no way to edit or delete a row.
 *
 * Mon 07/12 follows the rest of the seed rather than the mockup's order
 * numbers: the installer's day is #0147 (Beatriz, 09:02 → 11:12, Pix 11:15,
 * review request 13:15), #0148 (Cláudia, 14:05 → 16:02) and #0149 (Thiago,
 * started 16:41) in src/demo/jobs.ts,
 * and Patrícia's quote is #0151 at R$ 530 (A-11). The 03:00 backup and the
 * 06/12 restore test are the runs in src/demo/backups.ts.
 *
 * The seed is deep-frozen, and this module exports no way to edit or
 * delete an event; Phase B adds INSERT-only DB rights and the hash chain.
 *
 * Masking (§8.1): phones and CPF are partly hidden, IP addresses too;
 * passwords, tokens, keys and full bank data never appear.
 * Invented demo data (LGPD).
 */
import { deepFreeze } from "./freeze";
import type { LocalizedText } from "./types";

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });
const same = (text: string): LocalizedText => ({ ru: text, "pt-BR": text });

export type AuditActorType = "user" | "system" | "job" | "webhook" | "agent";

export type AuditSection =
  | "goals"
  | "orders"
  | "jobs"
  | "finance"
  | "team"
  | "marketing"
  | "social"
  | "partners"
  | "mailing"
  | "reports"
  | "settings"
  | "auth";

export type AuditAction =
  | "create"
  | "update"
  | "delete"
  | "login"
  | "login_failed"
  | "export"
  | "send_prepared"
  | "approve"
  | "reject"
  | "payment_received"
  | "webhook_received"
  | "job_run"
  | "ai_answer"
  | "ai_draft"
  | "backup"
  | "restore_test"
  /** Any other code the journal service writes (B-39b reads the database's journal). */
  | (string & {});

/** The demo's entity types; the database's journal has more (B-39b). */
export type AuditEntityType = "order" | "job" | "payment" | "backup_run" | (string & {});

export type AuditChannel = "web" | "phone" | "api" | "webhook" | "schedule" | "agent";

export interface AuditDiffLine {
  field: LocalizedText;
  before?: LocalizedText;
  after: LocalizedText;
}

export interface AuditEvent {
  id: string;
  /** ISO instant with the São Paulo offset (`occurred_at` + `local_time`). */
  occurredAt: string;
  actorType: AuditActorType;
  /** Person id from src/demo/company.ts, or a fixed id for non-people. */
  actorId: string;
  actorName: LocalizedText;
  section: AuditSection;
  entity?: { type: AuditEntityType; id: string };
  action: AuditAction;
  channel: AuditChannel;
  /** Short action label (the mockup's «Действие»). */
  actionLabel: LocalizedText;
  /** One readable line (the mockup's «Подробности»), already masked. */
  details: LocalizedText;
  /** Before → after, sensitive fields masked. */
  diff?: readonly AuditDiffLine[];
  result: "ok" | "error";
}

const IURII = { actorType: "user", actorId: "owner", actorName: same("Iurii") } as const;
const INSTALLER = {
  actorType: "user",
  actorId: "installer-1",
  actorName: t("Мастер 1", "Mestre"),
} as const;
const SYSTEM = { actorType: "job", actorId: "system", actorName: t("Система", "Sistema") } as const;
const ASSISTANT = {
  actorType: "agent",
  actorId: "assistant",
  actorName: t("ИИ-помощник", "Assistente de IA"),
} as const;
const PLANNER = { actorType: "agent", actorId: "planner", actorName: same("Planner") } as const;
const BANK = {
  actorType: "webhook",
  actorId: "banco-inter",
  actorName: t("Банк Inter", "Banco Inter"),
} as const;

const status = t("Статус", "Status");
const inProgress = t("В работе", "Em andamento");

export const auditEvents: readonly AuditEvent[] = deepFreeze([
  // Sun 06/12
  {
    id: "ae-0601",
    occurredAt: "2026-12-06T03:00:00-03:00",
    ...SYSTEM,
    section: "reports",
    entity: { type: "backup_run", id: "br-0601-full" },
    action: "backup",
    channel: "schedule",
    actionLabel: t("Резервная копия", "Backup"),
    details: t("141 МБ · контрольная сумма OK", "141 MB · checksum OK"),
    result: "ok",
  },
  {
    id: "ae-0602",
    occurredAt: "2026-12-06T03:30:00-03:00",
    ...SYSTEM,
    section: "reports",
    entity: { type: "backup_run", id: "br-0601-restore" },
    action: "restore_test",
    channel: "schedule",
    actionLabel: t("Проверка восстановления", "Teste de restauração"),
    details: t(
      "Копия восстановлена в тестовую базу · строки 8 таблиц совпали",
      "Backup restaurado em base de teste · linhas de 8 tabelas conferem",
    ),
    result: "ok",
  },
  {
    id: "ae-0603",
    occurredAt: "2026-12-06T07:00:00-03:00",
    ...SYSTEM,
    section: "reports",
    action: "job_run",
    channel: "schedule",
    actionLabel: t("Утренняя сводка", "Resumo da manhã"),
    details: t("Отправлена в Telegram", "Enviado no Telegram"),
    result: "ok",
  },
  {
    id: "ae-0604",
    occurredAt: "2026-12-06T18:30:00-03:00",
    ...IURII,
    section: "orders",
    entity: { type: "order", id: "#0142" },
    action: "update",
    channel: "web",
    actionLabel: t("Отправил смету", "Enviou o orçamento"),
    details: t("Ana · R$ 1.180 · заказ #0142", "Ana · R$ 1.180 · pedido #0142"),
    diff: [
      {
        field: status,
        before: t("Новая заявка", "Novo pedido"),
        after: t("Смета отправлена", "Orçamento enviado"),
      },
    ],
    result: "ok",
  },
  // Mon 07/12
  {
    id: "ae-0701",
    occurredAt: "2026-12-07T03:00:00-03:00",
    ...SYSTEM,
    section: "reports",
    entity: { type: "backup_run", id: "br-0701-full" },
    action: "backup",
    channel: "schedule",
    actionLabel: t("Резервная копия", "Backup"),
    details: t("142 МБ · контрольная сумма OK", "142 MB · checksum OK"),
    result: "ok",
  },
  {
    id: "ae-0702",
    occurredAt: "2026-12-07T07:00:00-03:00",
    ...SYSTEM,
    section: "reports",
    action: "job_run",
    channel: "schedule",
    actionLabel: t("Утренняя сводка", "Resumo da manhã"),
    details: t("Отправлена в Telegram", "Enviado no Telegram"),
    result: "ok",
  },
  {
    id: "ae-0703",
    occurredAt: "2026-12-07T07:30:00-03:00",
    ...PLANNER,
    section: "goals",
    action: "ai_draft",
    channel: "schedule",
    actionLabel: t("Черновик плана недели", "Rascunho do plano da semana"),
    details: t("6 задач ждут одобрения", "6 tarefas aguardam aprovação"),
    result: "ok",
  },
  {
    id: "ae-0704",
    occurredAt: "2026-12-07T08:14:00-03:00",
    ...IURII,
    section: "auth",
    action: "login",
    channel: "phone",
    actionLabel: t("Вход в систему", "Entrada no sistema"),
    details: t("iPhone · новое устройство", "iPhone · novo dispositivo"),
    diff: [
      { field: t("Устройство", "Dispositivo"), after: same("iPhone · Safari") },
      { field: t("IP-адрес", "Endereço IP"), after: same("177.•••.•••.24") },
      { field: t("Второй фактор", "Segundo fator"), after: t("Код из приложения", "Código do app") },
    ],
    result: "ok",
  },
  {
    id: "ae-0705",
    occurredAt: "2026-12-07T09:02:00-03:00",
    ...INSTALLER,
    section: "jobs",
    entity: { type: "job", id: "j-0147" },
    action: "update",
    channel: "phone",
    actionLabel: t("Начал монтаж", "Iniciou a instalação"),
    details: t("Заказ #0147 · Ed. Mar Azul", "Pedido #0147 · Ed. Mar Azul"),
    diff: [{ field: status, before: t("Выезд назначен", "Visita agendada"), after: inProgress }],
    result: "ok",
  },
  {
    id: "ae-0706",
    occurredAt: "2026-12-07T11:12:00-03:00",
    ...INSTALLER,
    section: "jobs",
    entity: { type: "job", id: "j-0147" },
    action: "update",
    channel: "phone",
    actionLabel: t("Завершил монтаж", "Concluiu a instalação"),
    details: t("Заказ #0147 · 2 ч 10 мин · 4 фото", "Pedido #0147 · 2 h 10 min · 4 fotos"),
    diff: [{ field: status, before: inProgress, after: t("Ждём Pix", "Aguardando Pix") }],
    result: "ok",
  },
  {
    id: "ae-0707",
    occurredAt: "2026-12-07T11:15:00-03:00",
    ...BANK,
    section: "finance",
    entity: { type: "payment", id: "pix-0147" },
    action: "payment_received",
    channel: "webhook",
    actionLabel: t("Оплата получена", "Pagamento recebido"),
    details: t("Pix R$ 980 · Beatriz · заказ #0147", "Pix R$ 980 · Beatriz · pedido #0147"),
    diff: [
      { field: status, before: t("Ждём Pix", "Aguardando Pix"), after: t("Оплачен", "Pago") },
      { field: t("Плательщик", "Pagador"), after: same("Beatriz · CPF •••.482.•••-••") },
    ],
    result: "ok",
  },
  {
    id: "ae-0708",
    occurredAt: "2026-12-07T13:15:00-03:00",
    ...SYSTEM,
    section: "orders",
    entity: { type: "order", id: "#0147" },
    action: "send_prepared",
    channel: "schedule",
    actionLabel: t("Просьба об отзыве готова", "Pedido de avaliação pronto"),
    details: t("Beatriz · ждёт отправки в WhatsApp", "Beatriz · aguarda envio no WhatsApp"),
    result: "ok",
  },
  {
    id: "ae-0709",
    occurredAt: "2026-12-07T14:05:00-03:00",
    ...INSTALLER,
    section: "jobs",
    entity: { type: "job", id: "j-0148" },
    action: "update",
    channel: "phone",
    actionLabel: t("Начал монтаж", "Iniciou a instalação"),
    details: t("Cláudia, Pioneiros · заказ #0148", "Cláudia, Pioneiros · pedido #0148"),
    diff: [{ field: status, before: t("Выезд назначен", "Visita agendada"), after: inProgress }],
    result: "ok",
  },
  {
    id: "ae-0710",
    occurredAt: "2026-12-07T16:02:00-03:00",
    ...INSTALLER,
    section: "jobs",
    entity: { type: "job", id: "j-0148" },
    action: "update",
    channel: "phone",
    actionLabel: t("Завершил монтаж", "Concluiu a instalação"),
    details: t("Заказ #0148 · 1 ч 57 мин · 3 фото", "Pedido #0148 · 1 h 57 min · 3 fotos"),
    diff: [{ field: status, before: inProgress, after: t("Ждём Pix", "Aguardando Pix") }],
    result: "ok",
  },
  {
    id: "ae-0711",
    occurredAt: "2026-12-07T16:05:00-03:00",
    ...ASSISTANT,
    section: "marketing",
    action: "ai_answer",
    channel: "agent",
    actionLabel: t("Ответ в чате", "Resposta no chat"),
    details: t(
      "Вопрос про ROAS Google Ads · 1.240 токенов",
      "Pergunta sobre ROAS do Google Ads · 1.240 tokens",
    ),
    result: "ok",
  },
  {
    id: "ae-0711b",
    occurredAt: "2026-12-07T16:41:00-03:00",
    ...INSTALLER,
    section: "jobs",
    entity: { type: "job", id: "j-0149" },
    action: "update",
    channel: "phone",
    actionLabel: t("Начал монтаж", "Iniciou a instalação"),
    details: t("Thiago, Ariribá · заказ #0149", "Thiago, Ariribá · pedido #0149"),
    diff: [{ field: status, before: t("Выезд назначен", "Visita agendada"), after: inProgress }],
    result: "ok",
  },
  {
    id: "ae-0712",
    occurredAt: "2026-12-07T17:20:00-03:00",
    ...IURII,
    section: "orders",
    entity: { type: "order", id: "#0151" },
    action: "create",
    channel: "web",
    actionLabel: t("Подготовил смету", "Preparou o orçamento"),
    details: t("Patrícia · R$ 530, ниже цели R$ 750", "Patrícia · R$ 530, abaixo da meta R$ 750"),
    diff: [{ field: t("Сумма сметы", "Valor do orçamento"), before: same("—"), after: same("R$ 530,00") }],
    result: "ok",
  },
]);
