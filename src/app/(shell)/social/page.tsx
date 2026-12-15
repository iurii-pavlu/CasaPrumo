import { SocialScreen } from "@/features/social/social-screen";
import { guardPage } from "@/server/access";

/** Social (S-18): calendar, new post with per-network warnings, stats, connected accounts. */
export default async function SocialPage() {
  await guardPage({ module: "social" });
  return <SocialScreen />;
}
