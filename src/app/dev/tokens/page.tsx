import { notFound } from "next/navigation";
import { devPagesEnabled } from "@/lib/dev-pages";
import { TokensShowcase } from "./tokens-showcase";
import { guardPage } from "@/server/access";

/** Developer page with the design tokens and UI primitives. Dev only (see src/lib/dev-pages.ts). */
export default async function TokensPage() {
  if (!devPagesEnabled()) notFound();
  await guardPage({ signedIn: true });
  return <TokensShowcase />;
}
