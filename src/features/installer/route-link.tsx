import Link from "next/link";
import { useTranslations } from "next-intl";
import { MapPinned } from "lucide-react";

/** The way to the day's map (MAP-2) from Today and the agenda. */
export function RouteLink() {
  const t = useTranslations("installer.route");
  return (
    <Link
      href="/m/mapa"
      data-testid="route-link"
      className="inline-flex min-h-12 items-center gap-1.5 self-start text-[13px] font-semibold text-primary underline-offset-4 hover:underline"
    >
      <MapPinned className="size-[18px]" aria-hidden="true" />
      {t("open")}
    </Link>
  );
}
