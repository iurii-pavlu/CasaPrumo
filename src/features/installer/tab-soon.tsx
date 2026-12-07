"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useDemoRole } from "@/components/shell/demo-role";

/** Placeholder for the installer tabs that A-14 builds. */
export function InstallerTabSoon({ tab }: { tab: "agenda" | "stock" | "profile" }) {
  const t = useTranslations("installer");
  const [, setRole] = useDemoRole();
  return (
    <Card className="gap-2 p-4">
      <h1 className="text-lg font-semibold">{t(`nav.${tab}`)}</h1>
      <p className="text-sm text-muted-foreground">{t("tabSoonBody")}</p>
      {tab === "profile" && (
        <Button asChild size="touch" variant="outline" className="mt-2">
          <Link href="/goals" onClick={() => setRole("owner")}>
            {t("profileSwitchRole")}
          </Link>
        </Button>
      )}
    </Card>
  );
}
