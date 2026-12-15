import { OrdersScreen } from "@/features/orders/orders-screen";
import { repositories } from "@/server/repositories";

/** Orders (S-04): pipeline and client drawer. */
export default async function OrdersPage() {
  const data = await (await repositories()).orders.load();
  return <OrdersScreen data={data} />;
}
