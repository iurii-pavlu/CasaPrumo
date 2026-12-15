import { MetricsScreen } from "@/features/metrics/metrics-screen";
import { CompanySettingsProvider } from "@/features/settings/company-settings-context";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Metrics (S-17): Lean Metrics. */
export default async function MetricsPage() {
  await guardPage({ module: "metrics" });
  const repos = await repositories();
  const data = await repos.metrics.load();
  return (
    <CompanySettingsProvider value={await repos.settings.company()}>
      <MetricsScreen data={data} />
    </CompanySettingsProvider>
  );
}
