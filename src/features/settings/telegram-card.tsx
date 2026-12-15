"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { people } from "@/demo/company";
import type { RecipientStatus, TelegramBot, TelegramRecipient } from "@/demo/settings";
import type { Role } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { cn } from "@/lib/utils";
import type { TelegramCardData } from "@/server/settings/telegram";
import { isBotToken, maskedLast4, recipientLink, requestLink, saveBotToken } from "./logic";
import {
  createTelegramLinkAction,
  saveTelegramTokenAction,
  testTelegramAction,
  type TelegramFailure,
} from "./telegram-actions";

const statusTone: Record<RecipientStatus, string> = {
  linked: "text-success",
  linkSent: "text-[#8A5200]",
  notLinked: "text-muted-foreground",
};

/** One-time link code for the demo; with the database the server issues a random one. */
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

interface ViewRow {
  key: string;
  kind: "person" | "group";
  /** Shown name: the person (with «владелец») or «Группа команды». */
  name: string;
  status: RecipientStatus;
}

interface ViewProps {
  savedLast4: string | null;
  status: { text: string; ok: boolean };
  rows: readonly ViewRow[];
  testDisabled: boolean;
  busy: boolean;
  /** Stores a token that looks like one; true once it is saved. */
  onSaveToken: (token: string) => Promise<boolean> | boolean;
  /** The link for the row, issued or reused; null when none could be made. */
  onLink: (key: string) => Promise<string | null> | string | null;
  onTest: () => void;
}

/**
 * «Telegram-бот» (mockup Settings, docs/BACKEND.md §16.2). The token field is
 * write-only like the AI keys: what is typed leaves the form once saved.
 */
