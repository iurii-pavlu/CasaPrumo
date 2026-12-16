import { PriceListProvider } from "@/features/quote/price-list-context";
import { OrdersScreen } from "@/features/orders/orders-screen";
import { repositories } from "@/server/repositories";
import { guardPage } from "@/server/access";

/** Orders (S-04): pipeline and client drawer. */
export default async function OrdersPage() {
  await guardPage({ module: "orders" });
  const repos = await repositories();
  return (
    <PriceListProvider value={await repos.settings.priceList()}>
      <OrdersScreen data={await repos.orders.load()} kpi={await repos.orders.kpi()} />
    </PriceListProvider>
  );
}
