/**
 * Fails when the RU and PT-BR catalogs differ (missing keys or namespace
 * files) or when a key is not referenced anywhere in src/.
 * Cross-platform: plain Node, no shell tools. Run: npm run i18n:check
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const messagesDir = join(root, "src", "i18n", "messages");
const locales = ["ru", "pt-BR"];

type Tree = { [key: string]: string | Tree };

function leaves(tree: Tree, prefix = ""): string[] {
  return Object.entries(tree).flatMap(([k, v]) =>
    typeof v === "string" ? [prefix + k] : leaves(v, `${prefix}${k}.`),
  );
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const problems: string[] = [];
const keysByLocale = new Map<string, Set<string>>();

for (const locale of locales) {
  const keys = new Set<string>();
  for (const file of readdirSync(join(messagesDir, locale)).filter((f) => f.endsWith(".json"))) {
    const tree = JSON.parse(readFileSync(join(messagesDir, locale, file), "utf8")) as Tree;
    for (const key of leaves(tree)) keys.add(key);
  }
  keysByLocale.set(locale, keys);
}

const [base, ...others] = locales;
for (const other of others) {
  const a = keysByLocale.get(base)!;
  const b = keysByLocale.get(other)!;
  for (const k of a) if (!b.has(k)) problems.push(`missing in ${other}: ${k}`);
  for (const k of b) if (!a.has(k)) problems.push(`missing in ${base}: ${k}`);
}

// A key counts as used when its last segment appears as a string literal
// ("key" or `key`) or its parent appears in a template like `parent.${…}`.
const sources = walk(join(root, "src"))
  .filter((f) => /\.(ts|tsx)$/.test(f) && !f.includes(`${join("i18n", "messages")}`))
  .map((f) => readFileSync(f, "utf8"))
  .join("\n");

for (const key of keysByLocale.get(base)!) {
  const parts = key.split(".");
  const leaf = parts.at(-1)!;
  const used =
    sources.includes(`"${leaf}"`) ||
    sources.includes(`'${leaf}'`) ||
    sources.includes(`\`${leaf}\``) ||
    // Any dotted tail of the key, e.g. t("dialog.confirm") under useTranslations("orders").
    parts.some((_, i) => i < parts.length - 1 && sources.includes(`"${parts.slice(i).join(".")}"`)) ||
    sources.includes(`${parts.slice(-2, -1)[0] ?? ""}.\${`) ||
    new RegExp(`\\b${leaf}\\b\\s*[:,]`).test(sources);
  if (!used) problems.push(`unused: ${key}`);
}

if (problems.length) {
  console.error(`i18n:check found ${problems.length} problem(s) in ${relative(root, messagesDir)}:`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`i18n:check ok: ${keysByLocale.get(base)!.size} keys in ${locales.join(" and ")}`);
