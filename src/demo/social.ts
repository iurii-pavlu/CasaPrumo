import { deepFreeze } from "./freeze";
import type { LocalizedText } from "./types";

/**
 * Social (S-18, A-32): accounts, posts, post stats, followers and the media
 * library behind the calendar, the composer and the statistics. Shapes follow
 * docs/BACKEND.md §2 `social_accounts`, `social_posts`, `post_stats`. One
 * company profile per network serves both cities (as on Marketing).
 *
 * The posts of the week 30/11–06/12 add up to Marketing → Соцсети
 * (`socialWeek` in src/demo/marketing.ts): Instagram 3 posts, reach 4.210;
 * Facebook 2, reach 820; Google 1, reach 310. A test ties them.
 *
 * The video posts (YouTube Shorts, the timelapse and the TikTok draft) are
 * made by the content contractor (`contractor-content`, `authorId`).
 *
 * Invented, LGPD-safe: handles, texts and numbers are made up; photos are
 * placeholders that name the order they come from.
 */

const t = (ru: string, pt: string): LocalizedText => ({ ru, "pt-BR": pt });

export const socialNetworks = ["instagram", "facebook", "googleBusiness", "tiktok", "youtube"] as const;
export type SocialNetworkId = (typeof socialNetworks)[number];

/** Brand colour of each network: chip borders and dots (text on chips stays ink). */
export const networkColor: Record<SocialNetworkId, string> = {
  instagram: "#C13584",
  facebook: "#1877F2",
  googleBusiness: "#34A853",
  tiktok: "#111111",
  youtube: "#E62117",
};

/**
 * What stops a network from working fully once its keys are set
 * (docs/PLANNER_DEV.md §5.8, "verify current limits in official docs"):
 * Google Business Profile API is granted on request, an unaudited TikTok app
 * posts privately only, YouTube uploads count against a daily API quota.
 */
export type AccountConstraint = "none" | "apiAccess" | "privateUntilAudit" | "uploadQuota";

/** Adapter of Settings → Интеграции that serves the account. */
export type SocialProvider = "meta" | "googleBusiness" | "tiktok" | "youtube";

export interface SocialAccount {
  network: SocialNetworkId;
  handle: string;
  provider: SocialProvider;
  /** Followers (subscribers on YouTube) on 07/12; null where the network has none (Google profile). */
  followers: number | null;
  constraint: AccountConstraint;
}

export const socialAccounts: readonly SocialAccount[] = deepFreeze([
  { network: "instagram", handle: "@casaprumo.sc", provider: "meta", followers: 1_284, constraint: "none" },
  { network: "facebook", handle: "Casa Prumo", provider: "meta", followers: 418, constraint: "none" },
  {
    network: "googleBusiness",
    handle: "Casa Prumo · Instalações",
    provider: "googleBusiness",
    followers: null,
    constraint: "apiAccess",
  },
  {
    network: "tiktok",
    handle: "@casaprumo",
    provider: "tiktok",
    followers: 312,
    constraint: "privateUntilAudit",
  },
  {
    network: "youtube",
    handle: "Casa Prumo",
    provider: "youtube",
    followers: 86,
    constraint: "uploadQuota",
  },
]);

/** Followers at the start of each week (Mondays); the last row is 07/12 and equals the accounts. */
export const followerWeeks: readonly {
  week: string;
  counts: Record<SocialNetworkId, number | null>;
}[] = deepFreeze([
  {
    week: "2026-11-02",
    counts: { instagram: 1_121, facebook: 402, googleBusiness: null, tiktok: 251, youtube: 71 },
  },
  {
    week: "2026-11-09",
    counts: { instagram: 1_148, facebook: 405, googleBusiness: null, tiktok: 262, youtube: 73 },
  },
  {
    week: "2026-11-16",
    counts: { instagram: 1_176, facebook: 409, googleBusiness: null, tiktok: 270, youtube: 76 },
  },
  {
    week: "2026-11-23",
    counts: { instagram: 1_203, facebook: 411, googleBusiness: null, tiktok: 283, youtube: 79 },
  },
  {
    week: "2026-11-30",
    counts: { instagram: 1_239, facebook: 414, googleBusiness: null, tiktok: 298, youtube: 82 },
  },
  {
    week: "2026-12-07",
    counts: { instagram: 1_284, facebook: 418, googleBusiness: null, tiktok: 312, youtube: 86 },
  },
]);

