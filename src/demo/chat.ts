/**
 * Canned AI-chat scripts per screen for the Phase A prototype (A-08).
 * Numbers come from the seed so the chat agrees with the screens.
 * Phase E replaces this with the agent API; the panel stays the same.
 */
import type { ShellPage } from "@/lib/permissions";
import type { ContractorWork, LocalizedText, Role } from "./types";

export interface ChatAnswer {
  lines: LocalizedText[];
  source?: LocalizedText;
}

export interface ChatChip extends ChatAnswer {
  label: LocalizedText;
}

export interface ChatScript {
  /** Opening exchange shown when the panel opens on this screen. */
  intro: { question: LocalizedText } & ChatAnswer;
  /** 2–3 follow-up chips with deterministic answers. */
  chips: ChatChip[];
}

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

const goals: ChatScript = {
  intro: {
    question: t(
      "Успеваем закрыть 25 заказов к концу спринта?",
      "Conseguimos fechar 25 pedidos até o fim do sprint?",
    ),
    lines: [
      t(
        "Сейчас 7 оплаченных заказов за 12 дней, это 0,58 в день. Если темп сохранится, к 60-му дню будет около 35.",
        "Agora são 7 pedidos pagos em 12 dias, 0,58 por dia. Mantendo o ritmo, serão cerca de 35 no dia 60.",
      ),
      t(
        "Главный риск — отзывы: 4 из 15. Предлагаю просить отзыв в день оплаты, ссылкой в WhatsApp.",
        "O maior risco são as avaliações: 4 de 15. Sugiro pedir a avaliação no dia do pagamento, com link no WhatsApp.",
      ),
    ],
    source: t("Источник: заказы и отзывы, 26/11–07/12", "Fonte: pedidos e avaliações, 26/11–07/12"),
  },
  chips: [
    {
      label: t("Прогноз по неделям", "Previsão por semana"),
      lines: [
        t(
          "При 0,58 заказа в день: неделя 3 — 11, неделя 4 — 15, неделя 8 — около 35. Цель 25 достигается на 6-й неделе.",
          "Com 0,58 pedido por dia: semana 3 — 11, semana 4 — 15, semana 8 — cerca de 35. A meta de 25 chega na semana 6.",
        ),
      ],
      source: t("Источник: оплаченные заказы спринта", "Fonte: pedidos pagos do sprint"),
    },
    {
      label: t("Что тормозит отзывы", "O que trava as avaliações"),
      lines: [
        t(
          "Из 7 оплаченных заказов отзыв оставили 4. Трое не получили ссылку в день оплаты.",
          "Dos 7 pedidos pagos, 4 deixaram avaliação. Três não receberam o link no dia do pagamento.",
        ),
      ],
      source: t("Источник: заказы и отзывы", "Fonte: pedidos e avaliações"),
    },
  ],
};

const orders: ChatScript = {
  intro: {
    question: t("Какие сметы дожать на этой неделе?", "Quais orçamentos fechar esta semana?"),
    lines: [
      t(
        "Две сметы ждут ответа: Ana Ribeiro, R$ 1.180 (напоминание 08/12 в 10:00) и Carlos, R$ 960.",
        "Dois orçamentos aguardam resposta: Ana Ribeiro, R$ 1.180 (lembrete 08/12 às 10:00) e Carlos, R$ 960.",
      ),
      t(
        "У Ana маржа 44%, она хочет монтаж до 15/12. Предложите ближайший слот.",
        "A margem da Ana é 44% e ela quer a instalação até 15/12. Ofereça o próximo horário livre.",
      ),
    ],
    source: t("Источник: воронка заказов, 07/12", "Fonte: funil de pedidos, 07/12"),
  },
  chips: [
    {
      label: t("Почему теряем заказы", "Por que perdemos pedidos"),
      lines: [
        t(
          "2 потерянных за спринт: «дорого» после ступени +40% и нет ответа. Малое n, вывод предварительный.",
          "2 perdidos no sprint: «caro» após o degrau +40% e sem resposta. N pequeno, conclusão preliminar.",
        ),
      ],
    },
    {
      label: t("Средний чек по городам", "Ticket médio por cidade"),
      lines: [
        t(
          "Средний чек спринта R$ 812 при цели R$ 750. По городам выборка пока меньше 5 заказов.",
          "Ticket médio do sprint R$ 812 para meta de R$ 750. Por cidade a amostra ainda tem menos de 5 pedidos.",
        ),
      ],
    },
  ],
};

