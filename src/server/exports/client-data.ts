/**
 * LGPD art. 18 export of one client (S-05 «Экспорт данных клиента»): the
 * client's details, consent and orders as JSON, built on the server from the
 * Orders repository and journalled by the export service (B-06a).
 */
import type { OrdersData } from "@/features/orders/data";
import { buildClientRows, clientExport } from "@/features/orders/segments";
import type { ExportFile } from "@/server/audit/export";
import type { DataSource } from "@/server/repositories/types";

/** "casa-prumo-client-fernanda-2026-12-07.json" (the demo id without "c-"). */
export function clientDataFileName(clientId: string, day: string): string {
  return `casa-prumo-client-${clientId.replace(/^c-/, "")}-${day}.json`;
}

/** The client's JSON file, or null when there is no such client. */
export function clientDataFile(
  data: OrdersData,
  clientId: string,
  day: string,
  source: DataSource = "demo",
): ExportFile<string> | null {
  const client = data.clients.find((c) => c.id === clientId);
  if (!client) return null;
  const [row] = buildClientRows([client], data.orders, {
    records: data.clientRecords,
    orderServices: data.orderServices,
  });
  const content = clientExport(row, data.orders, {
    address: data.clientProfiles[clientId]?.address,
    place: data.clientPlaces?.[clientId],
    exportedAt: day,
    demo: source === "demo",
    photoConsents: data.photoConsents,
  });
  return { content, rowCount: 1 + data.orders.filter((o) => o.clientId === clientId).length };
}
