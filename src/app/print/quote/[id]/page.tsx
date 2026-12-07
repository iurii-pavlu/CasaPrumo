import { notFound } from "next/navigation";
import { QuotePdfPreview } from "@/features/quote/quote-pdf";
import { getQuoteContext, quoteIds } from "@/features/quote/model";

export function generateStaticParams() {
  return quoteIds().map((id) => ({ id }));
}

/** Static preview of the client PDF (Phase A; react-pdf file in Phase B). */
export default async function QuotePdfPage({ params }: PageProps<"/print/quote/[id]">) {
  const { id } = await params;
  if (!getQuoteContext(id)) notFound();
  return <QuotePdfPreview id={id} />;
}
