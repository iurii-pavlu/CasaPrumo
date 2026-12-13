import { OwnerShell } from "@/components/shell/owner-shell";
import { InstallPrompt } from "@/features/pwa/install-prompt";

export default function OwnerLayout({ children }: LayoutProps<"/">) {
  return (
    <>
      <OwnerShell>{children}</OwnerShell>
      <InstallPrompt />
    </>
  );
}