const finance: ChatScript = {
  intro: {
    question: t("Сколько заработали за неделю?", "Quanto ganhamos na semana?"),
    lines: [
      t(
        "Неделя 30/11–06/12: выручка R$ 4.870, расходы R$ 1.750, прибыль R$ 3.120.",
        "Semana 30/11–06/12: receita R$ 4.870, despesas R$ 1.750, lucro R$ 3.120.",
      ),
      t(
        "Прибыль за спринт R$ 5.640, условие запуска новых городов по прибыли выполнено.",
        "Lucro do sprint R$ 5.640; a condição de lucro para novas cidades está cumprida.",
      ),
    ],
    source: t("Источник: операции, 30/11–06/12", "Fonte: lançamentos, 30/11–06/12"),
  },
  chips: [
    {
      label: t("Что в расходах", "O que tem nas despesas"),
      lines: [
        t(
          "Крупнее всего реклама R$ 600 и расходники R$ 380. Все операции — на вкладке «Операции».",
          "Os maiores itens são anúncios R$ 600 e materiais de consumo R$ 380. Tudo está na aba Lançamentos.",
        ),
      ],
    },
  ],
};

const marketing: ChatScript = {
  intro: {
    question: t("Почему у Google Ads ROAS 0?", "Por que o ROAS do Google Ads está em 0?"),
    lines: [
      t(
        "За неделю Google Ads в Блуменау потратил R$ 90 и дал 2 лида, ни один не дошёл до сметы. Для выводов это слишком мало.",
        "Na semana, o Google Ads em Blumenau gastou R$ 90 e trouxe 2 leads; nenhum chegou ao orçamento. É pouco para concluir algo.",
      ),
      t(
        "Предлагаю проверить поисковые запросы и минус-слова и оставить бюджет ещё на неделю. Для сравнения: CAC в Meta Ads — R$ 210.",
        "Sugiro revisar os termos de pesquisa e as palavras negativas e manter o orçamento por mais uma semana. Para comparar: o CAC no Meta Ads é R$ 210.",
      ),
    ],
    source: t("Источник: таблица «Каналы», 30/11–06/12", "Fonte: tabela «Canais», 30/11–06/12"),
  },
  chips: [
    {
      label: t("Сравнить с прошлой неделей", "Comparar com a semana anterior"),
      lines: [
        t(
          "Неделей раньше в Блуменау было 7 лидов и 2 заказа, CAC R$ 130. Сейчас 9 лидов, 3 заказа, CAC R$ 100.",
          "Na semana anterior, Blumenau teve 7 leads e 2 pedidos, CAC R$ 130. Agora são 9 leads, 3 pedidos, CAC R$ 100.",
        ),
      ],
      source: t("Источник: каналы, две последние недели", "Fonte: canais, últimas duas semanas"),
    },
    {
      label: t("Задача для таргетолога", "Tarefa para o gestor de tráfego"),
      lines: [
        t(
          "Черновик: «Google Ads, Блуменау: проверить поисковые запросы за 30/11–06/12, добавить минус-слова, отчёт до 11/12». Отправлю только после вашего подтверждения.",
          "Rascunho: «Google Ads, Blumenau: revisar os termos de pesquisa de 30/11–06/12, incluir palavras negativas, relatório até 11/12». Só envio depois da sua confirmação.",
        ),
      ],
    },
  ],
};

