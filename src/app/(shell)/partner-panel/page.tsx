import { ContractorPanelScreen } from "@/features/contractor/contractor-panel-screen";
import { guardPage } from "@/server/access";

/** Contractor panel (S-25): own campaigns, own tasks, own report. */
export default async function PartnerPanelPage() {
  await guardPage({ module: "partner-panel" });
  return <ContractorPanelScreen />;
}
