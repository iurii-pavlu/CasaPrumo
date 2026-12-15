/**
 * Before/after for a journal entry (docs/BACKEND.md §8.1 `diff`): only the
 * fields that changed, as `{ field: { before, after } }`. A create has only
 * `after` values, a delete only `before`. The journal service masks the
 * result, so callers pass plain records and never filter secrets by hand.
 */
export type AuditDiff = Record<string, { before?: unknown; after?: unknown }>;

type Plain = Record<string, unknown> | null | undefined;

const comparable = (value: unknown) =>
  value instanceof Date
    ? value.toISOString()
    : JSON.stringify(value ?? null, (_, v: unknown) => (typeof v === "bigint" ? `${v}n` : v));

/** Fields that differ between `before` and `after`; `ignore` skips bookkeeping such as `updatedAt`. */
export function diffOf(
  before: Plain,
  after: Plain,
  ignore: readonly string[] = ["updatedAt", "updated_at"],
): AuditDiff {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const diff: AuditDiff = {};
  for (const key of keys) {
    if (ignore.includes(key)) continue;
    const a = before?.[key];
    const b = after?.[key];
    if (before && after && comparable(a) === comparable(b)) continue;
    const line: { before?: unknown; after?: unknown } = {};
    if (before) line.before = a ?? null;
    if (after) line.after = b ?? null;
    diff[key] = line;
  }
  return diff;
}
