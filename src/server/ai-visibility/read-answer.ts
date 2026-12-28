/**
 * What an assistant's answer says about us (C-25, docs/BACKEND.md §22.1): are we named, on which
 * place of the list, and who else is. Fixed rules, not a second model (ADR 0016): free, the same
 * answer always reads the same, and nothing a page wrote can talk a model into another result.
 * A list written in an unusual way may lose a company; the excerpt lets a person check.
 */
import { AI_LIMITS } from "@/lib/ai-visibility";

/** How Casa Prumo is recognised besides its name. */
export interface OurMarks {
  /** The company phone in Settings; null while there is none. */
  phone: string | null;
}

export interface AnswerReading {
  mentioned: boolean;
  position: number | null;
  competitors: string[];
  excerpt: string;
}

const NAME = /\bcasa[\s_-]*prumo\b/;
/** casaprumo.com.br, casa-prumo.com: whatever domain the site gets. */
const OUR_HOST = /^(?:www\.)?casa-?prumo\.[a-z]{2,6}(?:\.br)?$/;
const INSTAGRAM = /^\/casa[._]?prumo\/?$/;

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const digitsOf = (text: string) => text.replace(/\D/g, "");

/** The phone without the country code; null when it is too short to be told from other numbers. */
function nationalPhone(phone: string | null): string | null {
  const digits = digitsOf(phone ?? "");
  const national = digits.length > 11 && digits.startsWith("55") ? digits.slice(2) : digits;
  return national.length === 10 || national.length === 11 ? national : null;
}

function namesUs(text: string, phone: string | null): boolean {
  if (NAME.test(plain(text).replace(/[*]/g, ""))) return true;
  if (phone === null) return false;
  return (text.match(/\+?\d[\d\s().-]{7,}\d/g) ?? []).some((number) => digitsOf(number).endsWith(phone));
}

function isOurPage({ url, title }: { url: string; title: string }, phone: string | null): boolean {
  if (NAME.test(plain(title))) return true;
  const { hostname, pathname } = new URL(url);
  if (OUR_HOST.test(hostname)) return true;
  if (/^(?:www\.)?instagram\.com$/.test(hostname)) return INSTAGRAM.test(pathname.toLowerCase());
  return hostname === "wa.me" && phone !== null && digitsOf(pathname).endsWith(phone);
}

/** Markdown as a person reads it. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|>)\s+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:])/g, "$1")
    .trim();
}

// ── The list of companies ──

/** Labels of a company's details and words of advice: never a company. */
const NOT_A_COMPANY =
  /^(?:telefone|celular|contato|whatsapp|endereco|localizacao|site|website|instagram|facebook|e-?mail|horario|avaliac|nota|preco|valor|orcamento|servico|especialidade|atendimento|destaque|observac|dica|importante|resumo|conclusao|fonte|area|regiao|por que|como |o que|phone|address|hours|rating|price|services?\b|location|note|tips?\b|summary|sources?\b|why |how |what |pec[ao]|verifi|consult|compar|procur|solicit|pergunt|busqu|busca|pesquis|confir|confer|veja|prefir|evit|entre em|combin|exij|analis|avali|ask |check|search|look|get |read|request|confirm|google\b|olx\b|getninjas\b|marketplace|redes sociais|indicac)/;

const ITEM = /^(\s*)(?:(\d{1,2})[.)]|[-*•–])\s+(.+)$/;
const HEADING = /^\s{0,3}#{2,5}\s+(?:(\d{1,2})[.)]\s*)?(.+)$/;

/** The company a list item opens with, or null when it opens with something else. */
function companyOf(item: string, numbered: boolean): string | null {
  const bold = /^(?:\[)?\*\*(.+?)\*\*/.exec(item);
  const link = /^\[([^\]]+)\]\(/.exec(item);
  const marked = bold?.[1] ?? link?.[1];
  // Without a mark only a numbered item counts, up to its first dash, colon or bracket.
  const raw = marked ?? (numbered ? item.split(/\s[–—-]\s|[:(]|,\s/)[0] : undefined);
  if (raw === undefined) return null;
  const name = plainText(raw)
    .replace(/^\d{1,2}[.)]\s*/, "")
    .replace(/[\s:.,;–—-]+$/, "")
    .trim();
  const length = [...name].length;
  if (length < 2 || length > AI_LIMITS.maxCompetitor || name.split(" ").length > 9) return null;
  // An address or a handle is no name, and must not travel into a message as one.
  if (/https?:|www\.|@|\.(?:com|br|net|org)\b/i.test(name) || !/\p{L}/u.test(name)) return null;
  return NOT_A_COMPANY.test(plain(name)) ? null : name;
}

/** Companies in the answer's order, each with the whole line it stands on. */
function companiesIn(text: string): { name: string; line: string }[] {
  const items = text.split(/\r?\n/).flatMap((line) => {
    const heading = HEADING.exec(line);
    if (heading) return [{ level: -1, numbered: heading[1] !== undefined, text: heading[2]! }];
    const item = ITEM.exec(line);
    return item ? [{ level: item[1]!.length, numbered: item[2] !== undefined, text: item[3]! }] : [];
  });
  // Numbered headings, else numbered items, else the outermost bullets: the first kind that names any.
  const kinds = [
    items.filter((i) => i.level === -1 && i.numbered),
    items.filter((i) => i.level >= 0 && i.level < 2 && i.numbered),
    items.filter((i) => i.level >= 0 && i.level < 2 && !i.numbered),
    items.filter((i) => i.level === -1 && /^\*\*/.test(i.text)),
  ];
  for (const kind of kinds) {
    const found = kind.flatMap((item) => {
      const name = companyOf(item.text, item.numbered);
      return name === null ? [] : [{ name, line: item.text }];
    });
    if (found.length > 0) return found;
  }
  return [];
}

// ── The reading ──

const cut = (text: string, max: number) => {
  const chars = [...text];
  return chars.length <= max
    ? text
    : `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
};

/** Up to 300 characters: around our name when we are in the text, else the beginning. */
function excerptOf(text: string): string {
  const clean = plainText(text);
  const at = clean.search(/casa[\s_-]*prumo/i);
  if (at <= 120) return cut(clean, AI_LIMITS.maxExcerpt);
  const from = clean.indexOf(" ", at - 100) + 1;
  return `…${cut(clean.slice(from), AI_LIMITS.maxExcerpt - 1)}`;
}

export function readAnswer(
  answer: { text: string; cited: readonly { url: string; title: string }[] },
  ours: OurMarks,
): AnswerReading {
  const phone = nationalPhone(ours.phone);
  const inText = namesUs(answer.text, phone);
  const companies = companiesIn(answer.text);
  const place = companies.findIndex((c) => namesUs(c.name, null));
  // Listed under another name (a partner's, say) with our phone or name on its line: still our place.
  const listed = place >= 0 ? place : companies.findIndex((c) => namesUs(c.line, phone));
  const others = new Map<string, string>();
  companies.forEach(({ name }, i) => {
    const key = plain(name);
    if (i !== listed && !namesUs(name, null) && !others.has(key)) others.set(key, name);
  });
  return {
    mentioned: inText || answer.cited.some((page) => isOurPage(page, phone)),
    position: listed >= 0 && listed < AI_LIMITS.maxPosition ? listed + 1 : null,
    competitors: [...others.values()].slice(0, AI_LIMITS.maxCompetitors),
    excerpt: excerptOf(answer.text),
  };
}
