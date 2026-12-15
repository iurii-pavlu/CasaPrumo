import { FinanceScreen } from "@/features/finance/finance-screen";
import { guardPage } from "@/server/access";

/** Finance (S-14): summary, ledger, P&L. */
export default async function FinancePage() {
  await guardPage({ module: "finance" });
  return <FinanceScreen />;
}
