import { MarketingScreen } from "@/features/marketing/marketing-screen";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Marketing (S-16): city card, events, channels. */
export default async function MarketingPage() {
  await guardPage({ module: "marketing" });
  const data = await (await repositories()).marketing.load();
  return <MarketingScreen data={data} />;
}
