/**
 * What the bot writes to the team (B-30), in Russian and Brazilian
 * Portuguese. Bot messages are not screen text, and the worker reads them in
 * plain Node, so they live here and not in the next-intl catalogs. Plain
 * text, no formatting (see types.ts).
 */
export type BotLocale = "ru" | "pt-BR";

export type BotTextKey =
  | "linkedUser"
  | "linkedGroup"
  | "linkInvalid"
  | "startWithoutCode"
  | "privateChatOnly"
  | "groupChatOnly"
  | "testMessage"
  | "alreadyLinked"
  | "notificationsOnly"
  | "notAllowed";

const TEXTS: Record<BotLocale, Record<BotTextKey, string>> = {
  ru: {
    linkedUser: "Готово: Telegram подключён к панели Casa Prumo. Уведомления будут приходить сюда.",
    linkedGroup:
      "Готово: эта группа подключена к панели Casa Prumo. Уведомления команды будут приходить сюда.",
    linkInvalid: "Ссылка недействительна или устарела. Новую ссылку выдаёт владелец.",
    startWithoutCode: "Это закрытый бот. Доступ выдаёт владелец.",
    privateChatOnly: "Эту ссылку нужно открыть в личном чате с ботом.",
    groupChatOnly: "Эта ссылка нужна, чтобы добавить бота в группу команды.",
    testMessage: "Casa Prumo: тестовое сообщение. Уведомления работают.",
    alreadyLinked: "Этот чат уже подключён к панели Casa Prumo. Уведомления приходят сюда.",
    notificationsOnly:
      "Пока я только присылаю уведомления панели Casa Prumo. Отвечать на сообщения научусь позже.",
    notAllowed: "Это закрытый бот. Доступ выдаёт владелец.",
  },
  "pt-BR": {
    linkedUser: "Pronto: seu Telegram está conectado ao painel Casa Prumo. As notificações chegarão aqui.",
    linkedGroup:
      "Pronto: este grupo está conectado ao painel Casa Prumo. As notificações da equipe chegarão aqui.",
    linkInvalid: "Link inválido ou expirado. Um novo link é dado pelo proprietário.",
    startWithoutCode: "Este é um bot fechado. O acesso é dado pelo proprietário.",
    privateChatOnly: "Abra este link no chat privado com o bot.",
    groupChatOnly: "Este link serve para adicionar o bot ao grupo da equipe.",
    testMessage: "Casa Prumo: mensagem de teste. As notificações estão funcionando.",
    alreadyLinked: "Este chat já está conectado ao painel Casa Prumo. As notificações chegam aqui.",
    notificationsOnly:
      "Por enquanto eu só envio as notificações do painel Casa Prumo. Responder a mensagens virá depois.",
    notAllowed: "Este é um bot fechado. O acesso é dado pelo proprietário.",
  },
};

export function botText(locale: BotLocale, key: BotTextKey): string {
  return TEXTS[locale][key];
}

/** Telegram's app language → ours: Russian for "ru…", Portuguese otherwise (the team in Brazil). */
export function localeFromTelegram(languageCode: string | null | undefined): BotLocale {
  return languageCode?.toLowerCase().startsWith("ru") ? "ru" : "pt-BR";
}

/** Exported for the test that keeps both languages complete. */
export const BOT_TEXTS = TEXTS;