const metrics: ChatScript = {
  intro: {
    question: t("Почему вырос CAC в Meta и что делать?", "Por que o CAC no Meta subiu e o que fazer?"),
    lines: [
      t(
        "Цена диалога в Meta R$ 26 против нормы R$ 18: в декабре реклама дорожает перед Natal. Из 7 заявок Meta согласованы 2, оплачены 2 — CAC R$ 210 при лимите R$ 150.",
        "O custo por conversa no Meta é R$ 26 contra R$ 18 normais: em dezembro os anúncios encarecem antes do Natal. Dos 7 pedidos do Meta, 2 foram aprovados e 2 pagos — CAC R$ 210 com limite de R$ 150.",
      ),
      t(
        "Бюджет до 14/12 не поднимать. Сравнить креатив IG03 с IG01 по цене согласованной сметы и решить в пятницу.",
        "Não aumentar o orçamento até 14/12. Comparar o criativo IG03 com o IG01 pelo custo por orçamento aprovado e decidir na sexta.",
      ),
    ],
    source: t("Источник: Meta Ads и заказы, 01–07/12", "Fonte: Meta Ads e pedidos, 01–07/12"),
  },
  chips: [
    {
      label: t("Что делать с ботом в Direct", "O que fazer com o bot do Direct"),
      lines: [
        t(
          "6 из 9 диалогов оборвались на просьбе прислать фото. Предлагаю эксперимент: фото по желанию, ждём 50% доведённых до WhatsApp, контроль — заявка → смета не ниже 25%.",
          "6 de 9 conversas pararam no pedido de foto. Sugiro um experimento: foto opcional, esperamos 50% levados ao WhatsApp, controle — pedido → orçamento não abaixo de 25%.",
        ),
      ],
      source: t("Источник: ManyChat, 01–07/12", "Fonte: ManyChat, 01–07/12"),
    },
    {
      label: t("Сравнить с прошлой неделей", "Comparar com a semana anterior"),
      lines: [
        t(
          "Заявка → смета выросла с 29% до 36%. Диалогов столько же, заявок на 3 больше, CAC смешанный R$ 128.",
          "Pedido → orçamento subiu de 29% para 36%. O mesmo número de conversas, 3 pedidos a mais, CAC geral R$ 128.",
        ),
      ],
      source: t("Источник: воронка, две последние недели", "Fonte: funil, últimas duas semanas"),
    },
  ],
};

/** Settings → «ИИ и уведомления» (mockup Settings): AI spend from `aiSpend`. */
const settings: ChatScript = {
  intro: {
    question: t("Сколько мы потратили на ИИ в этом месяце?", "Quanto gastamos com IA neste mês?"),
    lines: [
      t(
        "С 01/12 — R$ 14,20: отчёты Claude R$ 9,80, чаты на DeepSeek R$ 4,40.",
        "Desde 01/12 — R$ 14,20: relatórios no Claude R$ 9,80, chats no DeepSeek R$ 4,40.",
      ),
      t(
        "Дневной лимит R$ 10 ни разу не был достигнут. Самый дорогой день — пятница, недельный отчёт.",
        "O limite diário de R$ 10 nunca foi atingido. O dia mais caro é a sexta, com o relatório semanal.",
      ),
    ],
    source: t("Источник: учёт расхода ИИ, 01–07/12", "Fonte: registro de gastos com IA, 01–07/12"),
  },
  chips: [
    {
      label: t("Расход по людям", "Gasto por pessoa"),
      lines: [
        t(
          "Iurii — R$ 12,90 (отчёты R$ 9,80 и чат R$ 3,10), Мастер 1 — R$ 1,30 (чат и фильтр вопросов). Всего R$ 14,20.",
          "Iurii — R$ 12,90 (relatórios R$ 9,80 e chat R$ 3,10), Mestre — R$ 1,30 (chat e filtro de perguntas). Total R$ 14,20.",
        ),
      ],
      source: t("Источник: учёт расхода ИИ, 01–07/12", "Fonte: registro de gastos com IA, 01–07/12"),
    },
    {
      label: t("Отказы фильтра у мастеров", "Recusas do filtro dos montadores"),
      lines: [
        t(
          "Фильтр не пропустил 6 вопросов мастера из 41: про цены других клиентов и не про работу. На отказ основная модель не вызывается.",
          "O filtro barrou 6 de 41 perguntas do montador: sobre preços de outros clientes e fora do trabalho. Na recusa o modelo principal não é chamado.",
        ),
      ],
      source: t("Источник: чат мастера, 01–07/12", "Fonte: chat do montador, 01–07/12"),
    },
    {
      label: t("Проверить все подключения", "Testar todas as conexões"),
      lines: [
        t(
          "Все три подключения отвечают: DeepSeek Flash 420 мс, DeepSeek Pro 610 мс, Claude 880 мс.",
          "As três conexões respondem: DeepSeek Flash 420 ms, DeepSeek Pro 610 ms, Claude 880 ms.",
        ),
      ],
      source: t("Источник: последняя проверка, 07/12 17:40", "Fonte: último teste, 07/12 17:40"),
    },
  ],
};

