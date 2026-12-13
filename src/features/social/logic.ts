/**
 * Pure rules of Social (S-18, A-32): the month calendar, the composer checks
 * with per-network warnings, the statistics and the accounts. Kept apart from
 * the UI for unit tests and the Phase D social service (docs/BACKEND.md §2
 * `social_accounts`, `social_posts`, `post_stats`; roadmap D5).
 */
import type {
  AccountConstraint,
  PostStats,
  SocialAccount,
  SocialMedia,
  SocialNetworkId,
  SocialPost,
} from "@/demo/social";
import { socialNetworks } from "@/demo/social";
import type { Role } from "@/demo/types";
import { moduleAccess } from "@/lib/permissions";

// ── Access ──────────────────────────────────────────────────────────────────

/**
 * Who drafts and schedules posts: the edit cell of the Social row of the role
 * matrix (src/lib/permissions.ts), so Settings → «Пользователи и права» shows
 * the same right. Today that is the owner; the manager reads the calendar and
 * the stats (A-28b). The content contractor's own posts come with A-34.
 */
export function canComposePosts(role: Role): boolean {
  return moduleAccess(role, "social").edit;
}

// ── Dates ───────────────────────────────────────────────────────────────────

/** Local date "2026-12-07" of a São Paulo timestamp written with its offset. */
export function postDate(post: Pick<SocialPost, "at">): string {
  return post.at.slice(0, 10);
}

/** Local time "18:30". */
export function postTime(post: Pick<SocialPost, "at">): string {
  return post.at.slice(11, 16);
}

