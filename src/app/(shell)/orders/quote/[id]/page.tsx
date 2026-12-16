import { notFound } from "next/navigation";
import { PriceListProvider } from "@/features/quote/price-list-context";
import { QuoteScreen } from "@/features/quote/quote-screen";
import { CompanySettingsProvider } from "@/features/settings/company-settings-context";
import { repositories } from "@/server/repositories";
import { demoRepositories } from "@/server/repositories/demo";
import { guardPage } from "@/server/access";

/** The demo orders are prerendered; with the database other ids render on request. */
export async function generateStaticParams() {
  return (await demoRepositories.quotes.ids()).map((id) => ({ id }));
}

/** Quote calculator for an order, S-10. `id` is the order number without "#". */
export default async function QuotePage({ params }: PageProps<"/orders/quote/[id]">) {
  await guardPage({ module: "orders" });
  const { id } = await params;
  const repos = await repositories();
  // The owner's margin card needs what the margin is made of; the repository sends it to the owner only.
  const source = await repos.quotes.load(id, { margin: true });
  if (!source) notFound();
  return (
    <CompanySettingsProvider value={await repos.settings.company()}>
      <PriceListProvider value={await repos.settings.priceList()}>
        <QuoteScreen source={source} />
      </PriceListProvider>
    </CompanySettingsProvider>
  );
}
