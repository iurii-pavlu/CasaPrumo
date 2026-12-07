"use client";

/* Developer-only page: sample texts are demo content, not product copy. */
import { useState } from "react";
import { useLocale } from "next-intl";
import { toast } from "sonner";
import { DataTable, TabbedTables, type Column } from "@/components/blocks/data-table";
import { Drawer } from "@/components/blocks/drawer";
import { EventCard } from "@/components/blocks/event-card";
import { KpiTile } from "@/components/blocks/kpi-tile";
import { KrProgress, ScoreChip } from "@/components/blocks/kr-progress";
import { MaskedValue } from "@/components/blocks/masked-value";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { SmallNValue } from "@/components/blocks/small-n-value";
import { StatusChip } from "@/components/blocks/status-chip";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { formatMoneyWhole } from "@/lib/format";

interface ChannelRow {
  channel: string;
  spendCents: number;
  leads: number;
  quotes: number;
}

const channelRows: ChannelRow[] = [
  { channel: "Instagram Ads", spendCents: 42_000, leads: 9, quotes: 4 },
  { channel: "Google Maps", spendCents: 0, leads: 3, quotes: 2 },
  { channel: "Indicação", spendCents: 0, leads: 2, quotes: 2 },
];

const columns: Column<ChannelRow>[] = [
  { id: "channel", header: "Канал", cell: (r) => r.channel, sortValue: (r) => r.channel },
  {
    id: "spend",
    header: "Расход",
    align: "right",
    cell: (r) => formatMoneyWhole(r.spendCents),
    sortValue: (r) => r.spendCents,
  },
  { id: "leads", header: "Лиды", align: "right", cell: (r) => r.leads, sortValue: (r) => r.leads },
  {
    id: "conv",
    header: "Лид → смета",
    align: "right",
    cell: (r) => <SmallNValue numerator={r.quotes} denominator={r.leads} minN={5} />,
    sortValue: (r) => r.quotes / r.leads,
  },
];

export function BlocksShowcase() {
  const locale = useLocale();
  const [drawerOpen, setDrawerOpen] = useState(false);
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 p-4 md:p-6">
      <h1 className="text-2xl font-bold">Shared blocks · Casa Prumo</h1>
      <p className="text-sm text-muted-foreground">
        Add ?state=loading, ?state=empty or ?state=error to see the screen states.
      </p>

      <ScreenState
        skeleton={
          <div className="grid gap-3 md:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <SkeletonBlock key={i} />
            ))}
          </div>
        }
        empty={{ text: "Пока нет заявок", action: { label: "+ Новая заявка" } }}
      >
        <section className="grid gap-3 sm:grid-cols-2 md:grid-cols-4" data-testid="kpi-strip">
          <KpiTile label="Лиды за неделю" value="14" sub="+3 к прошлой" delta={3} />
          <KpiTile label="Конверсия в смету" value="36%" sub="цель 25%" />
          <KpiTile label="Средний чек · спринт" value="R$ 812" sub="цель R$ 750" />
          <KpiTile label="CAC" value="R$ 47" sub="+R$ 6" delta={6} goodDirection="down" />
        </section>

        <section className="grid gap-3 md:grid-cols-2">
          <Card className="p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <CardLabel>Цель 1 · Заказы</CardLabel>
                <h2 className="text-base font-semibold">25 оплаченных заказов</h2>
              </div>
              <ScoreChip score={0.64} locale={locale} />
            </div>
            <KrProgress label="Оплаченные заказы" valueText="7 / 25" progress={7 / 25} />
            <KrProgress label="Средний чек" valueText="R$ 812 / R$ 750" progress={812 / 750} />
            <KrProgress label="Отзывы 5★" valueText="4 / 15" progress={4 / 15} tone="gold" />
          </Card>
          <div className="flex flex-col gap-2">
            <EventCard
              type="lead"
              when="07/12 · 16:20"
              text="Marcos, Blumenau: карниз в нишу"
              action={{ label: "Ответить" }}
            />
            <EventCard
              type="pix"
              when="07/12 · 11:14"
              text="Pix R$ 980,00 · Beatriz"
              action={{ label: "Открыть" }}
            />
            <EventCard type="risk" when="07/12" text="KR «Отзывы 5★» отстаёт: 4 из 15" />
            <EventCard
              type="complaint"
              when="06/12"
              text="Roberto: монтажник опоздал на 40 мин"
              action={{ label: "Кейс" }}
            />
            <EventCard type="review" when="05/12" text="Fernanda оставила 5★ в Google" />
          </div>
        </section>

        <Card className="p-4">
          <TabbedTables
            tabs={[
              {
                id: "channels",
                label: "Каналы",
                content: (
                  <DataTable
                    columns={columns}
                    rows={channelRows}
                    rowKey={(r) => r.channel}
                    initialSort={{ columnId: "leads", dir: "desc" }}
                    totals={{ channel: "Итого", spend: formatMoneyWhole(42_000), leads: 14 }}
                    footnote="Лид → смета = сметы / лиды; серым — меньше 5 лидов."
                  />
                ),
              },
              { id: "campaigns", label: "Кампании", content: <p className="text-sm">—</p> },
            ]}
          />
        </Card>

        <section className="flex flex-wrap items-center gap-3">
          <StatusChip tone="neutral">в работе</StatusChip>
          <StatusChip tone="green">готово</StatusChip>
          <StatusChip tone="amber">ждём пропуск</StatusChip>
          <StatusChip tone="red">просрочено</StatusChip>
          <MaskedValue kind="phone" value="+5547991232218" />
          <MaskedValue kind="secret" value="sk-demo-000000a91f" />
          <Button variant="outline" onClick={() => setDrawerOpen(true)}>
            Drawer
          </Button>
          <Button variant="outline" onClick={() => toast("Черновик сохранён")}>
            Toast
          </Button>
        </section>
      </ScreenState>

      <Drawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        title="Ana Ribeiro"
        description="Balneário Camboriú · Pioneiros"
      >
        <p className="text-sm">
          Телефон: <MaskedValue kind="phone" value="+5547991232218" />
        </p>
      </Drawer>
    </main>
  );
}
