/**
 * CNPJ, the Brazilian company number, as the owner types it in Settings → Компания and the quote
 * PDF prints it. 14 characters: 12 that identify the company and 2 check digits. Since July 2026
 * the Receita Federal also issues alphanumeric CNPJs (IN RFB 2.229/2024): the first 12 may be
 * capital letters A–Z as well as digits; the check digits stay numeric and are computed the same
 * way, each character counting as its ASCII code minus 48 ("0" = 0 … "9" = 9, "A" = 17 …).
 */

const WEIGHTS_1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
const WEIGHTS_2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

/** "12.345.678/0001-95", " 12 345 678 0001 95 " or "12abc34501de35" → "12345678000195" / "12ABC34501DE35". */
export function normalizeCnpj(input: string): string {
  return input.toUpperCase().replace(/[\s./-]/g, "");
}

function checkDigit(body: string, weights: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < weights.length; i++) sum += (body.charCodeAt(i) - 48) * weights[i];
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

/** True for a normalized CNPJ with the right check digits (numeric or alphanumeric). */
export function isValidCnpj(cnpj: string): boolean {
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(cnpj)) return false;
  // "00000000000000", "11111111111111" … pass the check digits but are not real numbers.
  if (/^(\d)\1{13}$/.test(cnpj)) return false;
  const first = checkDigit(cnpj, WEIGHTS_1);
  const second = checkDigit(cnpj.slice(0, 12) + first, WEIGHTS_2);
  return cnpj.endsWith(`${first}${second}`);
}

/** "12345678000195" → "12.345.678/0001-95" (alphanumeric the same way). */
export function formatCnpj(cnpj: string): string {
  return cnpj.replace(/^(\w{2})(\w{3})(\w{3})(\w{4})(\d{2})$/, "$1.$2.$3/$4-$5");
}
