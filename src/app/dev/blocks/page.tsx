import { notFound } from "next/navigation";
import { devPagesEnabled } from "@/lib/dev-pages";
import { BlocksShowcase } from "./blocks-showcase";
import { guardPage } from "@/server/access";

/** Every shared block in every state. Dev only (see src/lib/dev-pages.ts). */
export default async function BlocksPage() {
  if (!devPagesEnabled()) notFound();
  await guardPage({ signedIn: true });
  return <BlocksShowcase />;
}
