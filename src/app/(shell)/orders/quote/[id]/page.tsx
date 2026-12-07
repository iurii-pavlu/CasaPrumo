import { notFound } from "next/navigation";
import { QuoteScreen } from "@/features/quote/quote-screen";
import { getQuoteContext, quoteIds } from "@/features/quote/model";

export function generateStaticParams() {
  return quoteIds().map((id) => ({ id }));
}

/** Quote calculator for an order, S-10. `id` is the order number without "#". */
export default async function QuotePage({ params }: PageProps<"/orders/quote/[id]">) {
  const { id } = await params;
  if (!getQuoteContext(id)) notFound();
  return <QuoteScreen id={id} />;
}