export type MediaKind = "photo" | "video";

/**
 * Photos and clips from finished jobs. A client's photo goes to social media
 * only with their consent (docs/BACKEND.md §10); Phase B keeps the flag on
 * the client and strips EXIF/GPS on upload.
 */
export interface SocialMedia {
  id: string;
  kind: MediaKind;
  orderNumber: string;
  label: LocalizedText;
  clientConsent: boolean;
}

export const socialMedia: readonly SocialMedia[] = deepFreeze([
  {
    id: "m-0147-after",
    kind: "photo",
    orderNumber: "#0147",
    label: t("Beatriz · 2 карниза в нишу, после", "Beatriz · 2 trilhos no cortineiro, depois"),
    clientConsent: true,
  },
  {
    id: "m-0147-video",
    kind: "video",
    orderNumber: "#0147",
    label: t("Beatriz · таймлапс монтажа, 40 с", "Beatriz · timelapse da instalação, 40 s"),
    clientConsent: true,
  },
  {
    id: "m-0148-after",
    kind: "photo",
    orderNumber: "#0148",
    label: t("Cláudia · жалюзи, 3 окна, после", "Cláudia · persianas, 3 janelas, depois"),
    clientConsent: false,
  },
  {
    id: "m-0131-after",
    kind: "photo",
    orderNumber: "#0131",
    label: t("Fernanda · ТВ и полка, после", "Fernanda · TV e prateleira, depois"),
    clientConsent: true,
  },
  {
    id: "m-0126-after",
    kind: "photo",
    orderNumber: "#0126",
    label: t("Mariana · рулонные шторы, после", "Mariana · cortinas rolô, depois"),
    clientConsent: true,
  },
]);

export const postStatuses = ["published", "scheduled", "draft"] as const;
export type PostStatus = (typeof postStatuses)[number];

/** `post_stats`; null where the network has no such counter (no saves on Facebook, no reach on YouTube). */
export interface PostStats {
  views: number;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  saves: number | null;
  shares: number | null;
}

export interface SocialPost {
  id: string;
  network: SocialNetworkId;
  status: PostStatus;
  /** Publish time in São Paulo, ISO with offset. */
  at: string;
  /** Short label for the calendar chip, in the owner's language. */
  title: LocalizedText;
  /** Post text, always PT-BR (client-facing). */
  text: string;
  mediaIds: readonly string[];
  /** TikTok from an unaudited app: visible to the account only. */
  privateOnly?: boolean;
  /** Published posts only. */
  stats?: PostStats;
  /**
   * `people[].id` of the content contractor who made the post; absent for the
   * company's own posts. A contractor sees only their posts (A-34b,
   * docs/BACKEND.md §7 row-level access).
   */
  authorId?: string;
}

const ctaWa = "Orçamento pelo WhatsApp, link na bio.";