function isoDay(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "2026-12" → "2027-01" and back; `delta` in months. */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export interface CalendarDay {
  date: string;
  inMonth: boolean;
}

/** Weeks of a month, Monday first, padded with the neighbouring days (6 rows at most). */
export function monthGrid(month: string): CalendarDay[][] {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7; // Monday = 0
  const cells = Math.ceil((lead + daysInMonth) / 7) * 7;
  const weeks: CalendarDay[][] = [];
  for (let i = 0; i < cells; i++) {
    const day = new Date(Date.UTC(y, m - 1, 1 - lead + i));
    const date = isoDay(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate());
    if (i % 7 === 0) weeks.push([]);
    weeks[weeks.length - 1].push({ date, inMonth: day.getUTCMonth() === m - 1 });
  }
  return weeks;
}

/** Posts per local day, each day in time order. */
export function postsByDay(posts: readonly SocialPost[]): Map<string, SocialPost[]> {
  const map = new Map<string, SocialPost[]>();
  for (const post of [...posts].sort((a, b) => a.at.localeCompare(b.at))) {
    const list = map.get(postDate(post)) ?? [];
    list.push(post);
    map.set(postDate(post), list);
  }
  return map;
}

/** Posts of one month, time order. */
export function postsInMonth(posts: readonly SocialPost[], month: string): SocialPost[] {
  return [...posts].filter((p) => p.at.startsWith(month)).sort((a, b) => a.at.localeCompare(b.at));
}

// ── Statistics ──────────────────────────────────────────────────────────────

export interface NetworkWeek {
  network: SocialNetworkId;
  posts: number;
  reach: number;
}

/**
 * Published posts and their reach per network in a period (inclusive dates):
 * the same figures as Marketing → Соцсети for the week 30/11–06/12.
 */
export function networkPeriod(
  posts: readonly SocialPost[],
  period: { from: string; to: string },
): NetworkWeek[] {
  return socialNetworks
    .map((network) => {
      const own = posts.filter(
        (p) =>
          p.network === network &&
          p.status === "published" &&
          postDate(p) >= period.from &&
          postDate(p) <= period.to,
      );
      return {
        network,
        posts: own.length,
        reach: own.reduce((n, p) => n + (p.stats?.reach ?? 0), 0),
      };
    })
    .filter((row) => row.posts > 0);
}

/** Published posts with stats, newest first, optionally of one network. */
export function publishedPosts(
  posts: readonly SocialPost[],
  network: SocialNetworkId | "all" = "all",
): (SocialPost & { stats: PostStats })[] {
  return posts
    .filter((p): p is SocialPost & { stats: PostStats } => p.status === "published" && p.stats !== undefined)
    .filter((p) => network === "all" || p.network === network)
    .sort((a, b) => b.at.localeCompare(a.at));
}

export type StatKey = keyof PostStats;
export const statKeys: readonly StatKey[] = ["views", "reach", "likes", "comments", "saves", "shares"];

/** Column sums; a column where no post has the counter stays null ("—"). */
export function statTotals(posts: readonly { stats: PostStats }[]): Record<StatKey, number | null> {
  const totals = {} as Record<StatKey, number | null>;
  for (const key of statKeys) {
    const values = posts.map((p) => p.stats[key]).filter((v): v is number => v !== null);
    totals[key] = values.length ? values.reduce((a, b) => a + b, 0) : null;
  }
  return totals;
}

/**
 * Interactions per 100 reached accounts (likes + comments + saves + shares),
 * whole percent; null without reach. Integer math, like every rate in the app.
 */
export function engagementPercent(stats: PostStats): number | null {
  if (!stats.reach) return null;
  const actions = (stats.likes ?? 0) + (stats.comments ?? 0) + (stats.saves ?? 0) + (stats.shares ?? 0);
  return Math.round((actions * 100) / stats.reach);
}

/** Followers now and the change against the previous week; null for a network without followers. */
export function followerChange(
  weeks: readonly { counts: Record<SocialNetworkId, number | null> }[],
  network: SocialNetworkId,
): { now: number; change: number } | null {
  const last = weeks.at(-1)?.counts[network];
  const before = weeks.at(-2)?.counts[network];
  if (last === null || last === undefined) return null;
  return { now: last, change: before === null || before === undefined ? 0 : last - before };
}

// ── Accounts ────────────────────────────────────────────────────────────────

/** Account of a network; every network has one in the seed. */
export function accountFor(accounts: readonly SocialAccount[], network: SocialNetworkId): SocialAccount {
  const account = accounts.find((a) => a.network === network);
  if (!account) throw new Error(`No account for ${network}`);
  return account;
}

// ── Composer ────────────────────────────────────────────────────────────────

/**
 * Text limits per network. `ASSUMPTION` from the networks' public help pages
 * (Instagram caption 2.200, Facebook 63.206, Google post 1.500, TikTok caption
 * 2.200, YouTube description 5.000); D5 checks them against the official API
 * docs before publishing goes live (docs/PLANNER_DEV.md §5.8).
 */
export const textLimit: Record<SocialNetworkId, number> = {
  instagram: 2_200,
  facebook: 63_206,
  googleBusiness: 1_500,
  tiktok: 2_200,
  youtube: 5_000,
};

/** Instagram needs a photo or a video; TikTok and YouTube need a video. */
const needsMedia: readonly SocialNetworkId[] = ["instagram"];
const needsVideo: readonly SocialNetworkId[] = ["tiktok", "youtube"];

export interface ComposerForm {
  networks: SocialNetworkId[];
  /** PT-BR, client-facing. */
  text: string;
  mediaIds: string[];
  /** "2026-12-09" */
  date: string;
  /** "18:30" */
  time: string;
}

export type ComposerErrorCode =
  | "noNetwork"
  | "emptyText"
  | "textTooLong"
  | "mediaRequired"
  | "videoRequired"
  | "noConsent"
  | "badTime"
  | "pastTime";

export type ComposerWarningCode = "privateUntilAudit" | "apiAccess" | "uploadQuota";

export interface ComposerIssue<C> {
  code: C;
  network?: SocialNetworkId;
}

export interface ComposerCheck {
  errors: ComposerIssue<ComposerErrorCode>[];
  warnings: ComposerIssue<ComposerWarningCode>[];
}

const constraintWarning: Record<Exclude<AccountConstraint, "none">, ComposerWarningCode> = {
  apiAccess: "apiAccess",
  privateUntilAudit: "privateUntilAudit",
  uploadQuota: "uploadQuota",
};

/** Characters as the networks count them (code points, so an emoji is one). */
export function textLength(text: string): number {
  return [...text].length;
}

/**
 * What stops scheduling (errors) and what the owner should know (warnings),
 * per selected network. `now` is "YYYY-MM-DDTHH:mm" in São Paulo.
 */
export function checkComposer(
  form: ComposerForm,
  media: readonly SocialMedia[],
  accounts: readonly SocialAccount[],
  now: string,
): ComposerCheck {
  const errors: ComposerIssue<ComposerErrorCode>[] = [];
  const warnings: ComposerIssue<ComposerWarningCode>[] = [];
  const picked = form.mediaIds
    .map((id) => media.find((m) => m.id === id))
    .filter((m): m is SocialMedia => m !== undefined);
  const hasVideo = picked.some((m) => m.kind === "video");

  if (form.networks.length === 0) errors.push({ code: "noNetwork" });
  if (!form.text.trim()) errors.push({ code: "emptyText" });
  if (picked.some((m) => !m.clientConsent)) errors.push({ code: "noConsent" });

  for (const network of socialNetworks.filter((n) => form.networks.includes(n))) {
    if (textLength(form.text) > textLimit[network]) errors.push({ code: "textTooLong", network });
    if (needsVideo.includes(network) && !hasVideo) errors.push({ code: "videoRequired", network });
    if (needsMedia.includes(network) && picked.length === 0) errors.push({ code: "mediaRequired", network });
    const constraint = accountFor(accounts, network).constraint;
    if (constraint !== "none") warnings.push({ code: constraintWarning[constraint], network });
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date) || !/^\d{2}:\d{2}$/.test(form.time)) {
    errors.push({ code: "badTime" });
  } else if (`${form.date}T${form.time}` <= now) {
    errors.push({ code: "pastTime" });
  }
  return { errors, warnings };
}

