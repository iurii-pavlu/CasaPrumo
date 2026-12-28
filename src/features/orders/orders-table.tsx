"use client";

import { useLocale, useTranslations } from "next-intl";
import { DataTable, type Column } from "@/components/blocks/data-table";
import { DiscussButton } from "@/components/shell/discuss-button";
import { cities } from "@/demo/company";
import { orderStatuses, type Client } from "@/demo/types";
import type { Locale } from "@/i18n/config";
import { formatMoneyWhole } from "@/lib/format";
import type { BoardOrder } from "./logic";
import { useOrdersLookups } from "./orders-context";

/** Plain view of the pipeline: one sortable table (docs/03_screens.md S-04). */
export function OrdersTable({
  orders,
  clientById,
}: {
  orders: BoardOrder[];
  clientById: ReadonlyMap<string, Client>;
}) {
  const t = useTranslations("orders");
  const locale = useLocale() as Locale;
  const { cardLines } = useOrdersLookups();
  // An erased client (LGPD) is on no list any more; the order stays for the books.
  const name = (o: BoardOrder) => clientById.get(o.clientId)?.firstName ?? t("card.erasedClient");

  const columns: Column<BoardOrder>[] = [
    {
      id: "status",
      header: t("table.status"),
      sortValue: (o) => orderStatuses.indexOf(o.status),
      cell: (o) => t(`status.${o.status}`),
    },
    {
      id: "city",
      header: t("table.city"),
      sortValue: (o) => o.cityId,
      cell: (o) => cities.find((c) => c.id === o.cityId)?.code,
    },
    { id: "client", header: t("table.client"), sortValue: name, cell: name },
    { id: "job", header: t("table.job"), cell: (o) => o.title[locale] },
    {
      id: "amount",
      header: t("table.amount"),
      align: "right",
      sortValue: (o) => o.amountCents,
      cell: (o) => (o.amountCents === null ? "—" : formatMoneyWhole(o.amountCents)),
    },
    { id: "source", header: t("table.source"), cell: (o) => o.source[locale] },
    {
      id: "next",
      header: t("table.next"),
      cell: (o) =>
        o.status === "lost" && o.refusalReason
          ? t(`refusal.${o.refusalReason}`)
          : (cardLines[o.number]?.text[locale] ?? "—"),
    },
    {
      id: "discuss",
      header: "",
      cell: (o) => <DiscussButton topic={`${o.number} ${name(o)}`} />,
    },
  ];

  return (
    <div className="overflow-x-auto" data-testid="orders-table">
      <DataTable
        columns={columns}
        rows={orders}
        rowKey={(o) => o.number}
        initialSort={{ columnId: "status", dir: "asc" }}
      />
    </div>
  );
}
