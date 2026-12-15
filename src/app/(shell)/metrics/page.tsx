import { MetricsScreen } from "@/features/metrics/metrics-screen";
import { repositories } from "@/server/repositories";

/** Metrics (S-17): Lean Metrics. */
export default async function MetricsPage() {
  const data = await (await repositories()).metrics.load();
  return <MetricsScreen data={data} />;
}
