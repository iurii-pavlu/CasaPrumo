/**
 * Text of the client quote document, always PT-BR (CLAUDE.md: client-facing
 * texts in Brazilian Portuguese). The Phase A preview page and the server PDF
 * (B-16, react-pdf) both read it, so the two never drift apart.
 */
export const quotePdfText = {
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
  /** A quote with washing (B-50): not everything in it is installed. */
  paymentWashing: "Pagamento via Pix após a conclusão do serviço.",
  /** Quantity and unit price of a service sold by area. */
  squareMeters: (qty: number) => `${qty} m²`,
  perSquareMeter: (price: string) => `${price}/m²`,
  footer: "Casa Prumo · Instalações em Blumenau e Balneário Camboriú, SC",
  cities: { blumenau: "Blumenau", "balneario-camboriu": "Balneário Camboriú" } as Record<string, string>,
  // Server PDF (B-16): the quote keeps one total for the extras, so they share one line.
  tagline: "Instalações premium",
  subtotal: "Subtotal dos serviços",
  extras: "Adicionais",
  /** Brings an order with washing up to its minimum (B-50). */
  minimumTopUp: (minimum: string) => `Complemento do pedido mínimo (${minimum})`,
  highCeilingShort: "pé-direito acima de 3,2 m",
  porcelainShort: (n: number) => `furação em porcelanato (${n} ${n === 1 ? "ponto" : "pontos"})`,
  urgentShort: "atendimento urgente",
  travelPlain: "Deslocamento",
  cnpj: "CNPJ",
  validity: (date: string) =>
    `Este orçamento é válido até ${date}. Depois dessa data, os valores podem mudar.`,
  page: (n: number, total: number) => `Página ${n} de ${total}`,
} as const;
