"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useDemoRole } from "@/components/shell/demo-role";

export function InstallerAppSoon() {
  const t = useTranslations("shell");
  const [, setRole] = useDemoRole();
  return (
    <main className="flex min-h-dvh items-center justify-center bg-page p-4">
      <Card className="w-full max-w-sm p-4">
        <h1 className="text-lg font-semibold">{t("installerAppTitle")}</h1>
        <p className="text-sm text-muted-foreground">{t("installerAppSoon")}</p>
        <Button asChild size="touch" variant="outline">
          <Link href="/goals" onClick={() => setRole("owner")}>
            {t("backToDashboard")}
          </Link>
        </Button>
      </Card>
    </main>
  );
}