const fallback: ChatScript = {
  intro: {
    question: t("Что важно на этом экране?", "O que importa nesta tela?"),
    lines: [
      t(
        "Этот раздел ещё в работе. Главное сейчас: 7 из 25 оплаченных заказов и 4 из 15 отзывов.",
        "Esta seção ainda está em construção. O principal agora: 7 de 25 pedidos pagos e 4 de 15 avaliações.",
      ),
    ],
    source: t("Источник: цели спринта", "Fonte: metas do sprint"),
  },
  chips: [
    {
      label: t("Что сделать сегодня", "O que fazer hoje"),
      lines: [
        t(
          "Ответить на 3 новые заявки и попросить отзыв у Beatriz после оплаты.",
          "Responder 3 novos pedidos e pedir avaliação à Beatriz depois do pagamento.",
        ),
      ],
    },
  ],
};

/** Reports (S-21): answers come from src/demo/journal.ts and src/demo/backups.ts. */
const reports: ChatScript = {
  intro: {
    question: t("Кто сегодня менял сметы?", "Quem mexeu em orçamentos hoje?"),
    lines: [
      t(
        "Сегодня одна смета: в 17:20 Iurii подготовил смету для Patrícia на R$ 530, это ниже цели R$ 750.",
        "Hoje houve um orçamento: às 17:20 Iurii preparou o orçamento da Patrícia de R$ 530, abaixo da meta de R$ 750.",
      ),
      t("Других правок смет за день нет.", "Não houve outras alterações de orçamentos no dia."),
    ],
    source: t("Источник: журнал действий, 07/12", "Fonte: histórico de ações, 07/12"),
  },
  chips: [
    {
      label: t("Действия мастера за неделю", "Ações do instalador na semana"),
      lines: [
        t(
          "Неделя началась сегодня: Мастер 1 закончил 2 монтажа и начал третий. #0147 с 09:02 до 11:12, Pix R$ 980 пришёл в 11:15. #0148 с 14:05 до 16:02, Pix ещё ждём. #0149 в работе с 16:41.",
          "A semana começou hoje: o instalador concluiu 2 instalações e começou a terceira. #0147 das 09:02 às 11:12, Pix de R$ 980 às 11:15. #0148 das 14:05 às 16:02, Pix ainda pendente. #0149 em andamento desde 16:41.",
        ),
      ],
      source: t("Источник: журнал действий, 07/12", "Fonte: histórico de ações, 07/12"),
    },
    {
      label: t("Входы с новых устройств", "Entradas de novos dispositivos"),
      lines: [
        t(
          "Один вход: Iurii в 08:14 с iPhone, новое устройство, с кодом второго фактора. Если это были не вы, смените пароль и выйдите на других устройствах.",
          "Uma entrada: Iurii às 08:14 pelo iPhone, novo dispositivo, com código do segundo fator. Se não foi você, troque a senha e saia dos outros dispositivos.",
        ),
      ],
    },
    {
      label: t("Ошибки за сутки", "Erros nas últimas 24 h"),
      lines: [
        t(
          "Ошибок нет: все записи с результатом OK. Копия в 03:00 прошла проверку, отставание непрерывной записи 2 мин.",
          "Nenhum erro: todos os registros com resultado OK. O backup das 03:00 passou na verificação e o atraso da gravação contínua é de 2 min.",
        ),
      ],
    },
  ],
};

/**
 * Contractor panel (S-25): only the contractor's own campaigns
 * (src/demo/marketing.ts, `contractor-ads`), no client names and no company
 * totals (docs/PLANNER_DEV.md §4, docs/BACKEND.md §3 invariant 6).
 */
