import { OrdersScreen } from "@/features/orders/orders-screen";
import { repositories } from "@/server/repositories";
import { guardPage } from "@/server/access";

/** Orders (S-04): pipeline and client drawer. */
export default async function OrdersPage() {
  await guardPage({ module: "orders" });
  const data = await (await repositories()).orders.load();
  return <OrdersScreen data={data} />;
}
