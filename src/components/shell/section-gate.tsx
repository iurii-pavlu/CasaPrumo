"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { canOpenPage, homeFor } from "@/lib/permissions";
import { useDemoViewer } from "./demo-role";
import { useActiveSection } from "./use-active-section";

/** Shows the page only to people who may see it (docs/03_screens.md §8, a contractor by their work). */
export function SectionGate({ children }: { children: React.ReactNode }) {
  const t = useTranslations("shell");
  const { role, work } = useDemoViewer();
  const page = useActiveSection();
  if (canOpenPage(role, page, work)) return children;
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
