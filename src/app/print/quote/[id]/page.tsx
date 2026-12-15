import { notFound } from "next/navigation";
import { PriceListProvider } from "@/features/quote/price-list-context";
import { QuotePdfPreview } from "@/features/quote/quote-pdf";
import { CompanySettingsProvider } from "@/features/settings/company-settings-context";
import { repositories } from "@/server/repositories";
import { demoRepositories } from "@/server/repositories/demo";
import { guardPage } from "@/server/access";

/** The demo orders are prerendered; with the database other ids render on request. */
export async function generateStaticParams() {
  return (await demoRepositories.quotes.ids()).map((id) => ({ id }));
}

/** Static preview of the client PDF (Phase A; react-pdf file in Phase B). */
export default async function QuotePdfPage({ params }: PageProps<"/print/quote/[id]">) {
  await guardPage({ module: "orders" });
  const { id } = await params;
  const repos = await repositories();
  const source = await repos.quotes.load(id);
  if (!source) notFound();
  return (
    <CompanySettingsProvider value={await repos.settings.company()}>
      <PriceListProvider value={await repos.settings.priceList()}>
        <QuotePdfPreview source={source} />
      </PriceListProvider>
    </CompanySettingsProvider>
  );
}
