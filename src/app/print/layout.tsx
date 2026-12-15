import { ViewerProvider } from "@/components/shell/viewer-context";
import { guardPage } from "@/server/access";

/** Print pages: the signed-in person reaches the screens, so no demo role decides what they show. */
export default async function PrintLayout({ children }: { children: React.ReactNode }) {
  const viewer = await guardPage({ signedIn: true });
  return <ViewerProvider viewer={viewer}>{children}</ViewerProvider>;
}
