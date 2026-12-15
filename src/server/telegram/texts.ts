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
  | "testMessage";

const TEXTS: Record<BotLocale, Record<BotTextKey, string>> = {
  ru: {
    linkedUser: "Готово: Telegram подключён к панели Casa Prumo. Уведомления будут приходить сюда.",
    linkedGroup:
      "Готово: эта группа подключена к панели Casa Prumo. Уведомления команды будут приходить сюда.",
    linkInvalid:
      "Ссылка недействительна или устарела. Откройте новую в панели: Настройки → ИИ и уведомления → Telegram.",
    startWithoutCode:
      "Это бот уведомлений Casa Prumo. Чтобы подключиться, откройте ссылку из панели: Настройки → ИИ и уведомления → Telegram.",
    privateChatOnly: "Эту ссылку нужно открыть в личном чате с ботом.",
    groupChatOnly: "Эта ссылка нужна, чтобы добавить бота в группу команды.",
    testMessage: "Casa Prumo: тестовое сообщение. Уведомления работают.",
  },
  "pt-BR": {
    linkedUser: "Pronto: seu Telegram está conectado ao painel Casa Prumo. As notificações chegarão aqui.",
    linkedGroup:
      "Pronto: este grupo está conectado ao painel Casa Prumo. As notificações da equipe chegarão aqui.",
    linkInvalid:
      "Link inválido ou expirado. Gere um novo no painel: Configurações → IA e notificações → Telegram.",
    startWithoutCode:
      "Este é o bot de notificações da Casa Prumo. Para conectar, abra o link do painel: Configurações → IA e notificações → Telegram.",
    privateChatOnly: "Abra este link no chat privado com o bot.",
    groupChatOnly: "Este link serve para adicionar o bot ao grupo da equipe.",
    testMessage: "Casa Prumo: mensagem de teste. As notificações estão funcionando.",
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
