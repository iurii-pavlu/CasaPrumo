import { notFound } from "next/navigation";
import { devPagesEnabled } from "@/lib/dev-pages";
import { TokensShowcase } from "./tokens-showcase";

/** Developer page with the design tokens and UI primitives. Dev only (see src/lib/dev-pages.ts). */
export default function TokensPage() {
  if (!devPagesEnabled()) notFound();
  return <TokensShowcase />;
}
