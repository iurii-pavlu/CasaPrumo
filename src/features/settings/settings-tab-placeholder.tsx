import { useTranslations } from "next-intl";
import { Card, CardLabel } from "@/components/ui/card";
import type { SettingsTab } from "./tabs";

/** Stand-in for a settings tab until its roadmap task builds it. */
export function SettingsTabPlaceholder({ tab }: { tab: SettingsTab }) {
  const t = useTranslations("settings");
  return (
    <Card className="gap-2 p-4" data-testid="settings-placeholder">
      <CardLabel>{t("placeholder.label")}</CardLabel>
      <h1 className="text-lg font-semibold">{t(`tabs.${tab}`)}</h1>
      <p className="text-sm text-muted-foreground">{t("placeholder.body")}</p>
    </Card>
  );
}
