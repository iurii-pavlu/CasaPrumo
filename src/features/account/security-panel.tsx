"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Laptop, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { ConfirmDialog } from "@/features/settings/confirm-dialog";
import type { Locale } from "@/i18n/config";
import { formatClock, formatDayParts, localDateOf } from "@/lib/dates";
import { authInputClass } from "@/features/auth/auth-frame";
import { changePasswordAction, endOtherSessionsAction, endSessionAction } from "./actions";
import type { DeviceRow } from "./load";

const PASSWORD_MIN = 10;
const PASSWORD_MAX = 128;

/** "Пн 14/12 08:05" in São Paulo time. */
function moment(iso: string, locale: Locale): string {
  const { weekday, date } = formatDayParts(localDateOf(iso), locale);
  return `${weekday} ${date} ${formatClock(iso)}`;
}

const isPhone = (label: string) => /iPhone|iPad|Android/.test(label);

/**
 * «Безопасность входа» (B-09b, docs/BACKEND.md §7): the person's own signed-in
 * devices with remote sign-out, and a new password that signs out every other
 * device. Open to every role: the desktop shell at `/account`, the installer's
 * phone app at `/m/seguranca`.
 */
export function SecurityPanel({ demo, devices }: { demo: boolean; devices: readonly DeviceRow[] }) {
  return (
    <div className="flex flex-col gap-4" data-testid="account-security">
      <DevicesCard demo={demo} devices={devices} />
      <PasswordCard demo={demo} />
    </div>
  );
}

