import { MarketingScreen } from "@/features/marketing/marketing-screen";
import { guardPage } from "@/server/access";

/** Marketing (S-16): city card, events, channels. */
export default async function MarketingPage() {
  await guardPage({ module: "marketing" });
  return <MarketingScreen />;
}
