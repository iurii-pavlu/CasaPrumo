/**
 * The PDF uses the built-in Helvetica, which only has the WinAnsi letters
 * (Latin-1 plus “smart quotes”, dashes, € and a few more). A character
 * outside it would print as a wrong glyph ("65″" came out as "653"), so text
 * typed by people (service names, notes, client names) is brought into that
 * set first: look-alikes are swapped, accents outside it are dropped, and
 * anything else becomes "?". Every Portuguese letter is in the set.
 */
const winAnsi = new TextDecoder("windows-1252");

/** Every printable WinAnsi character. */
const ALLOWED = new Set(
  [...Array(0xe0).keys()]
    .map((i) => i + 0x20)
    .filter((b) => b !== 0x7f && b !== 0x81 && b !== 0x8d && b !== 0x8f && b !== 0x90 && b !== 0x9d)
    .map((b) => winAnsi.decode(Uint8Array.of(b))),
);

const LOOK_ALIKES: Record<string, string> = {
  "″": '"',
  "‶": '"',
  "′": "'",
  "‵": "'",
  "‐": "-",
  "‑": "-",
  "‒": "–",
  "−": "-",
  "→": "->",
  "←": "<-",
  "≥": ">=",
  "≤": "<=",
  "≈": "~",
  "✓": "v",
  "…": "...",
  " ": " ",
  " ": " ",
  " ": " ",
  "\t": " ",
};

export function toWinAnsi(text: string): string {
  let out = "";
  for (const char of text.normalize("NFC")) {
    if (ALLOWED.has(char)) out += char;
    else if (LOOK_ALIKES[char] !== undefined) out += LOOK_ALIKES[char];
    else if (/\s/.test(char)) out += " ";
    else {
      const base = char.normalize("NFD").replace(/\p{M}/gu, "");
      out += base && [...base].every((c) => ALLOWED.has(c)) ? base : "?";
    }
  }
  return out;
}
