import { OrdersScreen } from "@/features/orders/orders-screen";
import { repositories } from "@/server/repositories";

/** New lead (S-09): Orders with the new-lead sheet open. */
export default async function NewLeadPage() {
  const data = await (await repositories()).orders.load();
  return <OrdersScreen data={data} newLeadOpen />;
}
