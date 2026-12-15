import { FridayReviewScreen } from "@/features/goals/friday-review-screen";
import { guardPage } from "@/server/access";

/** Friday review (S-03). */
export default async function GoalsReviewPage() {
  await guardPage({ module: "goals", ownerOnly: true });
  return <FridayReviewScreen />;
}
