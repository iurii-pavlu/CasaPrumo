import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import { HtmlLang } from "./html-lang";

/** Reads the locale for this request (cookie or surface default) and provides messages. */
export async function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, messages] = await Promise.all([getLocale(), getMessages()]);
  return (
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="America/Sao_Paulo">
      <HtmlLang locale={locale} />
      {children}
    </NextIntlClientProvider>
  );
}
