import { TeamScreen } from "@/features/team/team-screen";
import { guardPage } from "@/server/access";

/** Team (S-15): list of people. */
export default async function TeamPage() {
  await guardPage({ module: "team" });
  return <TeamScreen />;
}
