import { FinanceScreen } from "@/features/finance/finance-screen";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Finance (S-14): summary, ledger, P&L. */
export default async function FinancePage() {
  await guardPage({ module: "finance" });
  const data = await (await repositories()).finance.load();
  return <FinanceScreen data={data} />;
}
