import { notFound } from "next/navigation";
import { TokensShowcase } from "./tokens-showcase";

/** Developer page with the design tokens and UI primitives. Not served in production. */
export default function TokensPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <TokensShowcase />;
}
