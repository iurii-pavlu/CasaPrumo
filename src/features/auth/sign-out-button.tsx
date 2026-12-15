"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { LogOut } from "lucide-react";
import { signOutAction } from "./actions";

/**
 * «Выйти» (B-08): ends this device's session on the server (journalled as
 * `logout`), then opens the login screen. In the demo it only opens the
 * login screen.
 */
export function SignOutButton({ className, withIcon = false }: { className?: string; withIcon?: boolean }) {
  const t = useTranslations("auth");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      className={className}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          try {
            await signOutAction();
          } finally {
            router.push("/login");
          }
        })
      }
      data-testid="sign-out"
    >
      {withIcon && <LogOut className="size-4" aria-hidden="true" />}
      {t("signOut")}
    </button>
  );
}
