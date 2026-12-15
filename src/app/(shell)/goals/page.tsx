import { GoalsScreen } from "@/features/goals/goals-screen";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Goals (S-01): the owner's home. */
export default async function GoalsPage() {
  await guardPage({ module: "goals" });
  const data = await (await repositories()).goals.load();
  return <GoalsScreen data={data} />;
}
