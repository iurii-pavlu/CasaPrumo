"use client";

import { useEffect, useId, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Copy, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDemoRole } from "@/components/shell/demo-role";
import { homeFor } from "@/lib/permissions";
import type { AuthMode } from "@/server/auth/config";
import {
  secondFactorStateAction,
  signOutAction,
  submitSecondFactorAction,
  type SecondFactorActionResult,
  type SecondFactorStateActionResult,
} from "./actions";
import { authInputClass } from "./auth-frame";
import { qrPath } from "./qr";

/** Only digits, at most six: what an authenticator app shows. */
export function normalizeCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

/** The QR code to scan with Google Authenticator; dark on white in every theme, as scanners need. */
function SetupQr({ uri }: { uri: string }) {
  const t = useTranslations("auth.twoFactor");
  const { size, path } = qrPath(uri);
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={t("qrLabel")}
      data-testid="totp-qr"
      shapeRendering="crispEdges"
      className="size-48 self-center rounded-xl bg-white"
    >
      <path d={path} fill="#000" />
    </svg>
  );
}

/** The setup key in groups of four, as it is typed into the app. */
function grouped(secret: string): string {
  return secret.replace(/(.{4})(?=.)/g, "$1 ");
}

type CodeError = "format" | "invalid" | "tooMany" | "expired" | "rateLimited" | "failed";

/**
 * Second step for every user (S-29, BACKEND.md §7: TOTP from an authenticator
 * app such as Google Authenticator, mandatory for all roles).
 * - Demo: static, any six digits pass and nothing is sent; shows the
 *   «Новое устройство» notice.
 * - Real (B-09): the server says whether this browser owes a code or must
 *   first connect a phone (first sign-in, or after the owner reset 2FA);
 *   after connecting, the ten backup codes are shown once.
 */
export function TwoFactorForm({ mode }: { mode: AuthMode }) {
  return mode === "demo" ? <DemoTwoFactorForm /> : <RealTwoFactor />;
}

function DemoTwoFactorForm() {
  const t = useTranslations("auth.twoFactor");
  const router = useRouter();
  const [role] = useDemoRole();
  const [code, setCode] = useState("");
  const [error, setError] = useState(false);
  const ids = { code: useId(), error: useId() };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) {
      setError(true);
      return;
    }
    setCode("");
    router.push(homeFor(role));
  };

  return (
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-4">
      <p className="text-sm text-ink-soft">{t("subtitle")}</p>
      <NewDeviceNotice />
      <CodeField
        value={code}
        error={error ? t("invalid") : null}
        ids={ids}
        onChange={(value) => {
          setCode(value);
          setError(false);
        }}
      />
      <Button type="submit" size="touch" className="w-full">
        {t("submit")}
      </Button>
      <OtherUserLink />
    </form>
  );
}

function OtherUserLink({ onClick }: { onClick?: () => void }) {
  const t = useTranslations("auth.twoFactor");
  return (
    <Link
      href="/login"
      onClick={onClick}
      className="self-center text-sm font-semibold text-ink underline-offset-4 hover:underline"
    >
      {t("otherUser")}
    </Link>
  );
}

