import { InstallerShell } from "@/features/installer/installer-shell";
import { InstallPrompt } from "@/features/pwa/install-prompt";

export default function InstallerLayout({ children }: LayoutProps<"/m">) {
  return (
    <>
      <InstallerShell>{children}</InstallerShell>
      <InstallPrompt />
    </>
  );
}
