import { redirect } from "next/navigation";
import { ContractorPanelScreen } from "@/features/contractor/contractor-panel-screen";
import { parsePanelPeriod } from "@/features/contractor/data";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/**
 * Contractor panel (S-25): own campaigns, own tasks, own report. `?c=` picks whose panel the owner
 * previews and means nothing for a contractor, whose panel is always their own; `?period=` is 7 or 30 days.
 */
export default async function PartnerPanelPage({ searchParams }: PageProps<"/partner-panel">) {
  const viewer = await guardPage({ module: "partner-panel" });
  const query = await searchParams;
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const repos = await repositories();
  const data = await repos.contractor.load({
    contractorId: viewer?.role === "owner" ? (one(query.c) ?? null) : null,
    period: parsePanelPeriod(one(query.period)) ?? "7",
  });
  // `?c=` named someone who is no contractor (an old link): the first one instead.
  if (data && !data.shown && data.choices.length > 0) redirect("/partner-panel");
  return <ContractorPanelScreen data={data} />;
}
