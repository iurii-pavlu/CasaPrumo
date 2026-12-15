"use client";

import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { installerProfile } from "@/demo/installer";
import { isBelowMin, toolsHeldBy } from "@/features/stock/logic";
import { useStock } from "@/features/stock/use-stock";
import { useWorkday } from "./workday-context";

/** Materials and tools issued to the installer, with a one-tap "used one" log (S-28 Estoque). */
export function StockView() {
  const { data } = useWorkday();
  // The phone's stock moves to the database with the stock tasks; until then only the demo has it.
  if (data.source === "db") return <StockNotYet />;
  return <DemoStockView />;
}

function StockNotYet() {
  const t = useTranslations("installer.stock");
  return (
    <>
      <h1 className="text-lg font-bold">{t("title")}</h1>
      <Card className="p-4 text-sm text-muted-foreground" data-testid="stock-not-yet">
        {t("notYet")}
      </Card>
    </>
  );
}

function DemoStockView() {
  const t = useTranslations("installer.stock");
  const locale = useLocale();
  const stock = useStock();
  const materials = stock.items;
  const tools = toolsHeldBy(stock.tools, installerProfile.personId);
  const lowCount = materials.filter(isBelowMin).length;

  const logUse = (item: (typeof materials)[number]) => {
    stock.writeOff(item.id);
    toast(t("usedToast", { name: item.name[locale] }));
  };

  return (
    <>
      <div className="flex items-baseline justify-between">
        <h1 className="text-lg font-bold">{t("title")}</h1>
        {lowCount > 0 && <Badge variant="warning">{t("lowCount", { count: lowCount })}</Badge>}
      </div>

      <CardLabel>{t("materials")}</CardLabel>
      {materials.map((item) => {
        const low = isBelowMin(item);
        return (
          <Card
            key={item.id}
            className="flex-row items-center justify-between gap-3 p-3"
            data-testid="stock-item"
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <b className="text-[15px]">{item.name[locale]}</b>
              <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
                <span data-testid="stock-qty">
                  {item.qty} {item.unit[locale]}
                </span>
                {low && <Badge variant="warning">{t("low")}</Badge>}
              </span>
            </div>
            <Button variant="outline" className="min-h-12 shrink-0" onClick={() => logUse(item)}>
              {t("usedOne")}
            </Button>
          </Card>
        );
      })}

      <CardLabel className="mt-2">{t("tools")}</CardLabel>
      <Card className="gap-0 p-0">
        {tools.map((item) => (
          <div
            key={item.id}
            className="flex min-h-12 items-center border-b border-border px-3 last:border-0"
            data-testid="stock-tool"
          >
            {item.name[locale]}
          </div>
        ))}
      </Card>
      <p className="px-1 text-xs text-muted-foreground">{t("hint")}</p>
    </>
  );
}
