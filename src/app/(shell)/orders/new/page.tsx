import { PriceListProvider } from "@/features/quote/price-list-context";
import { OrdersScreen } from "@/features/orders/orders-screen";
import { repositories } from "@/server/repositories";
import { guardPage } from "@/server/access";

/** New lead (S-09): Orders with the new-lead sheet open. */
export default async function NewLeadPage() {
  await guardPage({ module: "orders", action: "edit" });
  const repos = await repositories();
  return (
    <PriceListProvider value={await repos.settings.priceList()}>
      <OrdersScreen data={await repos.orders.load()} kpi={await repos.orders.kpi()} newLeadOpen />
    </PriceListProvider>
  );
}
