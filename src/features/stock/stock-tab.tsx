"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { people } from "@/demo/company";
import type { InventoryItem, ToolRecord } from "@/demo/stock";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { isBelowMin, isOut, stockValueCents } from "./logic";
import { ToolSheet } from "./tool-sheet";
import { useStock } from "./use-stock";

function usePersonName(): (id: string | null) => string {
  const locale = useLocale();
  return (id) => people.find((p) => p.id === id)?.displayName[locale] ?? "—";
}

function MaterialsPanel({ items }: { items: readonly InventoryItem[] }) {
  const t = useTranslations("stock");
  const locale = useLocale();
  const low = items.filter(isBelowMin);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="stock-summary">
        {low.length > 0 ? (
          <Badge variant="warning">{t("summary.belowMin", { count: low.length })}</Badge>
        ) : (
          <Badge variant="success">{t("summary.allOk")}</Badge>
        )}
        <span className="text-ink-soft">
          {t("summary.value", { amount: formatMoney(stockValueCents(items)) })}
        </span>
      </div>

      <div className="hidden overflow-x-auto md:block">
        <Table data-testid="materials-table">
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.item")}</TableHead>
              <TableHead>{t("columns.unit")}</TableHead>
              <TableHead className="text-right">{t("columns.onHand")}</TableHead>
              <TableHead className="text-right">{t("columns.min")}</TableHead>
              <TableHead className="text-right">{t("columns.cost")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((i) => {
              const below = isBelowMin(i);
              return (
                <TableRow
                  key={i.id}
                  data-testid="material-row"
                  data-low={below || undefined}
                  className={cn(below && "bg-warning-soft hover:bg-warning-soft")}
                >
                  <TableCell className="font-medium">
                    <span className="flex items-center gap-2">
                      {i.name[locale]}
                      {below && <Badge variant="warning">{t("belowMinBadge")}</Badge>}
                    </span>
                  </TableCell>
                  <TableCell>{i.unit[locale]}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", below && "font-semibold text-warning")}>
                    {i.qty}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{i.minQty}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(i.unitCostCents)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <div className="flex flex-col gap-2 md:hidden" data-testid="materials-cards">
        {items.map((i) => {
          const below = isBelowMin(i);
          return (
            <Card
              key={i.id}
              data-testid="material-card"
              data-low={below || undefined}
              className={cn("gap-1 p-3", below && "border-warning/40 bg-warning-soft")}
            >
              <div className="flex items-center justify-between gap-2">
                <b className="text-[15px]">{i.name[locale]}</b>
                {below && <Badge variant="warning">{t("belowMinBadge")}</Badge>}
              </div>
              <span className="text-[13px] text-ink-soft">
                {t("card", {
                  qty: i.qty,
                  unit: i.unit[locale],
                  min: i.minQty,
                  cost: formatMoney(i.unitCostCents),
                })}
              </span>
            </Card>
          );
        })}
      </div>
      <p className="px-1 text-xs text-muted-foreground">{t("materialsNote")}</p>
    </div>
  );
}

function ToolsPanel({ tools, onPick }: { tools: readonly ToolRecord[]; onPick: (tool: ToolRecord) => void }) {
  const t = useTranslations("stock");
  const locale = useLocale();
  const personName = usePersonName();
  const outCount = tools.filter(isOut).length;
  const date = (d: string | null) => (d ? formatDate(d) : "—");
  const action = (tool: ToolRecord) => (
    <Button
      variant="outline"
      size="sm"
      className="min-h-11"
      data-testid="tool-action"
      onClick={() => onPick(tool)}
    >
      {isOut(tool) ? t("returnAction") : t("issueAction")}
    </Button>
  );
  const where = (tool: ToolRecord) =>
    isOut(tool) ? (
      <Badge variant="info">{t("withInstaller")}</Badge>
    ) : (
      <Badge variant="neutral">{t("inWarehouse")}</Badge>
    );

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink-soft" data-testid="tools-summary">
        {t("summary.toolsOut", { out: outCount, total: tools.length })}
      </p>

      <div className="hidden overflow-x-auto md:block">
        <Table data-testid="tools-table">
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.tool")}</TableHead>
              <TableHead>{t("columns.serial")}</TableHead>
              <TableHead>{t("columns.holder")}</TableHead>
              <TableHead>{t("columns.issued")}</TableHead>
              <TableHead>{t("columns.returned")}</TableHead>
              <TableHead className="text-right">
                <span className="sr-only">{t("columns.action")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tools.map((tool) => (
              <TableRow key={tool.id} data-testid="tool-row">
                <TableCell className="font-medium">
                  <span className="flex items-center gap-2">
                    {tool.name[locale]}
                    {where(tool)}
                  </span>
                </TableCell>
                <TableCell className="tabular-nums">{tool.serial}</TableCell>
                <TableCell>{personName(tool.issuedTo)}</TableCell>
                <TableCell className="tabular-nums">{date(tool.issuedAt)}</TableCell>
                <TableCell className="tabular-nums">{date(tool.returnedAt)}</TableCell>
                <TableCell className="text-right">{action(tool)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <div className="flex flex-col gap-2 md:hidden" data-testid="tools-cards">
        {tools.map((tool) => (
          <Card
            key={tool.id}
            data-testid="tool-card"
            className="flex-row items-center justify-between gap-3 p-3"
          >
            <div className="flex min-w-0 flex-col gap-1">
              <span className="flex flex-wrap items-center gap-2">
                <b className="text-[15px]">{tool.name[locale]}</b>
                {where(tool)}
              </span>
              <span className="text-[13px] text-ink-soft">
                {tool.serial}
                {tool.issuedTo &&
                  ` · ${personName(tool.issuedTo)} · ${date(tool.issuedAt)}${tool.returnedAt ? ` → ${date(tool.returnedAt)}` : ""}`}
              </span>
            </div>
            {action(tool)}
          </Card>
        ))}
      </div>
      <p className="px-1 text-xs text-muted-foreground">{t("toolsNote")}</p>
    </div>
  );
}

/** Jobs → «Склад и инструменты» (S-13): consumables with low-stock rows and tools with issue/return. */
export function StockTab() {
  const t = useTranslations("stock");
  const locale = useLocale();
  const personName = usePersonName();
  const stock = useStock();
  const [view, setView] = useState<"materials" | "tools">("materials");
  const [picked, setPicked] = useState<string | null>(null);
  const pickedTool = stock.tools.find((tool) => tool.id === picked) ?? null;

  return (
    <div data-testid="stock-tab">
      <Tabs value={view} onValueChange={(v) => setView(v === "tools" ? "tools" : "materials")}>
        <TabsList className="mb-3">
          <TabsTrigger value="materials" className="min-h-10 px-3">
            {t("tabs.materials")}
          </TabsTrigger>
          <TabsTrigger value="tools" className="min-h-10 px-3">
            {t("tabs.tools")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="materials">
          <MaterialsPanel items={stock.items} />
        </TabsContent>
        <TabsContent value="tools">
          <ToolsPanel tools={stock.tools} onPick={(tool) => setPicked(tool.id)} />
        </TabsContent>
      </Tabs>
      <ToolSheet
        tool={pickedTool}
        onClose={() => setPicked(null)}
        onIssue={(toolId, personId) => {
          stock.issue(toolId, personId);
          toast(t("issueSheet.done", { tool: pickedTool?.name[locale] ?? "", name: personName(personId) }));
          setPicked(null);
        }}
        onReturn={(toolId) => {
          stock.giveBack(toolId);
          toast(t("returnSheet.done", { tool: pickedTool?.name[locale] ?? "" }));
          setPicked(null);
        }}
      />
    </div>
  );
}
