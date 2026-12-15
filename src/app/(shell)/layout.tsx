import { OwnerShell } from "@/components/shell/owner-shell";
import { InstallPrompt } from "@/features/pwa/install-prompt";
import { ViewerProvider } from "@/components/shell/viewer-context";
import { guardPage } from "@/server/access";

export default async function OwnerLayout({ children }: LayoutProps<"/">) {
  // Signed out: to /login before any screen renders; the page checks its own module (B-10).
  const viewer = await guardPage({ signedIn: true });
  return (
    <ViewerProvider viewer={viewer}>
      <OwnerShell>{children}</OwnerShell>
      <InstallPrompt />
    </ViewerProvider>
  );
}
