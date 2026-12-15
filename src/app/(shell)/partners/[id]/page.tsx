import { PriceListProvider } from "@/features/quote/price-list-context";
import { PartnerCard } from "@/features/partners/partner-card";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";
import { demoRepositories } from "@/server/repositories/demo";

/** The demo partners are prerendered; with the database other ids render on request. */
export async function generateStaticParams() {
  const { partners } = await demoRepositories.partners.load();
  return partners.map((p) => ({ id: p.id }));
}

/**
 * Partner card (S-19). Partners added with "+ Партнёр" live in this browser
 * only (Phase A), so the card looks the id up on the client and shows
 * "not found" itself instead of a server 404.
 */
export default async function PartnerPage({ params }: PageProps<"/partners/[id]">) {
  await guardPage({ module: "partners" });
  const { id } = await params;
  const repos = await repositories();
  return (
    <PriceListProvider value={await repos.settings.priceList()}>
      <PartnerCard id={id} data={await repos.partners.load()} />
    </PriceListProvider>
  );
}
