import { useTranslations } from "next-intl";
import { LocaleSwitch } from "@/components/common/locale-switch";

/** Placeholder until the app shell lands (A-05). */
export default function Home() {
  const t = useTranslations();
  return (
    <main className="flex min-h-dvh items-center justify-center bg-page p-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <h1 className="text-2xl font-bold">{t("common.brand")}</h1>
        <p className="text-sm text-muted-foreground" data-testid="home-subtitle">
          {t("home.subtitle")}
        </p>
        <LocaleSwitch />
      </div>
    </main>
  );
}