/** A draft needs a network and a text, and never holds a photo without the client's consent. */
const draftBlockers: readonly ComposerErrorCode[] = ["noNetwork", "emptyText", "noConsent", "badTime"];

export function canSaveDraft(check: ComposerCheck): boolean {
  return !check.errors.some((e) => draftBlockers.includes(e.code));
}

export function canSchedule(check: ComposerCheck): boolean {
  return check.errors.length === 0;
}

/** "2026-12-07T17:42:00-03:00" → "2026-12-07T17:42", the form's clock. */
export function localMinute(iso: string): string {
  return iso.slice(0, 16);
}

/**
 * "Запланировать" or "Сохранить черновик": one post per selected network.
 * The role check and the composer check run here, not only in the screen.
 * TikTok posts are marked private until the app passes TikTok's audit.
 */
export function createPosts(
  role: Role,
  form: ComposerForm,
  mode: "draft" | "schedule",
  context: {
    media: readonly SocialMedia[];
    accounts: readonly SocialAccount[];
    now: string;
    existingIds: readonly string[];
  },
): SocialPost[] {
  if (!canComposePosts(role)) throw new Error(`Role ${role} cannot compose social posts`);
  const check = checkComposer(form, context.media, context.accounts, context.now);
  if (mode === "schedule" ? !canSchedule(check) : !canSaveDraft(check)) {
    throw new Error(`createPosts: ${check.errors.map((e) => e.code).join(", ")}`);
  }
  const taken = new Set(context.existingIds);
  let n = context.existingIds.length + 1;
  const nextId = () => {
    while (taken.has(`p-${String(n).padStart(2, "0")}`)) n++;
    const id = `p-${String(n).padStart(2, "0")}`;
    taken.add(id);
    return id;
  };
  const text = form.text.trim();
  const firstLine = text.split("\n")[0];
  const label = textLength(firstLine) > 28 ? `${[...firstLine].slice(0, 27).join("")}…` : firstLine;
  return socialNetworks
    .filter((network) => form.networks.includes(network))
    .map((network) => {
      const account = accountFor(context.accounts, network);
      return {
        id: nextId(),
        network,
        status: mode === "schedule" ? "scheduled" : "draft",
        at: `${form.date}T${form.time}:00-03:00`,
        title: { ru: label, "pt-BR": label },
        text,
        mediaIds: [...form.mediaIds],
        ...(account.constraint === "privateUntilAudit" ? { privateOnly: true } : {}),
      };
    });
}
