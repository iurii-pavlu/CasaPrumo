/**
 * Reads the text lines back out of a PDF that react-pdf wrote (built-in
 * Helvetica: hex strings in WinAnsi inside Flate-compressed streams), so tests
 * can check what a client would read without a PDF library. Tests only.
 */
import { inflateSync } from "node:zlib";

const winAnsi = new TextDecoder("windows-1252");

export function pdfTextLines(bytes: Uint8Array): string[] {
  const raw = Buffer.from(bytes).toString("latin1");
  const lines: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content: string;
    try {
      content = inflateSync(Buffer.from(match[1], "latin1")).toString("latin1");
    } catch {
      continue;
    }
    for (const run of content.matchAll(/\[((?:<[0-9a-fA-F]*>|[^\]])*)\]\s*TJ/g)) {
      const hex = [...run[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => h[1]).join("");
      lines.push(winAnsi.decode(Buffer.from(hex, "hex")));
    }
  }
  return lines;
}

/** Number of pages in the PDF. */
export function pdfPageCount(bytes: Uint8Array): number {
  return (
    Buffer.from(bytes)
      .toString("latin1")
      .match(/\/Type\s*\/Page\b/g)?.length ?? 0
  );
}
