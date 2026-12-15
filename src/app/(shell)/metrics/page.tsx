import { MetricsScreen } from "@/features/metrics/metrics-screen";
import { guardPage } from "@/server/access";

/** Metrics (S-17): Lean Metrics. */
export default async function MetricsPage() {
  await guardPage({ module: "metrics" });
  return <MetricsScreen />;
}
