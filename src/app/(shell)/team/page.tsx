import { TeamScreen } from "@/features/team/team-screen";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Team (S-15): list of people. */
export default async function TeamPage() {
  await guardPage({ module: "team" });
  const data = await (await repositories()).team.load();
  return <TeamScreen data={data} />;
}
