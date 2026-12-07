/** WCAG 2.x contrast ratio between two #rrggbb colours. */
export function contrastRatio(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

function luminance(hex: string): number {
  const n = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(n.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Reads `--cp-*: #hex;` declarations from a CSS source. */
export function readHexTokens(css: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const m of css.matchAll(/--cp-([a-z-]+):\s*(#[0-9a-f]{6})\s*;/gi)) tokens[m[1]] = m[2];
  return tokens;
}

/** Text-on-background pairs used by the UI; each must reach WCAG AA (4.5:1). */
export const textPairs: ReadonlyArray<[text: string, background: string]> = [
  ["ink", "page"],
  ["ink", "card"],
  ["ink-soft", "card"],
  ["muted", "card"],
  ["muted", "page"],
  ["muted", "surface"],
  ["accent", "card"],
  ["accent", "accent-soft"],
  ["success", "success-soft"],
  ["success-ink", "success-soft"],
  ["warning", "warning-soft"],
  ["warning", "card"],
  ["shell-muted", "shell"],
  ["whatsapp-ink", "whatsapp"],
];
