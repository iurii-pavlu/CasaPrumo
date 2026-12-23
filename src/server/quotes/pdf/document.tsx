/**
 * The client quote as a PDF (B-16, docs/BACKEND.md §4.2): one A4 page in
 * PT-BR with the company's data, the services, extras, travel, the total and
 * the validity date. The layout follows the Phase A preview
 * (`src/features/quote/quote-pdf.tsx`) and its text (`pdf-text.ts`).
 * Built-in Helvetica covers Portuguese letters, so no font is downloaded.
 */
import { Document, Font, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { quotePdfText as t } from "@/features/quote/pdf-text";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import type { CompanyFacts, QuotePdfData } from "./data";

// Words are never split with a hyphen: a split price or name reads as a typo.
Font.registerHyphenationCallback((word) => [word]);

const ink = "#24302c";
const soft = "#4a5660";
const muted = "#5b6670";
const border = "#e1e6ea";

const s = StyleSheet.create({
  page: {
    paddingTop: 48,
    paddingBottom: 64,
    paddingHorizontal: 48,
    fontFamily: "Helvetica",
    fontSize: 10,
    color: ink,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: border,
    paddingBottom: 16,
    marginBottom: 18,
  },
  brand: { fontFamily: "Helvetica-Bold", fontSize: 15, letterSpacing: 2 },
  small: { fontSize: 8.5, color: muted, marginTop: 2 },
  title: { fontFamily: "Helvetica-Bold", fontSize: 18, textAlign: "right" },
  dates: { fontSize: 9, color: muted, textAlign: "right", marginTop: 4 },
  facts: { flexDirection: "row", marginBottom: 3 },
  factLabel: { width: 60, color: muted },
  factValue: { fontFamily: "Helvetica-Bold" },
  table: { marginTop: 18 },
  row: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: border, paddingVertical: 6 },
  head: { fontFamily: "Helvetica-Bold", fontSize: 8, color: muted, textTransform: "uppercase" },
  colService: { flexGrow: 1, flexShrink: 1, paddingRight: 8 },
  colQty: { width: 44, flexShrink: 0, textAlign: "center" },
  colUnit: { width: 80, flexShrink: 0, textAlign: "right" },
  colSum: { width: 84, flexShrink: 0, textAlign: "right" },
  extra: { color: soft },
  totalRow: { flexDirection: "row", paddingTop: 12, alignItems: "flex-end" },
  totalLabel: { flexGrow: 1, fontFamily: "Helvetica-Bold", fontSize: 12 },
  totalValue: { fontFamily: "Helvetica-Bold", fontSize: 16, textAlign: "right" },
  note: { marginTop: 18, color: soft, lineHeight: 1.4 },
  footer: {
    position: "absolute",
    bottom: 28,
    left: 48,
    right: 48,
    borderTopWidth: 1,
    borderTopColor: border,
    paddingTop: 8,
    flexDirection: "row",
    justifyContent: "space-between",
    fontSize: 8,
    color: muted,
  },
});

/** "12345678000190" → "12.345.678/0001-90". */
export function formatCnpj(digits: string): string {
  return digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
}

/** The company lines under the brand: legal name, CNPJ, contacts, city (only what is set). */
export function companyLines(company: CompanyFacts): string[] {
  return [
    company.legalName,
    company.cnpj ? `${t.cnpj} ${formatCnpj(company.cnpj)}` : undefined,
    [company.phone, company.email].filter(Boolean).join(" · ") || undefined,
    company.city,
  ].filter((line): line is string => Boolean(line));
}

/** Rows between the services and the total: subtotal, extras, minimum top-up and travel, as label and amount. */
export function summaryRows(data: QuotePdfData): [string, string][] {
  return [
    [t.subtotal, formatMoney(data.subtotalCents)],
    ...(data.extras.length > 0
      ? [[`${t.extras}: ${data.extras.join("; ")}`, formatMoney(data.modifiersCents)] as [string, string]]
      : []),
    ...(data.minimum
      ? [
          [t.minimumTopUp(formatMoney(data.minimum.orderCents)), formatMoney(data.minimum.topUpCents)] as [
            string,
            string,
          ],
        ]
      : []),
    [t.travelPlain, data.travelFeeCents > 0 ? formatMoney(data.travelFeeCents) : t.free],
  ];
}

export function QuotePdfDocument({ data }: { data: QuotePdfData }) {
  const title = `${t.title} ${data.orderNumber}`;
  return (
    <Document
      title={title}
      author={data.company.tradeName}
      subject={title}
      creator={data.company.tradeName}
      producer={data.company.tradeName}
      language="pt-BR"
    >
      <Page size="A4" style={s.page}>
        <View style={s.header}>
          <View>
            <Text style={s.brand}>{data.company.tradeName.toUpperCase()}</Text>
            <Text style={s.small}>{t.tagline}</Text>
            {companyLines(data.company).map((line) => (
              <Text key={line} style={s.small}>
                {line}
              </Text>
            ))}
          </View>
          <View>
            <Text style={s.title}>{title}</Text>
            <Text style={s.dates}>{`${t.issued} ${formatDate(data.issuedOn)}`}</Text>
            <Text style={s.dates}>{`${t.validUntil} ${formatDate(data.validUntil)}`}</Text>
          </View>
        </View>

        <View style={s.facts}>
          <Text style={s.factLabel}>{t.client}</Text>
          <Text style={s.factValue}>{data.clientName}</Text>
        </View>
        <View style={s.facts}>
          <Text style={s.factLabel}>{t.city}</Text>
          <Text>{data.cityName}</Text>
        </View>

        <View style={s.table}>
          <View style={[s.row, s.head]} fixed>
            <Text style={s.colService}>{t.service}</Text>
            <Text style={s.colQty}>{t.qty}</Text>
            <Text style={s.colUnit}>{t.unit}</Text>
            <Text style={s.colSum}>{t.sum}</Text>
          </View>
          {data.lines.map((line, i) => (
            <View key={i} style={s.row} wrap={false}>
              <Text style={s.colService}>{line.description}</Text>
              <Text style={s.colQty}>{line.perSquareMeter ? t.squareMeters(line.qty) : line.qty}</Text>
              <Text style={s.colUnit}>
                {line.perSquareMeter
                  ? t.perSquareMeter(formatMoney(line.unitPriceCents))
                  : formatMoney(line.unitPriceCents)}
              </Text>
              <Text style={s.colSum}>{formatMoney(line.sumCents)}</Text>
            </View>
          ))}
          {summaryRows(data).map(([label, value]) => (
            <View key={label} style={[s.row, s.extra]} wrap={false}>
              <Text style={s.colService}>{label}</Text>
              <Text style={s.colSum}>{value}</Text>
            </View>
          ))}
          <View style={s.totalRow} wrap={false}>
            <Text style={s.totalLabel}>{t.total}</Text>
            <Text style={s.totalValue}>{formatMoney(data.totalCents)}</Text>
          </View>
        </View>

        <Text style={s.note}>{data.washing ? t.paymentWashing : t.payment}</Text>
        <Text style={s.note}>{t.validity(formatDate(data.validUntil))}</Text>

        <View style={s.footer} fixed>
          <Text>{t.footer}</Text>
          <Text render={({ pageNumber, totalPages }) => t.page(pageNumber, totalPages)} />
        </View>
      </Page>
    </Document>
  );
}
