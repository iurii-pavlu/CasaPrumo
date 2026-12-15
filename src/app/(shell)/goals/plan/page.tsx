import { PlannerPlanScreen } from "@/features/goals/planner-plan-screen";
import { guardPage } from "@/server/access";

/** Planner weekly plan draft (S-02). */
export default async function GoalsPlanPage() {
  await guardPage({ module: "goals", ownerOnly: true });
  return <PlannerPlanScreen />;
}
