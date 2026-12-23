"use client";

import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { TriangleAlert } from "lucide-react";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { inCity, useCityFilter } from "@/components/shell/city-filter";
import { ReadOnlyNote, useCanEdit } from "@/components/shell/module-access";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { company } from "@/demo/company";
import type { MailingLogEntry, MailingTemplate } from "@/demo/mailing";
import {
  buildClientRows,
  mailingRecipients,
  matchesSegment,
  segmentFromParams,
} from "@/features/orders/segments";
import {
  markMailingSentAction,
  openMailingChatAction,
  prepareMailingAction,
  saveTemplateAction,
  setTemplateActiveAction,
  type OpenMailingChatResult,
  type PrepareMailingResult,
} from "./actions";
import type { MailingData } from "./data";
import {
  buildQueue,
  logEntry,
  markSent,
  nextToOpen,
  openChat,
  saoPauloNow,
  waDigits,
  type QueueItem,
} from "./logic";
import { LogTab } from "./log-tab";
import { QueueTab } from "./queue-tab";
import { TemplateDialog } from "./template-dialog";
import { parseTemplateDraft, type TemplateDraft } from "./template-rules";
import { TemplatesTab } from "./templates-tab";

const tabIds = ["templates", "queue", "log"] as const;
type RefusalStatus = Exclude<PrepareMailingResult["status"] | OpenMailingChatResult["status"], "ok" | "demo">;
type TabId = (typeof tabIds)[number];
const segmentKeys = ["city", "lastOrder", "birthMonth", "service", "spend", "tags", "consent"];

/**
 * Mailing (S-20, docs/03_screens.md; A-31): Шаблоны · Очередь · Журнал отправок.
 * Phase A prepares wa.me click-to-chat links only (docs/PLANNER_DEV.md §5.10):
 * the owner opens each chat on the phone, sends it there and marks it here.
 * Clients without marketing consent never enter the queue (LGPD).
 * With the database (B-35a) the queue is kept on the server: the screen sends
 * the segment's client ids, the server prepares the chats (consent read again)
 * and returns each wa.me link only when its chat is opened.
 */