export const socialPosts: readonly SocialPost[] = deepFreeze([
  // November, before the Marketing week.
  {
    id: "p-01",
    network: "instagram",
    status: "published",
    at: "2026-11-24T18:30:00-03:00",
    title: t("До/после: карниз в нише", "Antes/depois: trilho"),
    text: `Antes e depois: trilho no cortineiro de gesso, sem poeira e sem retrabalho. ${ctaWa}`,
    mediaIds: ["m-0126-after"],
    stats: { views: 2_410, reach: 1_520, likes: 96, comments: 7, saves: 21, shares: 5 },
  },
  {
    id: "p-02",
    authorId: "contractor-content",
    network: "youtube",
    status: "published",
    at: "2026-11-25T19:00:00-03:00",
    title: t('Shorts: ТВ 55" на стену', 'Shorts: TV 55" na parede'),
    text: 'TV 55" na parede com canaleta: cabos escondidos em 40 segundos.',
    mediaIds: ["m-0147-video"],
    stats: { views: 1_340, reach: null, likes: 41, comments: 3, saves: null, shares: 6 },
  },
  {
    id: "p-03",
    network: "facebook",
    status: "published",
    at: "2026-11-26T12:00:00-03:00",
    title: t("Рулонные шторы", "Cortinas rolô"),
    text: `Cortinas rolô instaladas no vão da janela, medidas no dia da visita. ${ctaWa}`,
    mediaIds: ["m-0126-after"],
    stats: { views: 610, reach: 430, likes: 18, comments: 2, saves: null, shares: 3 },
  },
  {
    id: "p-04",
    network: "instagram",
    status: "published",
    at: "2026-11-27T18:30:00-03:00",
    title: t("Как мы защищаем пол", "Como protegemos o piso"),
    text: "Lona no piso, propés e aspirador: a obra termina limpa. É o nosso padrão em cada visita.",
    mediaIds: ["m-0131-after"],
    stats: { views: 2_030, reach: 1_310, likes: 74, comments: 4, saves: 15, shares: 3 },
  },
  // Week 30/11–06/12: the Marketing → Соцсети figures.
  {
    id: "p-05",
    network: "instagram",
    status: "published",
    at: "2026-11-30T18:30:00-03:00",
    title: t("До/после: ТВ и полка", "Antes/depois: TV e prateleira"),
    text: `TV e prateleira flutuante em Blumenau: nível a laser, buchas certas para o drywall. ${ctaWa}`,
    mediaIds: ["m-0131-after"],
    stats: { views: 2_580, reach: 1_640, likes: 102, comments: 9, saves: 27, shares: 6 },
  },
  {
    id: "p-06",
    network: "facebook",
    status: "published",
    at: "2026-12-01T12:00:00-03:00",
    title: t("До/после: ТВ и полка", "Antes/depois: TV e prateleira"),
    text: `TV e prateleira flutuante em Blumenau: nível a laser, buchas certas para o drywall. ${ctaWa}`,
    mediaIds: ["m-0131-after"],
    stats: { views: 690, reach: 470, likes: 21, comments: 3, saves: null, shares: 2 },
  },
  {
    id: "p-07",
    network: "instagram",
    status: "published",
    at: "2026-12-02T18:30:00-03:00",
    title: t("3 ошибки с карнизом", "3 erros com trilho"),
    text: "3 erros comuns ao instalar trilho de cortina: bucha errada, trilho fora do nível e distância da parede. Salve para a sua obra.",
    mediaIds: ["m-0126-after"],
    stats: { views: 1_870, reach: 1_180, likes: 63, comments: 5, saves: 14, shares: 2 },
  },
  {
    id: "p-08",
    network: "googleBusiness",
    status: "published",
    at: "2026-12-03T10:00:00-03:00",
    title: t("Блуменау и Камбориу", "Blumenau e Camboriú"),
    text: "Atendemos Blumenau e Balneário Camboriú: cortinas, persianas, suportes de TV e montagem. Visita com orçamento na hora.",
    mediaIds: ["m-0131-after"],
    stats: { views: 310, reach: 310, likes: null, comments: null, saves: null, shares: null },
  },
  {
    id: "p-09",
    network: "facebook",
    status: "published",
    at: "2026-12-04T12:00:00-03:00",
    title: t("Отзыв клиента", "Avaliação de cliente"),
    text: "“Rápidos, limpos e pontuais.” Obrigado pela avaliação! Atendemos Blumenau e Balneário Camboriú.",
    mediaIds: [],
    stats: { views: 520, reach: 350, likes: 12, comments: 1, saves: null, shares: 1 },
  },
  {
    id: "p-10",
    network: "instagram",
    status: "published",
    at: "2026-12-05T11:00:00-03:00",
    title: t("Жалюзи: до/после", "Persianas: antes/depois"),
    text: `Persianas rolô em 3 janelas, instaladas em uma manhã. ${ctaWa}`,
    mediaIds: ["m-0126-after"],
    stats: { views: 2_240, reach: 1_390, likes: 88, comments: 6, saves: 19, shares: 4 },
  },
  // Mon 07/12 (today, 17:42) and later.
  {
    id: "p-11",
    network: "instagram",
    status: "published",
    at: "2026-12-07T10:00:00-03:00",
    title: t("Карнизы в BC", "Trilhos em BC"),
    text: `Dois trilhos no cortineiro em Balneário Camboriú, entregues hoje cedo. ${ctaWa}`,
    mediaIds: ["m-0147-after"],
    stats: { views: 910, reach: 640, likes: 37, comments: 2, saves: 8, shares: 1 },
  },
  {
    id: "p-12",
    authorId: "contractor-content",
    network: "instagram",
    status: "scheduled",
    at: "2026-12-09T18:30:00-03:00",
    title: t("Таймлапс монтажа", "Timelapse da instalação"),
    text: `40 segundos de uma instalação completa: proteção, furação, nível e limpeza. ${ctaWa}`,
    mediaIds: ["m-0147-video"],
  },
  {
    id: "p-13",
    authorId: "contractor-content",
    network: "facebook",
    status: "scheduled",
    at: "2026-12-09T18:30:00-03:00",
    title: t("Таймлапс монтажа", "Timelapse da instalação"),
    text: `40 segundos de uma instalação completa: proteção, furação, nível e limpeza. ${ctaWa}`,
    mediaIds: ["m-0147-video"],
  },
  {
    id: "p-14",
    network: "googleBusiness",
    status: "scheduled",
    at: "2026-12-10T10:00:00-03:00",
    title: t("Окна на праздники", "Agenda para as festas"),
    text: "Agenda de dezembro aberta: instalamos antes das festas em Blumenau e Balneário Camboriú.",
    mediaIds: ["m-0147-after"],
  },
  {
    id: "p-15",
    authorId: "contractor-content",
    network: "tiktok",
    status: "draft",
    at: "2026-12-11T19:00:00-03:00",
    title: t("Таймлапс для TikTok", "Timelapse para o TikTok"),
    text: "Instalação completa em 40 segundos #cortinas #balneariocamboriu",
    mediaIds: ["m-0147-video"],
    privateOnly: true,
  },
  {
    id: "p-16",
    network: "instagram",
    status: "scheduled",
    at: "2026-12-12T11:00:00-03:00",
    title: t("Вопрос недели: дюбели", "Pergunta da semana: buchas"),
    text: "Qual bucha usar no drywall? Respondemos nos comentários. Salve para a sua obra.",
    mediaIds: ["m-0131-after"],
  },
  {
    id: "p-17",
    authorId: "contractor-content",
    network: "youtube",
    status: "scheduled",
    at: "2026-12-14T19:00:00-03:00",
    title: t("Shorts: таймлапс", "Shorts: timelapse"),
    text: "Instalação completa em 40 segundos, do piso protegido à limpeza final.",
    mediaIds: ["m-0147-video"],
  },
  {
    id: "p-18",
    network: "instagram",
    status: "draft",
    at: "2026-12-16T18:30:00-03:00",
    title: t("Подарочный сертификат", "Vale-presente"),
    text: "Vale-presente Casa Prumo para o Natal: instalação de cortinas ou suporte de TV.",
    mediaIds: [],
  },
  {
    id: "p-19",
    network: "facebook",
    status: "draft",
    at: "2026-12-18T12:00:00-03:00",
    title: t("Картины без трещин", "Quadros sem rachar"),
    text: "Como pendurar quadros sem rachar a parede: broca certa, bucha certa e nível.",
    mediaIds: [],
  },
]);

/** First month the calendar opens on: the anchor month (docs/03_screens.md §9). */
export const socialCalendarStart = "2026-12";
