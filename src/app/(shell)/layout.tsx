import { OwnerShell } from "@/components/shell/owner-shell";

export default function OwnerLayout({ children }: LayoutProps<"/">) {
  return <OwnerShell>{children}</OwnerShell>;
}
