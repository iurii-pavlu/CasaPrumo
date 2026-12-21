import { FridayReviewScreen } from "@/features/goals/friday-review-screen";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Friday review (S-03): the owner's page. */
export default async function GoalsReviewPage() {
  await guardPage({ module: "goals", ownerOnly: true });
  const data = await (await repositories()).goals.review();
  return <FridayReviewScreen data={data} />;
}
