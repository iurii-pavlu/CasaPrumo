import { InstallerShell } from "@/features/installer/installer-shell";
import { InstallPrompt } from "@/features/pwa/install-prompt";
import { ViewerProvider } from "@/components/shell/viewer-context";
import { guardPage } from "@/server/access";

export default async function InstallerLayout({ children }: LayoutProps<"/m">) {
  // Signed out: to /login before any screen renders; the page checks its own module (B-10).
  const viewer = await guardPage({ installerApp: true });
  return (
    <ViewerProvider viewer={viewer}>
      <InstallerShell>{children}</InstallerShell>
      <InstallPrompt />
    </ViewerProvider>
  );
}