const partnerPanel: ChatScript = {
  intro: {
    question: t("Как мои кампании сработали за неделю?", "Como foram minhas campanhas na semana?"),
    lines: [
      t(
        "За 30/11–06/12 ваши кампании потратили R$ 600 и дали 10 лидов, 2 сметы и 2 заказа на R$ 1.960. CAC R$ 300, ROAS 3,3.",
        "Em 30/11–06/12 suas campanhas gastaram R$ 600 e trouxeram 10 leads, 2 orçamentos e 2 pedidos de R$ 1.960. CAC R$ 300, ROAS 3,3.",
      ),
      t(
        "Лучше всех IG03 в Блуменау: R$ 120, 3 лида, 1 заказ, ROAS 8,2.",
        "O melhor foi o IG03 em Blumenau: R$ 120, 3 leads, 1 pedido, ROAS 8,2.",
      ),
    ],
    source: t("Источник: ваши кампании, 30/11–06/12", "Fonte: suas campanhas, 30/11–06/12"),
  },
  chips: [
    {
      label: t("Где теряются лиды", "Onde os leads se perdem"),
      lines: [
        t(
          "Из 10 лидов до сметы дошли 2. Обе сметы стали заказами, так что главный разрыв между лидом и сметой.",
          "Dos 10 leads, 2 chegaram ao orçamento. Os dois orçamentos viraram pedidos, então a maior perda está entre o lead e o orçamento.",
        ),
      ],
      source: t("Источник: ваши кампании, 30/11–06/12", "Fonte: suas campanhas, 30/11–06/12"),
    },
    {
      label: t("Что с GA02", "O que houve com o GA02"),
      lines: [
        t(
          "GA02 в Балнеариу-Камбориу потратил R$ 60 и не дал лидов, сейчас на паузе. Перед запуском проверьте ключевые слова, это ваша задача на неделю.",
          "O GA02 em Balneário Camboriú gastou R$ 60 sem leads e está pausado. Antes de reativar, revise as palavras-chave: é sua tarefa da semana.",
        ),
      ],
    },
  ],
};

/**
 * Content contractor (A-34b): only the posts they made (src/demo/social.ts,
 * `authorId: "contractor-content"`), no client names, followers or company
 * figures.
 */
const contentPanel: ChatScript = {
  intro: {
    question: t("Как работают мои публикации?", "Como estão minhas publicações?"),
    lines: [
      t(
        "Опубликован 1 ваш пост: Shorts с ТВ на стене на YouTube, 1.340 просмотров и 41 лайк. Дальше запланированы 3 поста и 1 черновик.",
        "Você tem 1 post publicado: o Shorts da TV na parede no YouTube, 1.340 visualizações e 41 curtidas. Em seguida vêm 3 posts agendados e 1 rascunho.",
      ),
      t(
        "Ближайший выход 09/12 в 18:30: таймлапс монтажа в Instagram и Facebook.",
        "A próxima publicação é em 09/12 às 18:30: o timelapse da instalação no Instagram e no Facebook.",
      ),
    ],
    source: t("Источник: ваши публикации, ноябрь–декабрь", "Fonte: suas publicações, novembro–dezembro"),
  },
  chips: [
    {
      label: t("Что с TikTok", "O que houve com o TikTok"),
      lines: [
        t(
          "Черновик таймлапса для TikTok на 11/12 выйдет приватным, пока приложение не пройдёт аудит TikTok.",
          "O rascunho do timelapse para o TikTok em 11/12 sai privado até o app passar na auditoria do TikTok.",
        ),
      ],
    },
  ],
};

const scripts: Partial<Record<ShellPage, ChatScript>> = {
  goals,
  orders,
  finance,
  marketing,
  metrics,
  reports,
  "partner-panel": partnerPanel,
  settings,
};

/**
 * A contractor whose work is unknown: no figures at all, so a missing `work`
 * never shows one contractor another contractor's numbers.
 */
const contractorNoWork: ChatScript = {
  intro: {
    question: t("Что важно на этом экране?", "O que importa nesta tela?"),
    lines: [
      t(
        "Здесь пока нет ваших данных: владелец ещё не указал, какую работу вы делаете.",
        "Ainda não há dados seus aqui: o dono ainda não indicou qual trabalho você faz.",
      ),
    ],
  },
  chips: [],
};

/**
 * The script for a page. A contractor gets their own work on every page they
 * open (panel, Social, Goals): own campaigns, or own posts for a content
 * contractor. The other scripts quote company totals and client names that the
 * contractor may not see (docs/PLANNER_DEV.md §4). `work` has no ads default:
 * a contractor with no known work gets no figures.
 */
export function chatScriptFor(
  page: ShellPage,
  role: Role = "owner",
  work: readonly ContractorWork[] = [],
): ChatScript {
  if (role === "contractor") {
    if (work.includes("ads")) return partnerPanel;
    if (work.includes("content")) return contentPanel;
    return contractorNoWork;
  }
  return scripts[page] ?? fallback;
}

/** Answer to a "Discuss with AI" action on a number or row. */
export const discussAnswer: ChatAnswer = {
  lines: [
    t(
      "В прототипе я показываю готовый ответ. В рабочей версии разберу это число: откуда оно, как менялось и что с ним сделать.",
      "No protótipo mostro uma resposta pronta. Na versão real vou analisar este número: de onde vem, como mudou e o que fazer.",
    ),
  ],
};
