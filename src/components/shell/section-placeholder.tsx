import { useTranslations } from "next-intl";
import { Card, CardLabel } from "@/components/ui/card";
import { DiscussButton } from "./discuss-button";
import type { ShellPage } from "./use-active-section";

/** Stand-in for a section screen until its roadmap task builds it. */
export function SectionPlaceholder({ section }: { section: ShellPage }) {
  const t = useTranslations();
  const title = t(`sectionTitles.${section}`);
  return (
    <Card className="p-4">
      <CardLabel>{t("shell.demoData")}</CardLabel>
      <h1 className="text-lg font-semibold">{t("placeholder.title", { section: title })}</h1>
      <p className="text-sm text-muted-foreground">{t("placeholder.body")}</p>
      <DiscussButton topic={title} className="self-start" />
    </Card>
  );
}
