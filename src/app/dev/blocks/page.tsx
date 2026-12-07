import { notFound } from "next/navigation";
import { devPagesEnabled } from "@/lib/dev-pages";
import { BlocksShowcase } from "./blocks-showcase";

/** Every shared block in every state. Dev only (see src/lib/dev-pages.ts). */
export default function BlocksPage() {
  if (!devPagesEnabled()) notFound();
  return <BlocksShowcase />;
}
