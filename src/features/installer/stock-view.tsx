"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { installerStock } from "@/demo/installer";
import type { InstallerStockItem } from "@/demo/types";
import { isLow } from "./assistant-topics";

/** Materials and tools issued to the installer, with a one-tap "used one" log (S-28 Estoque). */
export function StockView() {
  const t = useTranslations("installer.stock");
  const locale = useLocale();
  const [qty, setQty] = useState<Record<string, number>>(() =>
    Object.fromEntries(installerStock.map((i) => [i.id, i.qty])),
  );
  const materials = installerStock.filter((i) => i.kind === "material");
  const tools = installerStock.filter((i) => i.kind === "tool");
  const lowCount = materials.filter((i) => isLow({ ...i, qty: qty[i.id] })).length;

  const logUse = (item: InstallerStockItem) => {
    setQty((prev) => ({ ...prev, [item.id]: Math.max(0, prev[item.id] - 1) }));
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
        const low = isLow({ ...item, qty: qty[item.id] });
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
                  {qty[item.id]} {item.unit[locale]}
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
          <div key={item.id} className="flex min-h-12 items-center border-b border-border px-3 last:border-0">
            {item.name[locale]}
          </div>
        ))}
      </Card>
      <p className="px-1 text-xs text-muted-foreground">{t("hint")}</p>
    </>
  );
}
