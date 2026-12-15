"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { company } from "@/demo/company";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import { formatBp, toPricingSettings } from "@/features/settings/company-logic";
import { useCompanySettings } from "@/features/settings/use-company-settings";
import { calculateQuote } from "./calc";
import type { QuoteSource } from "./data";
import { getQuoteContext, initialDraft, quoteHref, withCompanyTravel } from "./model";
import { inputFor, weekdayName } from "./use-quote";
import { useActivePriceStep } from "./use-active-price-step";
import { useSavedDraft } from "./use-saved-draft";

/**
 * Client document text, always PT-BR (CLAUDE.md: client-facing texts in
 * Brazilian Portuguese). Phase B renders the same layout with react-pdf.
 */
const pdf = {
  title: "Orçamento",
  client: "Cliente",
  city: "Cidade",
  issued: "Emitido em",
  validUntil: "Válido até",
  service: "Serviço",
  qty: "Qtd.",
  unit: "Valor unit.",
  sum: "Total",
  highCeiling: (pct: string) => `Pé-direito acima de 3,2 m (+${pct}%)`,
  porcelain: (n: number) => `Furação em porcelanato (${n} ${n === 1 ? "ponto" : "pontos"})`,
  urgent: (pct: string) => `Atendimento urgente (+${pct}%)`,
  travel: (weekday: string) => `Deslocamento (${weekday})`,
  free: "Grátis",
  total: "Total",
  payment: "Pagamento via Pix após a instalação.",
  footer: "Casa Prumo · Instalações em Blumenau e Balneário Camboriú, SC",
  cities: { blumenau: "Blumenau", "balneario-camboriu": "Balneário Camboriú" } as Record<string, string>,
};

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function QuotePdfPreview({ source }: { source: QuoteSource }) {
  const { id } = source;
  const t = useTranslations("quote");
  const [weekStep] = useActivePriceStep();
  const [companySettings] = useCompanySettings();
  const [saved] = useSavedDraft(id);
  const ctx = withCompanyTravel(getQuoteContext(source, weekStep), companySettings);
  const settings = toPricingSettings(companySettings);
  const draft = saved ?? initialDraft(ctx.seed);
  const totals = calculateQuote(inputFor(ctx, draft), settings);
  const m = draft.modifiers;
  const rows: [string, string][] = [
    ...(m.highCeiling
      ? [
          [pdf.highCeiling(formatBp(settings.highCeilingBp)), formatMoney(totals.highCeilingCents)] as [
            string,
            string,
          ],
        ]
      : []),
    ...(m.porcelainPoints > 0
      ? [[pdf.porcelain(m.porcelainPoints), formatMoney(totals.porcelainCents)] as [string, string]]
      : []),
    ...(m.urgent
      ? [[pdf.urgent(formatBp(settings.urgentBp)), formatMoney(totals.urgentCents)] as [string, string]]
      : []),
    [
      pdf.travel(weekdayName(ctx.seed.travel.date, "pt-BR")),
      totals.travelFeeCents ? formatMoney(totals.travelFeeCents) : pdf.free,
    ],
  ];

  return (
    <div className="min-h-dvh bg-page px-4 py-6 print:bg-white print:p-0">
      <div className="mx-auto flex max-w-[794px] flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <Button variant="ghost" asChild>
            <Link href={quoteHref(ctx.order.number)}>{t("pdfBack")}</Link>
          </Button>
          <span className="text-xs text-muted-foreground">{t("pdfPreviewNote")}</span>
          <Button variant="outline" onClick={() => window.print()}>
            {t("pdfPrint")}
          </Button>
        </div>

        <article
          lang="pt-BR"
          className="flex flex-col gap-6 rounded-lg bg-white p-6 text-sm text-ink shadow-[0_8px_32px_rgba(16,28,40,0.12)] md:p-12 print:shadow-none"
          data-testid="quote-pdf"
        >
          <header className="flex items-start justify-between gap-4 border-b border-border pb-5">
            <div className="flex flex-col">
              <span className="text-lg font-bold tracking-[0.12em]">CASA PRUMO</span>
              <span className="text-xs text-muted-foreground">Instalações premium</span>
            </div>
            <div className="text-right">
              <h1 className="text-2xl font-bold">
                {pdf.title} {ctx.order.number}
              </h1>
              <p className="text-muted-foreground">
                {pdf.issued} {formatDate(company.today)} · {pdf.validUntil}{" "}
                {formatDate(addDays(company.today, settings.validityDays))}
              </p>
            </div>
          </header>

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">{pdf.client}</dt>
            <dd className="font-semibold">{ctx.client.firstName}</dd>
            <dt className="text-muted-foreground">{pdf.city}</dt>
            <dd>{pdf.cities[ctx.order.cityId] ?? ctx.order.cityId}</dd>
          </dl>

          <table className="w-full">
            <thead className="border-b border-border text-left text-xs text-muted-foreground uppercase">
              <tr>
                <th className="py-2 font-semibold">{pdf.service}</th>
                <th className="py-2 text-center font-semibold">{pdf.qty}</th>
                <th className="py-2 text-right font-semibold">{pdf.unit}</th>
                <th className="py-2 text-right font-semibold">{pdf.sum}</th>
              </tr>
            </thead>
            <tbody>
              {totals.lines.map((l, i) => (
                <tr key={i} className="border-b border-border">
                  <td className="py-2">
                    {l.service.name["pt-BR"]}
                    {l.item.note ? `, ${l.item.note["pt-BR"]}` : ""}
                  </td>
                  <td className="py-2 text-center tabular-nums">{l.item.qty}</td>
                  <td className="py-2 text-right tabular-nums">{formatMoney(l.unitPriceCents)}</td>
                  <td className="py-2 text-right tabular-nums">{formatMoney(l.sumCents)}</td>
                </tr>
              ))}
              {rows.map(([label, value]) => (
                <tr key={label} className="border-b border-border text-ink-soft">
                  <td className="py-2" colSpan={3}>
                    {label}
                  </td>
                  <td className="py-2 text-right tabular-nums">{value}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td className="pt-4 text-base font-semibold" colSpan={3}>
                  {pdf.total}
                </td>
                <td className="pt-4 text-right text-xl font-bold tabular-nums" data-testid="pdf-total">
                  {formatMoney(totals.totalCents)}
                </td>
              </tr>
            </tfoot>
          </table>

          <p className="text-ink-soft">{pdf.payment}</p>
          <footer className="border-t border-border pt-4 text-xs text-muted-foreground">{pdf.footer}</footer>
        </article>
      </div>
    </div>
  );
}
