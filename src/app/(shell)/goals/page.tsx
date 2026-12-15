import { GoalsScreen } from "@/features/goals/goals-screen";
import { guardPage } from "@/server/access";

/** Goals (S-01): the owner's home. */
export default async function GoalsPage() {
  await guardPage({ module: "goals" });
  return <GoalsScreen />;
}
