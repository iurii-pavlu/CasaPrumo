import { encode } from "uqr";

/**
 * The QR code of an `otpauth://` address as one SVG path (B-09a): each dark
 * module is a 1×1 square, the quiet zone (4 modules, as the QR standard asks)
 * is part of the size. Made in the browser from the address the code screen
 * already holds; the secret goes to no other service.
 */
export function qrPath(text: string): { size: number; path: string } {
  const { size, data } = encode(text, { ecc: "M", border: 4 });
  let path = "";
  data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`;
    }),
  );
  return { size, path };
}
