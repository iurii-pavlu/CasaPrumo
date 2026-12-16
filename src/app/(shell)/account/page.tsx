import { getTranslations } from "next-intl/server";
import { loadOwnDevices } from "@/features/account/load";
import { SecurityPanel } from "@/features/account/security-panel";
import { guardPage } from "@/server/access";

/** «Безопасность входа» (B-09b): every signed-in person's own devices and password. */
export default async function AccountPage() {
  await guardPage({ signedIn: true });
  const t = await getTranslations("account");
  const { demo, devices } = await loadOwnDevices();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-bold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("lead")}</p>
      </div>
      <SecurityPanel demo={demo} devices={devices} />
      <p className="text-[12.5px] text-muted-foreground">{t("lostPhone")}</p>
    </div>
  );
}
