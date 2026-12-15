import { withoutFinance } from "@/features/goals/data";
import { GoalsScreen } from "@/features/goals/goals-screen";
import { allows, guardPage, requestAccess } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Goals (S-01): the owner's home. */
export default async function GoalsPage() {
  const viewer = await guardPage({ module: "goals" });
  const data = await (await repositories()).goals.load();
  // Money figures reach the browser only for roles the matrix lets see Finance (the demo has no viewer).
  const access = await requestAccess();
  const seesFinance =
    !viewer || (access.mode === "real" && allows(access.matrix, viewer.role, "finance", "view"));
  return <GoalsScreen data={seesFinance ? data : withoutFinance(data)} />;
}
