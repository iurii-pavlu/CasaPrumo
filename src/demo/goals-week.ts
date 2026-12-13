/**
 * Tasks of the week and extra figures for Goals (A-13, S-01,
 * docs/mockups/Main.dc.html). Invented demo data.
 */
import type { LocalizedText } from "./types";

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

export type TaskStatus = "todo" | "in_progress" | "scheduled" | "done";

export interface WeekTask {
  id: string;
  /** `people[].id` from company.ts. */
  assigneeId: string;
  title: LocalizedText;
  /** Key result the task moves. */
  krId: string;
  status: TaskStatus;
  /** `tasks.source` (BACKEND §2): absent for manual tasks, "planner" for approved Planner drafts. */
  source?: "planner";
}

/** Planning week shown on Goals. */
export const planningWeek = { from: "2026-12-07", to: "2026-12-13" };

/** Line under each person's name in the task list. */
export const assigneeLines: Readonly<Record<string, LocalizedText>> = {
  owner: t("Iurii · владелец", "Iurii · dono"),
  "installer-1": t("Мастер · отец", "Mestre · pai"),
  "contractor-ads": t("Фрилансер · реклама", "Freelancer · anúncios"),
  "contractor-content": t("Фрилансер · видео", "Freelancer · vídeos"),
};

/** Avatar initials, as in the mockup. */
export const assigneeInitials: Readonly<Record<string, string>> = {
  owner: "IU",
  "installer-1": "M1",
  "contractor-ads": "AD",
  "contractor-content": "VD",
};

/** Short KR names for "KR: …" under each task. */
export const krShortLabels: Readonly<Record<string, LocalizedText>> = {
  kr1: t("оплаченные заказы", "pedidos pagos"),
  kr2: t("средний чек", "ticket médio"),
  kr3: t("конверсия в смету", "conversão em orçamento"),
  kr4: t("отзывы 5★", "avaliações 5★"),
  kr5: t("партнёры", "parceiros"),
  kr6: t("CAC", "CAC"),
  kr7: t("юнит-экономика", "economia unitária"),
};

export const weekTasks: readonly WeekTask[] = [
  {
    id: "t1",
    assigneeId: "owner",
    title: t("Отправить портфолио 5 архитекторам", "Enviar o portfólio para 5 arquitetos"),
    krId: "kr5",
    status: "in_progress",
  },
  {
    id: "t2",
    assigneeId: "owner",
    title: t("Запустить креатив IG03", "Lançar o criativo IG03"),
    krId: "kr6",
    status: "done",
  },
  {
    id: "t3",
    assigneeId: "owner",
    title: t("Попросить отзыв у 4 клиентов недели", "Pedir avaliação a 4 clientes da semana"),
    krId: "kr4",
    status: "todo",
  },
  {
    id: "t4",
    assigneeId: "installer-1",
    title: t("Пт: 3 монтажа в Балнеариу-Камбориу", "Sex: 3 instalações em Balneário Camboriú"),
    krId: "kr1",
    status: "scheduled",
  },
  {
    id: "t5",
    assigneeId: "installer-1",
    title: t("Фото до и после на каждом заказе", "Fotos de antes e depois em cada pedido"),
    krId: "kr4",
    status: "in_progress",
  },
  {
    id: "t6",
    assigneeId: "contractor-ads",
    title: t(
      "Новый креатив для IG04 в Балнеариу-Камбориу",
      "Novo criativo para o IG04 em Balneário Camboriú",
    ),
    krId: "kr6",
    status: "in_progress",
  },
  {
    id: "t7",
    assigneeId: "contractor-ads",
    title: t(
      "Проверить ключевые слова GA02 перед повторным запуском",
      "Revisar as palavras-chave do GA02 antes de reativar",
    ),
    krId: "kr6",
    status: "todo",
  },
  {
    id: "t8",
    assigneeId: "contractor-content",
    title: t(
      "Смонтировать Shorts к 14/12 из таймлапса #0147",
      "Editar o Shorts de 14/12 com o timelapse do #0147",
    ),
    krId: "kr4",
    status: "in_progress",
  },
];

/** Objective 2 footnote: contacts and agreed quotes since the sprint started. */
export const sprintFunnel = { contacts: 49, agreedQuotes: 15 };

/** Target of the average OKR score that unlocks the next cities. */
export const launchOkrTarget = 0.7;
