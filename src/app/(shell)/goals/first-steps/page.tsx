import { redirect } from "next/navigation";
import { FirstStepsScreen } from "@/features/goals/first-steps-screen";
import { canSeeFirstSteps } from "@/lib/permissions";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** «Первые шаги» (S-03a, B-51c): the owner's page, a manager reads it. */
export default async function FirstStepsPage() {
  const viewer = await guardPage({ module: "goals" });
  if (viewer && !canSeeFirstSteps(viewer.role)) redirect("/goals");
  const data = await (await repositories()).goals.steps();
  return <FirstStepsScreen data={data} />;
}
