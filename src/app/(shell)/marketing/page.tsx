import { MarketingScreen } from "@/features/marketing/marketing-screen";
import type { ShellPage } from "@/lib/permissions";
import { allows, guardPage, requestAccess } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Marketing (S-16): city card, events, channels. */
export default async function MarketingPage() {
  const viewer = await guardPage({ module: "marketing" });
  const access = await requestAccess();
  // Clients' names and the sprint's risks reach the browser only for a reader whose matrix opens
  // Orders and Goals (the demo has no viewer and its own feed).
  const opens = (module: ShellPage) =>
    viewer !== null && access.mode === "real" && allows(access.matrix, viewer.role, module, "view");
  const data = await (
    await repositories()
  ).marketing.load({ orders: opens("orders"), goals: opens("goals") });
  return <MarketingScreen data={data} />;
}
