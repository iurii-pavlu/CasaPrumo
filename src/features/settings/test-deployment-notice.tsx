import { getTranslations } from "next-intl/server";
import { isTestDeployment } from "@/server/deployment";

/**
 * Settings on the Vercel test deployment (`isTestDeployment`): says plainly what does not run
 * there, so the «Server» and «Backups» tabs, still the Phase A example, are not taken as live.
 */
export async function TestDeploymentNotice() {
  if (!isTestDeployment()) return null;
  const t = await getTranslations("settings.testDeployment");
  return (
    <div
      role="note"
      data-testid="test-deployment-notice"
      className="mb-4 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning"
    >
      <p className="font-semibold">{t("title")}</p>
      <p className="mt-1">{t("body")}</p>
    </div>
  );
}
