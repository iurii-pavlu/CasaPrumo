import { InstallerShell } from "@/features/installer/installer-shell";

export default function InstallerLayout({ children }: LayoutProps<"/m">) {
  return <InstallerShell>{children}</InstallerShell>;
}
