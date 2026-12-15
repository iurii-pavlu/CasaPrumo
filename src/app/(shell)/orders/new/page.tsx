import { OrdersScreen } from "@/features/orders/orders-screen";
import { repositories } from "@/server/repositories";
import { guardPage } from "@/server/access";

/** New lead (S-09): Orders with the new-lead sheet open. */
export default async function NewLeadPage() {
  await guardPage({ module: "orders", action: "edit" });
  const data = await (await repositories()).orders.load();
  return <OrdersScreen data={data} newLeadOpen />;
}
