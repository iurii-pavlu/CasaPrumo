"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { canAccess, homeFor } from "@/lib/permissions";
import { useDemoRole } from "./demo-role";
import { useActiveSection } from "./use-active-section";

/** Shows the page only to roles that may see it (docs/03_screens.md §8). */
export function SectionGate({ children }: { children: React.ReactNode }) {
  const t = useTranslations("shell");
  const [role] = useDemoRole();
  const page = useActiveSection();
  if (canAccess(role, page)) return children;
  return (
    <Card className="p-4" data-testid="no-access">
      <h1 className="text-lg font-semibold">{t("noAccessTitle")}</h1>
      <p className="text-sm text-muted-foreground">{t("noAccessBody", { role: t(`roles.${role}`) })}</p>
      <Button asChild className="self-start">
        <Link href={homeFor(role)}>{t("noAccessHome")}</Link>
      </Button>
    </Card>
  );
}
