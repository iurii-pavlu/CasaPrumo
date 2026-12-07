import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { AccessStatus } from "@/demo/types";

const variant = { cleared: "success", pending: "warning", house: "neutral" } as const;

/** Building access chip: Portaria liberada / pendente / Casa. */
export function AccessBadge({ status }: { status: AccessStatus }) {
  const t = useTranslations("installer.access");
  return <Badge variant={variant[status]}>{t(status)}</Badge>;
}