export function MailingScreen({ data }: { data: MailingData }) {
  const { clients, orders, clientRecords, orderServices } = data;
  const t = useTranslations("mailing");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [city] = useCityFilter();
  const canEdit = useCanEdit("mailing");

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

  const [templates, setTemplates] = useState<MailingTemplate[]>(() => [...data.templates]);
  const [archived, setArchived] = useState<MailingTemplate[]>(() => [...data.archived]);
  const [editing, setEditing] = useState<MailingTemplate | "new" | null>(null);
  const [saving, setSaving] = useState(false);
  const [templateCode, setTemplateCode] = useState(data.templates[0]?.code ?? "");
  const [queue, setQueue] = useState<QueueItem[]>(() => [...data.queue]);
  const [busy, setBusy] = useState(false);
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
    const at = data.onServer ? saoPauloNow() : company.now;
    setLog((list) => [...list, logEntry(item, status, at, list.length + 1)]);
  };
  /** A refusal from the server: the message, and the page's data again when the queue changed elsewhere. */
  const refused = (status: RefusalStatus, item?: QueueItem) => {
    toast.error(t(`queue.errors.${status}`, { name: item?.firstName ?? "" }));
    // A chat gone from the queue, or a client who withdrew consent, leaves the list here too.
    if (item && (status === "not_found" || status === "no_consent"))
      setQueue((list) => list.filter((i) => i.clientId !== item.clientId));
    if (status === "template_not_found") router.refresh();
  };

  const prepare = async () => {
    if (!template || busy) return;
    if (data.onServer) {
      setBusy(true);
      try {
        const ids = mailingRecipients(rows).map(({ client }) => client.id);
        const result = await prepareMailingAction(template.code, ids);
        if (result.status === "ok") {
          setQueue(result.queue);
          toast(
            result.skippedRecent > 0
              ? t("queue.toast.preparedSkipped", {
                  count: result.queue.length,
                  code: template.code,
                  recent: result.skippedRecent,
                })
              : t("queue.toast.prepared", { count: result.queue.length, code: template.code }),
          );
          return;
        }
        if (result.status !== "demo") return refused(result.status);
      } finally {
        setBusy(false);
      }
    }
    const next = buildQueue(rows, template);
    setQueue(next);
    toast(t("queue.toast.prepared", { count: next.length, code: template.code }));
  };
  const open = async (item: QueueItem) => {
    if (data.onServer && item.messageId) {
      // The tab opens now, while the tap still counts, so the browser does not block it.
      const tab = window.open("about:blank", "_blank");
      const result = await openMailingChatAction(item.messageId);
      if (result.status === "ok") {
        if (tab) tab.location.href = result.waLink;
        else window.open(result.waLink, "_self");
        setQueue((list) => openChat(list, item.clientId));
        addLog(item, "opened");
        return;
      }
      tab?.close();
      if (result.status !== "demo") return refused(result.status, item);
    }
    setQueue((list) => openChat(list, item.clientId));
    addLog(item, "opened");
    toast(t("queue.toast.opened", { name: item.firstName, link: `wa.me/${waDigits(item.phoneMasked)}` }));
  };
  const openNext = () => {
    const item = nextToOpen(queue);
    if (item) void open(item);
  };
  const sent = async (item: QueueItem) => {
    if (data.onServer && item.messageId) {
      const result = await markMailingSentAction(item.messageId);
      if (result.status !== "ok" && result.status !== "demo") return refused(result.status, item);
    }
    setQueue((list) => markSent(list, item.clientId));
    addLog(item, "sent_marked");
  };
  /** «Сохранить» in the template window: on the server with the database, on this page in the demo. */
  const saveTemplate = async (draft: TemplateDraft) => {
    const current = editing === "new" ? null : editing;
    let saved: MailingTemplate | null = null;
    if (data.onServer) {
      setSaving(true);
      try {
        const result = await saveTemplateAction(current?.id ?? null, draft);
        if (result.status === "ok") saved = result.template;
        else if (result.status === "unchanged") {
          setEditing(null);
          toast(t("edit.toast.unchanged", { code: current?.code ?? "" }));
          return;
        } else if (result.status !== "demo") return refused(result.status);
      } finally {
        setSaving(false);
      }
    }
    if (!saved) {
      const parsed = parseTemplateDraft(current ? { ...draft, code: current.code } : draft);
      if (!parsed.ok) return refused("invalid");
      const v = parsed.value;
      if (!current && [...templates, ...archived].some((tpl) => tpl.code === v.code))
        return refused("code_taken");
      saved = {
        code: v.code,
        name: { ru: v.nameRu, "pt-BR": v.namePt },
        purpose: { ru: v.purposeRu ?? "", "pt-BR": v.purposePt ?? "" },
        body: v.body,
        ...(v.promo !== null && { promo: v.promo }),
      };
    }
    const next = saved;
    setTemplates((list) =>
      current ? list.map((tpl) => (tpl.code === current.code ? next : tpl)) : [...list, next],
    );
    setEditing(null);
    toast(t(current ? "edit.toast.saved" : "edit.toast.created", { code: next.code }));
  };
  const setActive = async (tpl: MailingTemplate, active: boolean) => {
    if (data.onServer && tpl.id) {
      const result = await setTemplateActiveAction(tpl.id, active);
      if (result.status !== "ok" && result.status !== "demo") return refused(result.status);
    }
    if (active) {
      setArchived((list) => list.filter((x) => x.code !== tpl.code));
      setTemplates((list) => [...list, tpl]);
    } else {
      setTemplates((list) => list.filter((x) => x.code !== tpl.code));
      setArchived((list) => [...list, tpl]);
      // A queue already prepared keeps its chats; new chats need another template.
      if (templateCode === tpl.code) setTemplateCode(templates.find((x) => x.code !== tpl.code)?.code ?? "");
    }
    toast(t(active ? "edit.toast.restored" : "edit.toast.archived", { code: tpl.code }));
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
      isEmpty={false}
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
        <ReadOnlyNote page="mailing" />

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
            <TemplatesTab
              templates={templates}
              archived={archived}
              onUse={pickTemplate}
              {...(canEdit && {
                onNew: () => setEditing("new"),
                onEdit: setEditing,
                onArchive: (tpl: MailingTemplate) => void setActive(tpl, false),
                onRestore: (tpl: MailingTemplate) => void setActive(tpl, true),
              })}
            />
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
              onPrepare={() => void prepare()}
              canEdit={canEdit}
              preparing={busy}
              onOpen={(item) => void open(item)}
              onOpenNext={openNext}
              onSent={(item) => void sent(item)}
            />
          </TabsContent>
          <TabsContent value="log">
            <LogTab entries={log} clients={clients} />
          </TabsContent>
        </Tabs>
        <TemplateDialog
          editing={editing}
          saving={saving}
          onCancel={() => setEditing(null)}
          onSave={(draft) => void saveTemplate(draft)}
        />
      </div>
    </ScreenState>
  );
}
