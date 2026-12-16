import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronLeft } from "lucide-react";
import { loadOwnDevices } from "@/features/account/load";
import { SecurityPanel } from "@/features/account/security-panel";
import { guardPage } from "@/server/access";

/** «Безопасность входа» in the installer's phone app (B-09b), opened from Perfil. */
export default async function InstallerSecurityPage() {
  await guardPage({ installerApp: true });
  const t = await getTranslations("account");
  const { demo, devices } = await loadOwnDevices();
  return (
    <>
      <Link href="/m/perfil" className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold">
        <ChevronLeft className="size-4" aria-hidden="true" />
        {t("backToProfile")}
      </Link>
      <h1 className="text-lg font-bold">{t("title")}</h1>
      <SecurityPanel demo={demo} devices={devices} />
      <p className="text-[12.5px] text-muted-foreground">{t("lostPhone")}</p>
    </>
  );
}