function TelegramCardView({
  savedLast4,
  status,
  rows,
  testDisabled,
  busy,
  onSaveToken,
  onLink,
  onTest,
}: ViewProps) {
  const t = useTranslations("settings.telegram");
  const [token, setToken] = useState("");
  const [error, setError] = useState(false);
  const saved = maskedLast4(savedLast4);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isBotToken(token)) {
      setError(true);
      return;
    }
    if (await onSaveToken(token.trim())) setToken("");
  };

  const shareLink = async (r: ViewRow) => {
    const link = await onLink(r.key);
    if (!link) return;
    toast((await copy(link)) ? t("linkCopied", { link }) : t("linkShown", { link }));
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
          className={cn("font-semibold", status.ok ? "text-success" : "text-muted-foreground")}
          data-testid="bot-status"
        >
          {status.text}
        </span>

        <CardLabel>{t("recipients")}</CardLabel>
        <ul data-testid="telegram-recipients">
          {rows.map((r) => (
            <li key={r.key} className="flex items-center justify-between gap-2 border-t border-border py-2">
              <span>
                <b className="font-semibold">{r.name}</b>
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
                  disabled={busy}
                  onClick={() => shareLink(r)}
                  aria-label={
                    r.status === "linkSent"
                      ? t("copyLinkFor", { name: r.name })
                      : t("linkFor", { name: r.name })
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
            disabled={testDisabled || busy}
            onClick={onTest}
          >
            {t("test")}
          </Button>
          <Button type="submit" className="min-h-11" disabled={token.trim() === "" || busy}>
            {t("save")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("note")}</p>
      </form>
    </Card>
  );
}

interface DemoProps {
  role: Role;
  bot: TelegramBot;
  onBot: (bot: TelegramBot) => void;
  recipients: readonly TelegramRecipient[];
  onRecipients: (recipients: readonly TelegramRecipient[]) => void;
}

/** The prototype card on the demo data: linking, the test message and the bot are simulated. */
export function TelegramCard({ role, bot, onBot, recipients, onRecipients }: DemoProps) {
  const t = useTranslations("settings.telegram");
  const locale = useLocale() as Locale;

  const recipientName = (r: TelegramRecipient) => {
    if (r.kind === "group") return t("group");
    const person = people.find((p) => p.id === r.personId);
    const name = person?.displayName[locale] ?? "";
    return person?.role === "owner" ? t("ownerName", { name }) : name;
  };

  return (
    <TelegramCardView
      savedLast4={bot.tokenLast4}
      status={{
        text: bot.status === "connected" ? t("connected", { bot: `@${bot.username}` }) : t("notConnected"),
        ok: bot.status === "connected",
      }}
      rows={recipients.map((r) => ({ key: r.id, kind: r.kind, name: recipientName(r), status: r.status }))}
      testDisabled={bot.status !== "connected"}
      busy={false}
      onSaveToken={(token) => {
        const next = saveBotToken(role, bot, token);
        onBot(next);
        toast(t("saved", { last4: maskedLast4(next.tokenLast4) ?? "" }));
        return true;
      }}
      onLink={(key) => {
        let target = recipients.find((r) => r.id === key);
        if (!target) return null;
        if (target.status === "notLinked") {
          const next = requestLink(role, recipients, key, newLinkCode());
          onRecipients(next);
          target = next.find((x) => x.id === key) ?? target;
        }
        return recipientLink(bot, target);
      }}
      onTest={() => toast(t("testSent"))}
    />
  );
}

/**
 * The card on the database (B-06c): the owner's real bot through the B-30
 * service. Without a token the mock answers and nothing is sent; a link is
 * shown once and kept on this page until it is used or the page reloads.
 */
export function ServerTelegramCard({ initial }: { initial: TelegramCardData }) {
  const t = useTranslations("settings.telegram");
  const [card, setCard] = useState(initial);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const failed = (status: TelegramFailure) => toast.error(t(`failed.${status}`));

  const status = (): { text: string; ok: boolean } => {
    if (card.source === "mock") return { text: t("mock"), ok: false };
    if (card.source === "env") return { text: t("envToken"), ok: true };
    if (card.status === "ok" && card.botUsername)
      return { text: t("connected", { bot: `@${card.botUsername}` }), ok: true };
    if (card.status === "error") return { text: t("testError"), ok: false };
    return { text: t("untested"), ok: false };
  };

  const rows: ViewRow[] = card.rows.map((r) => ({
    key: r.key,
    kind: r.kind,
    name:
      r.kind === "group" ? t("group") : r.isOwner ? t("ownerName", { name: r.name ?? "" }) : (r.name ?? ""),
    status: r.linked ? "linked" : links[r.key] ? "linkSent" : "notLinked",
  }));

  const busyWhile = async <T,>(run: () => Promise<T>): Promise<T> => {
    setBusy(true);
    try {
      return await run();
    } finally {
      setBusy(false);
    }
  };

  return (
    <TelegramCardView
      savedLast4={card.tokenLast4}
      status={status()}
      rows={rows}
      testDisabled={false}
      busy={busy}
      onSaveToken={(token) =>
        busyWhile(async () => {
          const result = await saveTelegramTokenAction(token).catch(() => ({ status: "error" as const }));
          if (result.status !== "ok") {
            failed(result.status);
            return false;
          }
          setCard(result.card);
          toast(t("saved", { last4: maskedLast4(result.card.tokenLast4) ?? "" }));
          return true;
        })
      }
      onLink={(key) => {
        if (links[key]) return links[key];
        return busyWhile(async () => {
          const input = key === "group" ? { kind: "group" as const } : { kind: "user" as const, userId: key };
          const result = await createTelegramLinkAction(input).catch(() => ({ status: "error" as const }));
          if (result.status !== "ok") {
            failed(result.status);
            return null;
          }
          setCard(result.card);
          setLinks((l) => ({ ...l, [key]: result.url }));
          return result.url;
        });
      }}
      onTest={() =>
        busyWhile(async () => {
          const result = await testTelegramAction().catch(() => ({ status: "error" as const }));
          if (result.status !== "ok") return failed(result.status);
          setCard(result.card);
          if (!result.connected) return toast.error(t("testFailed"));
          if (result.card.source === "mock") return toast(t("testMock"));
          const bot = `@${result.botUsername}`;
          toast(
            result.total === 0
              ? t("testNobody", { bot })
              : t("testDone", { bot, delivered: result.delivered, total: result.total }),
          );
        })
      }
    />
  );
}
