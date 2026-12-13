"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { people } from "@/demo/company";
import type { TelegramBot, TelegramRecipient } from "@/demo/settings";
import type { Role } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { cn } from "@/lib/utils";
import { isBotToken, maskedLast4, recipientLink, requestLink, saveBotToken } from "./logic";

interface Props {
  role: Role;
  bot: TelegramBot;
  onBot: (bot: TelegramBot) => void;
  recipients: readonly TelegramRecipient[];
  onRecipients: (recipients: readonly TelegramRecipient[]) => void;
}

const statusTone: Record<TelegramRecipient["status"], string> = {
  linked: "text-success",
  linkSent: "text-[#8A5200]",
  notLinked: "text-muted-foreground",
};

/** One-time link code for the demo; Phase B issues a random one on the server. */
function newLinkCode(): string {
  return `demo${Date.now().toString(36).slice(-6)}`;
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * «Telegram-бот» (mockup Settings, docs/BACKEND.md §16.2). The token field is
 * write-only like the AI keys. Linking, the test message and the bot itself
 * are simulated: nothing is sent from the prototype.
 */
export function TelegramCard({ role, bot, onBot, recipients, onRecipients }: Props) {
  const t = useTranslations("settings.telegram");
  const locale = useLocale() as Locale;
  const [token, setToken] = useState("");
  const [error, setError] = useState(false);
  const saved = maskedLast4(bot.tokenLast4);

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isBotToken(token)) {
      setError(true);
      return;
    }
    const next = saveBotToken(role, bot, token);
    // Write-only: the typed token leaves the form state once saved.
    setToken("");
    onBot(next);
    toast(t("saved", { last4: maskedLast4(next.tokenLast4) ?? "" }));
  };

  const shareLink = async (r: TelegramRecipient) => {
    let target = r;
    if (r.status === "notLinked") {
      const next = requestLink(role, recipients, r.id, newLinkCode());
      onRecipients(next);
      target = next.find((x) => x.id === r.id) ?? r;
    }
    const link = recipientLink(bot, target);
    if (!link) return;
    toast((await copy(link)) ? t("linkCopied", { link }) : t("linkShown", { link }));
  };

  const recipientName = (r: TelegramRecipient) => {
    if (r.kind === "group") return t("group");
    const person = people.find((p) => p.id === r.personId);
    const name = person?.displayName[locale] ?? "";
    return person?.role === "owner" ? t("ownerName", { name }) : name;
  };

  return (
    <Card className="gap-3 p-4 text-[13px]" data-testid="telegram-card">
      <h2 className="text-[17px] font-bold">{t("title")}</h2>
      <form className="flex flex-col gap-3" onSubmit={save} noValidate>
        <label className="flex flex-col gap-1.5 text-[12.5px] font-semibold text-ink-soft">
          {t("token")}
          <input
            type="password"
            name="telegram-bot-token"
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
              setError(false);
            }}
            placeholder={saved ? t("tokenSaved", { last4: saved }) : t("tokenEmpty")}
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={error || undefined}
            aria-describedby={error ? "bot-token-error" : undefined}
            className="min-h-11 w-full rounded-md border border-input bg-card px-2.5 text-base text-ink aria-invalid:border-destructive md:text-[13.5px]"
          />
          {error && (
            <span id="bot-token-error" className="font-normal text-destructive">
              {t("tokenInvalid")}
            </span>
          )}
        </label>
        <span
          className={cn(
            "font-semibold",
            bot.status === "connected" ? "text-success" : "text-muted-foreground",
          )}
          data-testid="bot-status"
        >
          {bot.status === "connected" ? t("connected", { bot: `@${bot.username}` }) : t("notConnected")}
        </span>

        <CardLabel>{t("recipients")}</CardLabel>
        <ul data-testid="telegram-recipients">
          {recipients.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2 border-t border-border py-2">
              <span>
                <b className="font-semibold">{recipientName(r)}</b>
                <br />
                <span className={cn("text-xs", statusTone[r.status])}>
                  {t(
                    `statuses.${r.status === "notLinked" && r.kind === "group" ? "notLinkedGroup" : r.status}`,
                  )}
                </span>
              </span>
              {r.status !== "linked" && (
                <Button
                  type="button"
                  variant="link"
                  className="min-h-11 px-0 text-[12.5px] font-semibold"
                  onClick={() => shareLink(r)}
                  aria-label={
                    r.status === "linkSent"
                      ? t("copyLinkFor", { name: recipientName(r) })
                      : t("linkFor", { name: recipientName(r) })
                  }
                >
                  {r.status === "linkSent" ? t("copyLink") : t("link")}
                </Button>
              )}
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={bot.status !== "connected"}
            onClick={() => toast(t("testSent"))}
          >
            {t("test")}
          </Button>
          <Button type="submit" className="min-h-11" disabled={token.trim() === ""}>
            {t("save")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("note")}</p>
      </form>
    </Card>
  );
}
