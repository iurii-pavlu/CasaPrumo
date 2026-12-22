import type { CityId, LocalizedText } from "./types";

/**
 * B2B partners behind Partners (S-19, A-30). Columns follow docs/BACKEND.md §2
 * `partners` (type, contact, commission_bp, price_list_id, status) and
 * `clients.partner_id`. Invented, LGPD-safe: names, people and phones are made
 * up, phones are masked. Two partners are active, matching the Goals key
 * result "Партнёры: дизайнеры и салоны 2 / 5".
 */

export const partnerTypes = ["designer", "architect", "curtainShop", "store", "factory"] as const;
export type PartnerType = (typeof partnerTypes)[number];

export const partnerStatuses = ["active", "prospect", "paused"] as const;
export type PartnerStatus = (typeof partnerStatuses)[number];

export interface PartnerContract {
  /** ISO date the terms were agreed. */
  since: string;
  /**
   * `partners.commission_bp`: 1000 bp = 10% of the partner order. Null when
   * the reader may not see it: the rate is the owner's (B-42), so the
   * database repository leaves it out for every other role.
   */
  commissionBp: number | null;
  /** `partners.price_list_id`: the partner's clients get the B2B column of the price list. */
  b2bPrices: boolean;
  note: LocalizedText;
}

export interface Partner {
  id: string;
  name: string;
  type: PartnerType;
  status: PartnerStatus;
  /** Null when no city was recorded (`partners.city_id` is optional). */
  cityId: CityId | null;
  contactName: string;
  /** Masked demo phone, never a real number. */
  phoneMasked: string;
  /** Agreed terms; null while the partner is a prospect without a contract. */
  contract: PartnerContract | null;
  /** Next step or last contact, as typed by the owner. */
  note: LocalizedText;
}

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

export const partners: readonly Partner[] = [
  {
    id: "studio-linha",
    name: "Studio Linha",
    type: "designer",
    status: "active",
    cityId: "blumenau",
    contactName: "Paula",
    phoneMasked: "+55 47 3····-0920",
    contract: {
      since: "2026-11-20",
      commissionBp: 1_000,
      b2bPrices: true,
      note: t(
        "Клиенты студии получают B2B-цены; студия сама заказывает монтаж для своих проектов",
        "Clientes do estúdio recebem preços B2B; o estúdio também encomenda instalações para os seus projetos",
      ),
    },
    note: t("Заявка #0152 на 6 рулонных штор", "Pedido #0152 de 6 cortinas rolô"),
  },
  {
    id: "bruna-arquitetura",
    name: "Bruna Teixeira Arquitetura",
    type: "architect",
    status: "active",
    cityId: "blumenau",
    contactName: "Bruna",
    phoneMasked: "+55 47 9····-3150",
    contract: {
      since: "2026-11-28",
      commissionBp: 800,
      b2bPrices: true,
      note: t("Рекомендует нас клиентам на этапе ремонта", "Indica a gente aos clientes na fase de obra"),
    },
    note: t("Замер у Helena назначен", "Visita técnica da Helena agendada"),
  },
  {
    id: "cortinas-vale",
    name: "Cortinas Vale",
    type: "curtainShop",
    status: "prospect",
    cityId: "blumenau",
    contactName: "Rogério",
    phoneMasked: "+55 47 3····-4471",
    contract: null,
    note: t(
      "Встреча 10/12: показать B2B-прайс на установку карнизов",
      "Reunião 10/12: mostrar a tabela B2B de instalação de trilhos",
    ),
  },
  {
    id: "casa-mar-decor",
    name: "Casa Mar Decor",
    type: "store",
    status: "prospect",
    cityId: "balneario-camboriu",
    contactName: "Simone",
    phoneMasked: "+55 47 3····-2286",
    contract: null,
    note: t("Ждём ответа на предложение от 03/12", "Aguardando resposta à proposta de 03/12"),
  },
  {
    id: "persianas-sul",
    name: "Persianas Sul",
    type: "factory",
    status: "paused",
    cityId: "balneario-camboriu",
    contactName: "Márcio",
    phoneMasked: "+55 47 3····-9054",
    contract: null,
    note: t(
      "Пауза до февраля: фабрика пересматривает монтажных партнёров",
      "Pausa até fevereiro: a fábrica está revendo os parceiros de instalação",
    ),
  },
];

/**
 * `clients.partner_id`: clients that came through a partner. Studio Linha is
 * also a client itself (its own order #0152); Larissa came through the studio,
 * Helena through the architect.
 */
export const clientPartner: Readonly<Record<string, string>> = {
  "c-studio-linha": "studio-linha",
  "c-larissa": "studio-linha",
  "c-helena": "bruna-arquitetura",
};
