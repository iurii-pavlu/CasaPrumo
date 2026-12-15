import { partners } from "@/demo/partners";
import { PartnerCard } from "@/features/partners/partner-card";
import { guardPage } from "@/server/access";

export function generateStaticParams() {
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
  return <PartnerCard id={id} />;
}
