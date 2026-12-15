import { SocialScreen } from "@/features/social/social-screen";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Social (S-18): calendar, new post with per-network warnings, stats, connected accounts. */
export default async function SocialPage() {
  await guardPage({ module: "social" });
  const data = await (await repositories()).social.load();
  return <SocialScreen data={data} />;
}
