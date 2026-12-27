"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { sortRows, type SortDirection } from "./logic";

export interface Column<T> {
  id: string;
  header: string;
  /** Value used for sorting; omit to make the column not sortable. */
  sortValue?: (row: T) => number | string | null;
  cell: (row: T) => React.ReactNode;
  align?: "left" | "right";
  /** Beside the header, outside its sort button (e.g. «Как считается»). */
  headerAction?: React.ReactNode;
}

export interface DataTableProps<T> {
  columns: Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** Cells of the totals row, by column id. */
  totals?: Partial<Record<string, React.ReactNode>>;
  /** Formula or source note under the table. */
  footnote?: string;
  initialSort?: { columnId: string; dir: SortDirection };
}

/** Sortable table with an optional totals row and footnote (docs/03_screens.md §5). */
export function DataTable<T>({ columns, rows, rowKey, totals, footnote, initialSort }: DataTableProps<T>) {
  const t = useTranslations("blocks");
  const [sort, setSort] = useState(initialSort);
  const sortColumn = columns.find((c) => c.id === sort?.columnId);
  const sorted = sortColumn?.sortValue && sort ? sortRows(rows, sortColumn.sortValue, sort.dir) : rows;

  const toggle = (column: Column<T>) => {
    if (!column.sortValue) return;
    setSort((prev) =>
      prev?.columnId === column.id
        ? { columnId: column.id, dir: prev.dir === "desc" ? "asc" : "desc" }
        : { columnId: column.id, dir: "desc" },
    );
  };

  return (
    <div className="flex flex-col gap-2" data-slot="data-table">
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map((c) => {
              const active = sort?.columnId === c.id;
              const ariaSort = active ? (sort?.dir === "asc" ? "ascending" : "descending") : "none";
              return (
                <TableHead
                  key={c.id}
                  aria-sort={c.sortValue ? ariaSort : undefined}
                  className={cn(c.align === "right" && "text-right")}
                >
                  <span
                    className={cn("inline-flex items-center gap-2", c.align === "right" && "justify-end")}
                  >
                    {c.sortValue ? (
                      <button
                        type="button"
                        onClick={() => toggle(c)}
                        className={cn(
                          "inline-flex items-center gap-1",
                          c.align === "right" && "flex-row-reverse",
                        )}
                        aria-label={t("sortBy", { column: c.header })}
                      >
                        {c.header}
                        {active ? (
                          sort?.dir === "asc" ? (
                            <ArrowUp className="size-3" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="size-3" aria-hidden="true" />
                          )
                        ) : (
                          <ChevronsUpDown className="size-3 opacity-40" aria-hidden="true" />
                        )}
                      </button>
                    ) : (
                      c.header
                    )}
                    {c.headerAction}
                  </span>
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((row) => (
            <TableRow key={rowKey(row)}>
              {columns.map((c) => (
                <TableCell key={c.id} className={cn(c.align === "right" && "text-right tabular-nums")}>
                  {c.cell(row)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
        {totals && (
          <TableFooter>
            <TableRow>
              {columns.map((c) => (
                <TableCell
                  key={c.id}
                  className={cn("font-semibold", c.align === "right" && "text-right tabular-nums")}
                >
                  {totals[c.id] ?? ""}
                </TableCell>
              ))}
            </TableRow>
          </TableFooter>
        )}
      </Table>
      {footnote && <p className="text-xs text-muted-foreground">{footnote}</p>}
    </div>
  );
}

/** Tabs above several tables (Channels · Campaigns · Social). */
export function TabbedTables({ tabs }: { tabs: { id: string; label: string; content: React.ReactNode }[] }) {
  return (
    <Tabs defaultValue={tabs[0]?.id}>
      <TabsList>
        {tabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.id} value={tab.id}>
          {tab.content}
        </TabsContent>
      ))}
    </Tabs>
  );
}