function DevicesCard({ demo, devices }: { demo: boolean; devices: readonly DeviceRow[] }) {
  const t = useTranslations("account.devices");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirmAll, setConfirmAll] = useState(false);
  const others = devices.filter((d) => !d.current).length;

  const report = (status: string, ended: number, device?: string) => {
    if (status === "ok") {
      toast(device ? t("signedOut", { device }) : t("allSignedOut", { count: ended }));
      router.refresh();
    } else if (status === "demo") toast(t("demo"));
    else if (status === "signed_out") router.push("/login");
    else if (status === "not_found") router.refresh();
    else toast.error(t("failed"));
  };

  return (
    <Card className="gap-3 p-4" data-testid="own-devices">
      <div className="flex flex-col gap-1">
        <CardLabel>{t("label")}</CardLabel>
        <h2 className="text-base font-semibold">{t("title", { count: devices.length })}</h2>
        <p className="text-[13px] text-muted-foreground">{t("lead")}</p>
      </div>
      <ul className="flex flex-col">
        {devices.map((d) => {
          const name = d.label || t("unknown");
          const Icon = isPhone(d.label) ? Smartphone : Laptop;
          return (
            <li
              key={d.id}
              data-testid={d.current ? "device-current" : "device-other"}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border py-3"
            >
              <Icon className="size-5 shrink-0 text-ink-soft" aria-hidden="true" />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-sm font-semibold">
                  {name}
                  {d.current && (
                    <span className="ml-2 rounded-full bg-[#E6F3EC] px-2 py-0.5 text-[11px] font-semibold text-success">
                      {t("current")}
                    </span>
                  )}
                </span>
                <span className="text-[12.5px] text-muted-foreground">
                  {t("when", {
                    signedIn: moment(d.signedInAt, locale),
                    active: moment(d.lastActiveAt, locale),
                  })}
                  {d.ip && ` · IP ${d.ip}`}
                </span>
              </div>
              {!d.current && (
                <Button
                  variant="outline"
                  className="min-h-11 md:min-h-9"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const result = await endSessionAction(d.id);
                      report(result.status, result.status === "ok" ? result.ended : 0, name);
                    })
                  }
                >
                  {t("signOut")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {others > 0 && (
        <Button
          variant="outline"
          className="min-h-11 self-start md:min-h-9"
          disabled={pending}
          onClick={() => setConfirmAll(true)}
          data-testid="sign-out-others"
        >
          {t("signOutOthers")}
        </Button>
      )}
      <p className="text-[12.5px] text-muted-foreground">{demo ? t("demoNote") : t("note")}</p>
      <ConfirmDialog
        open={confirmAll}
        title={t("confirmTitle")}
        body={t("confirmBody", { count: others })}
        confirmLabel={t("signOutOthers")}
        cancelLabel={t("cancel")}
        destructive
        onCancel={() => setConfirmAll(false)}
        onConfirm={() => {
          setConfirmAll(false);
          startTransition(async () => {
            const result = await endOtherSessionsAction();
            report(result.status, result.status === "ok" ? result.ended : 0);
          });
        }}
      />
    </Card>
  );
}

type PasswordError =
  | "length"
  | "mismatch"
  | "wrongPassword"
  | "wrongCode"
  | "noCode"
  | "samePassword"
  | "rateLimited"
  | "failed";

function PasswordCard({ demo }: { demo: boolean }) {
  const t = useTranslations("account.password");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<PasswordError | null>(null);
  const current = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLInputElement>(null);
  const repeat = useRef<HTMLInputElement>(null);
  const code = useRef<HTMLInputElement>(null);
  const ids = {
    current: useId(),
    next: useId(),
    repeat: useId(),
    code: useId(),
    hint: useId(),
    error: useId(),
  };

  const clear = () => {
    for (const field of [current, next, repeat, code]) if (field.current) field.current.value = "";
  };
  // A code is good once: after any refusal a new one is typed.
  const clearCode = () => {
    if (code.current) code.current.value = "";
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const typed = current.current?.value ?? "";
    const first = next.current?.value ?? "";
    const second = repeat.current?.value ?? "";
    const oneTime = code.current?.value.trim() ?? "";
    if ([...first].length < PASSWORD_MIN || first.length > PASSWORD_MAX) return setError("length");
    if (first !== second) return setError("mismatch");
    if (!typed) return setError("wrongPassword");
    if (!oneTime) return setError("noCode");
    setError(null);
    startTransition(async () => {
      const result = await changePasswordAction({ current: typed, next: first, code: oneTime });
      if (result.status !== "ok" && result.status !== "demo") clearCode();
      if (result.status === "ok") {
        clear();
        toast.success(t("done", { count: result.ended }));
        router.refresh();
      } else if (result.status === "demo") {
        clear();
        toast(t("demo"));
      } else if (result.status === "signed_out") router.push("/login");
      else if (result.status === "weak_password") setError("length");
      else if (result.status === "wrong_password") setError("wrongPassword");
      else if (result.status === "wrong_code") setError("wrongCode");
      else if (result.status === "same_password") setError("samePassword");
      else setError(result.status === "rate_limited" ? "rateLimited" : "failed");
    });
  };

  const field = (
    id: string,
    ref: React.RefObject<HTMLInputElement | null>,
    label: string,
    auto: string,
    bad: boolean,
  ) => (
    <label htmlFor={id} className="flex flex-col gap-1.5 text-sm font-semibold">
      {label}
      <input
        id={id}
        ref={ref}
        type="password"
        autoComplete={auto}
        aria-invalid={bad}
        aria-describedby={error ? ids.error : undefined}
        className={authInputClass}
      />
    </label>
  );

  return (
    <Card className="gap-3 p-4" data-testid="own-password">
      <div className="flex flex-col gap-1">
        <CardLabel>{t("label")}</CardLabel>
        <h2 className="text-base font-semibold">{t("title")}</h2>
        <p className="text-[13px] text-muted-foreground">{t("lead", { min: PASSWORD_MIN })}</p>
      </div>
      <form method="post" onSubmit={submit} noValidate className="flex max-w-md flex-col gap-3">
        {field(ids.current, current, t("current"), "current-password", error === "wrongPassword")}
        {field(ids.next, next, t("next"), "new-password", error === "length" || error === "samePassword")}
        {field(ids.repeat, repeat, t("repeat"), "new-password", error === "mismatch")}
        <label htmlFor={ids.code} className="flex flex-col gap-1.5 text-sm font-semibold">
          {t("code")}
          <input
            id={ids.code}
            ref={code}
            type="text"
            autoComplete="one-time-code"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={32}
            aria-invalid={error === "wrongCode" || error === "noCode"}
            aria-describedby={error ? `${ids.hint} ${ids.error}` : ids.hint}
            className={authInputClass}
            data-testid="password-code"
          />
          <span id={ids.hint} className="text-[12.5px] font-normal text-muted-foreground">
            {t("codeHint")}
          </span>
        </label>
        {error && (
          <p id={ids.error} role="alert" className="text-sm text-destructive">
            {error === "length" ? t("length", { min: PASSWORD_MIN, max: PASSWORD_MAX }) : t(error)}
          </p>
        )}
        <Button type="submit" size="touch" className="self-start" disabled={pending}>
          {t("submit")}
        </Button>
      </form>
      {demo && <p className="text-[12.5px] text-muted-foreground">{t("demoNote")}</p>}
    </Card>
  );
}
