import { TeamScreen } from "@/features/team/team-screen";
import { repositories } from "@/server/repositories";

/** Team (S-15): list of people. */
export default async function TeamPage() {
  const data = await (await repositories()).team.load();
  return <TeamScreen data={data} />;
}
