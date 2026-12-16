import { InstallerShell } from "@/features/installer/installer-shell";
import { InstallPrompt } from "@/features/pwa/install-prompt";
import { ViewerProvider } from "@/components/shell/viewer-context";
import { guardPage } from "@/server/access";
import { loadInstallerData } from "@/server/installer/day";

export default async function InstallerLayout({ children }: LayoutProps<"/m">) {
  // Signed out: to /login before any screen renders; the page checks its own module (B-10).
  const viewer = await guardPage({ installerApp: true });
  // The person's own jobs only (B-11); the demo set without the database (B-21a).
  const data = await loadInstallerData();
  return (
    <ViewerProvider viewer={viewer}>
      <InstallerShell data={data}>{children}</InstallerShell>
      <InstallPrompt />
    </ViewerProvider>
  );
}