function CodeField({
  value,
  error,
  ids,
  onChange,
}: {
  value: string;
  error: string | null;
  ids: { code: string; error: string };
  onChange: (value: string) => void;
}) {
  const t = useTranslations("auth.twoFactor");
  return (
    <>
      <label htmlFor={ids.code} className="flex flex-col gap-1.5 text-sm font-semibold">
        {t("code")}
        <input
          id={ids.code}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={value}
          onChange={(e) => onChange(normalizeCode(e.target.value))}
          aria-invalid={error !== null}
          aria-describedby={error ? ids.error : undefined}
          className={`${authInputClass} text-center text-2xl font-semibold tracking-[0.4em]`}
        />
      </label>
      {error && (
        <p id={ids.error} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

/** «Новое устройство» (S-29): a browser the person has not signed in from before (B-09b). */
function NewDeviceNotice() {
  const t = useTranslations("auth.twoFactor");
  return (
    <div
      role="note"
      className="flex gap-3 rounded-xl bg-warning-soft p-3 text-sm"
      data-testid="new-device-notice"
    >
      <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
      <div className="flex flex-col gap-0.5">
        <span className="font-semibold">{t("newDeviceTitle")}</span>
        <span>{t("newDeviceBody")}</span>
      </div>
    </div>
  );
}

function RealTwoFactor() {
  const t = useTranslations("auth.twoFactor");
  const router = useRouter();
  const [state, setState] = useState<SecondFactorStateActionResult | null>(null);
  const [backupCodes, setBackupCodes] = useState<{ codes: string[]; home: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void secondFactorStateAction().then((result) => {
      if (!alive) return;
      // No code owed here: signed out, or the 10 minutes are over. Back to the password.
      if (result.status === "none") router.replace("/login");
      else setState(result);
    });
    return () => {
      alive = false;
    };
  }, [router]);

  if (backupCodes) return <BackupCodes codes={backupCodes.codes} home={backupCodes.home} />;
  if (!state || state.status === "none")
    return (
      <p className="text-sm text-ink-soft" role="status">
        {t("loading")}
      </p>
    );
  if (state.status === "error" || state.status === "demo")
    return (
      <>
        <p role="alert" className="text-sm text-destructive">
          {t("failed")}
        </p>
        <OtherUserLink />
      </>
    );
  return (
    <RealCodeForm
      enrol={state.status === "enrol" ? state : null}
      newDevice={"newDevice" in state && state.newDevice}
      onDone={(result) => {
        const home = homeFor(result.role);
        if (result.backupCodes) setBackupCodes({ codes: result.backupCodes, home });
        else router.push(home);
      }}
    />
  );
}

function RealCodeForm({
  enrol,
  newDevice,
  onDone,
}: {
  enrol: { secret: string; uri: string; account: string } | null;
  newDevice: boolean;
  onDone: (result: Extract<SecondFactorActionResult, { status: "ok" }>) => void;
}) {
  const t = useTranslations("auth.twoFactor");
  const router = useRouter();
  const [code, setCode] = useState("");
  const [useBackup, setUseBackup] = useState(false);
  const [error, setError] = useState<{ kind: CodeError; left?: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();
  const ids = { code: useId(), backup: useId(), error: useId() };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const typed = code.trim();
    if (useBackup ? typed.replace(/[\s-]/g, "").length !== 10 : typed.length !== 6) {
      setError({ kind: "format" });
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await submitSecondFactorAction({ code: typed });
      setCode("");
      if (result.status === "ok") return onDone(result);
      if (result.status === "invalid") return setError({ kind: "invalid", left: result.attemptsLeft });
      if (result.status === "too_many") return setError({ kind: "tooMany" });
      if (result.status === "expired") return setError({ kind: "expired" });
      setError({ kind: result.status === "rate_limited" ? "rateLimited" : "failed" });
    });
  };

  const message = error
    ? error.kind === "format"
      ? t(useBackup ? "backupFormat" : "invalid")
      : error.kind === "invalid"
        ? t("wrongCode", { left: error.left ?? 0 })
        : t(error.kind)
    : null;
  const finished = error?.kind === "tooMany" || error?.kind === "expired";

  return (
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-4">
      {newDevice && <NewDeviceNotice />}
      {enrol ? (
        <div className="flex flex-col gap-3 text-sm" data-testid="totp-enrol">
          <p className="font-semibold">{t("enrolTitle")}</p>
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-ink-soft">
            <li>{t("enrolStep1")}</li>
            <li>{t("enrolStep2")}</li>
          </ol>
          <SetupQr uri={enrol.uri} />
          <a
            href={enrol.uri}
            className="inline-flex min-h-12 items-center justify-center rounded-xl border border-border-strong px-4 font-semibold"
          >
            {t("openInApp")}
          </a>
          <div className="flex flex-col gap-1.5">
            <span className="font-semibold">{t("keyLabel")}</span>
            <div className="flex items-center gap-2">
              <code
                className="flex-1 rounded-xl bg-muted px-3 py-2.5 font-mono text-sm break-all"
                data-testid="totp-secret"
                translate="no"
              >
                {grouped(enrol.secret)}
              </code>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={copied ? t("copied") : t("copyKey")}
                onClick={() => {
                  void navigator.clipboard?.writeText(enrol.secret).then(() => setCopied(true));
                }}
              >
                <Copy className="size-4" aria-hidden="true" />
              </Button>
            </div>
            <span className="text-xs text-muted-foreground">{t("keyHint", { account: enrol.account })}</span>
          </div>
          <p className="text-ink-soft">{t("enrolStep3")}</p>
        </div>
      ) : (
        <p className="text-sm text-ink-soft">{t(useBackup ? "backupSubtitle" : "subtitle")}</p>
      )}
      {useBackup ? (
        <>
          <label htmlFor={ids.backup} className="flex flex-col gap-1.5 text-sm font-semibold">
            {t("backupLabel")}
            <input
              id={ids.backup}
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={16}
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
                setError(null);
              }}
              aria-invalid={error !== null}
              aria-describedby={error ? ids.error : undefined}
              className={`${authInputClass} text-center font-mono text-xl tracking-[0.2em]`}
            />
          </label>
          {message && (
            <p id={ids.error} role="alert" className="text-sm text-destructive">
              {message}
            </p>
          )}
        </>
      ) : (
        <CodeField
          value={code}
          error={message}
          ids={{ code: ids.code, error: ids.error }}
          onChange={(value) => {
            setCode(value);
            setError(null);
          }}
        />
      )}
      {finished ? (
        <Button type="button" size="touch" className="w-full" onClick={() => router.replace("/login")}>
          {t("backToLogin")}
        </Button>
      ) : (
        <Button type="submit" size="touch" className="w-full" disabled={pending}>
          {enrol ? t("enrolSubmit") : t("submit")}
        </Button>
      )}
      {!enrol && !finished && (
        <button
          type="button"
          className="self-center text-sm font-semibold text-ink underline-offset-4 hover:underline"
          onClick={() => {
            setUseBackup(!useBackup);
            setCode("");
            setError(null);
          }}
        >
          {t(useBackup ? "useApp" : "useBackup")}
        </button>
      )}
      <OtherUserLink onClick={() => void signOutAction()} />
    </form>
  );
}

/** The ten backup codes, shown once after connecting the phone. */
function BackupCodes({ codes, home }: { codes: string[]; home: string }) {
  const t = useTranslations("auth.twoFactor");
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="font-semibold">{t("backupTitle")}</p>
      <p className="text-ink-soft">{t("backupBody")}</p>
      <ul
        className="grid grid-cols-2 gap-2 rounded-xl bg-muted p-3 font-mono text-base"
        data-testid="backup-codes"
        translate="no"
      >
        {codes.map((code) => (
          <li key={code} className="text-center">
            {code}
          </li>
        ))}
      </ul>
      <Button
        type="button"
        variant="outline"
        size="touch"
        className="w-full"
        onClick={() => {
          void navigator.clipboard?.writeText(codes.join("\n")).then(() => setCopied(true));
        }}
      >
        <Copy className="size-4" aria-hidden="true" />
        {copied ? t("copied") : t("copyCodes")}
      </Button>
      <Button type="button" size="touch" className="w-full" onClick={() => router.push(home)}>
        {t("backupDone")}
      </Button>
    </div>
  );
}
