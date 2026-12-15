import { notFound } from "next/navigation";
import { QuoteScreen } from "@/features/quote/quote-screen";
import { repositories } from "@/server/repositories";
import { demoRepositories } from "@/server/repositories/demo";

/** The demo orders are prerendered; with the database other ids render on request. */
export async function generateStaticParams() {
  return (await demoRepositories.quotes.ids()).map((id) => ({ id }));
}

/** Quote calculator for an order, S-10. `id` is the order number without "#". */
export default async function QuotePage({ params }: PageProps<"/orders/quote/[id]">) {
  const { id } = await params;
  const source = await (await repositories()).quotes.load(id);
  if (!source) notFound();
  return <QuoteScreen source={source} />;
}
