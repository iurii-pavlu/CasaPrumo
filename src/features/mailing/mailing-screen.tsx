"use client";

import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { TriangleAlert } from "lucide-react";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { inCity, useCityFilter } from "@/components/shell/city-filter";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { company } from "@/demo/company";
import type { MailingLogEntry } from "@/demo/mailing";
import { buildClientRows, matchesSegment, segmentFromParams } from "@/features/orders/segments";
import type { MailingData } from "./data";
import { buildQueue, logEntry, markSent, nextToOpen, openChat, waDigits, type QueueItem } from "./logic";
import { LogTab } from "./log-tab";
import { QueueTab } from "./queue-tab";
import { TemplatesTab } from "./templates-tab";

const tabIds = ["templates", "queue", "log"] as const;
type TabId = (typeof tabIds)[number];
const segmentKeys = ["city", "lastOrder", "birthMonth", "service", "spend", "tags", "consent"];

/**
 * Mailing (S-20, docs/03_screens.md; A-31): Шаблоны · Очередь · Журнал отправок.
 * Phase A prepares wa.me click-to-chat links only (docs/PLANNER_DEV.md §5.10):
 * the owner opens each chat on the phone, sends it there and marks it here.
 * Clients without marketing consent never enter the queue (LGPD).
 */
export function MailingScreen({ data }: { data: MailingData }) {
  const { clients, orders, clientRecords, orderServices, templates } = data;
  const t = useTranslations("mailing");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [city] = useCityFilter();

  const fromClients = segmentKeys.some((k) => params.has(k));
  const segment = useMemo(() => segmentFromParams(new URLSearchParams(params.toString())), [params]);
  // The segment keeps clients without consent so that the queue can name how many are left out;
  // buildQueue takes consented clients only, whatever the URL said (`consent=no` included).
  const rows = useMemo(
    () =>
      buildClientRows(
        clients.filter((c) => inCity(city, c.cityId)),
        orders,
        { records: clientRecords, orderServices },
      ).filter((r) => matchesSegment(r, { ...segment, consent: "any" })),
    [city, segment, clients, orders, clientRecords, orderServices],
  );

  const [templateCode, setTemplateCode] = useState(templates[0]?.code ?? "");
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [log, setLog] = useState<MailingLogEntry[]>(() => [...data.log]);

  const tabParam = params.get("tab");
  const tab: TabId = (tabIds as readonly string[]).includes(tabParam ?? "")
    ? (tabParam as TabId)
    : fromClients
      ? "queue"
      : "templates";
  const setTab = (next: string) => {
    const sp = new URLSearchParams(params);
    sp.set("tab", next);
    router.replace(`${pathname}?${sp.toString()}`, { scroll: false });
  };

  const template = templates.find((tpl) => tpl.code === templateCode) ?? templates[0];
  const addLog = (item: QueueItem, status: MailingLogEntry["status"]) => {
    setLog((list) => [...list, logEntry(item, status, company.now, list.length + 1)]);
  };

  const prepare = () => {
    if (!template) return;
    const next = buildQueue(rows, template);
    setQueue(next);
    toast(t("queue.toast.prepared", { count: next.length, code: template.code }));
  };
  const open = (item: QueueItem) => {
    setQueue((list) => openChat(list, item.clientId));
    addLog(item, "opened");
    toast(t("queue.toast.opened", { name: item.firstName, link: `wa.me/${waDigits(item.phoneMasked)}` }));
  };
  const openNext = () => {
    const item = nextToOpen(queue);
    if (item) open(item);
  };
  const sent = (item: QueueItem) => {
    setQueue((list) => markSent(list, item.clientId));
    addLog(item, "sent_marked");
  };
  const pickTemplate = (code: string) => {
    setTemplateCode(code);
    setTab("queue");
  };

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-3">
          <SkeletonBlock className="h-20" />
          <SkeletonBlock className="h-10 w-72" />
          <SkeletonBlock className="h-64" />
        </div>
      }
      empty={{ text: t("empty") }}
      isEmpty={templates.length === 0}
      errorText={t("error")}
    >
      <div className="flex flex-col gap-3" data-testid="mailing">
        <Card className="gap-2 p-4">
          <h1 className="text-lg font-semibold">{t("title")}</h1>
          <p
            role="note"
            className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-[13px] font-semibold"
            data-testid="mailing-banner"
          >
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {t("banner")}
          </p>
          <p className="text-xs text-muted-foreground">{t("consentRule")}</p>
        </Card>

        <Tabs value={tab} onValueChange={setTab} className="gap-3">
          <div className="overflow-x-auto">
            <TabsList>
              {tabIds.map((id) => (
                <TabsTrigger key={id} value={id}>
                  {t(`tabs.${id}`)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <TabsContent value="templates">
            <TemplatesTab templates={templates} onUse={pickTemplate} />
          </TabsContent>
          <TabsContent value="queue">
            <QueueTab
              rows={rows}
              segment={segment}
              fromClients={fromClients}
              templates={templates}
              templateCode={template?.code ?? ""}
              onTemplateChange={setTemplateCode}
              queue={queue}
              onPrepare={prepare}
              onOpen={open}
              onOpenNext={openNext}
              onSent={sent}
            />
          </TabsContent>
          <TabsContent value="log">
            <LogTab entries={log} clients={clients} />
          </TabsContent>
        </Tabs>
      </div>
    </ScreenState>
  );
}
