import { GoalsScreen } from "@/features/goals/goals-screen";
import { repositories } from "@/server/repositories";

/** Goals (S-01): the owner's home. */
export default async function GoalsPage() {
  const data = await (await repositories()).goals.load();
  return <GoalsScreen data={data} />;
}
