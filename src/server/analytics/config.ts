/**
 * Whether the site's visits are read from Google Analytics 4 (C-24). The rules
 * of `src/server/ads/config.ts`: both GA4_* empty → not connected, the card
 * says there is no site; both set → the Data API; one of them →
 * `CONFIG_INVALID`. There are no stand-in figures.
 */
import { createPrivateKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { isObject, parseJson } from "@/server/ads/answers";
import { connection, type Env } from "@/server/ads/config";
import { AdsError } from "@/server/ads/errors";

export const GA4_CONNECTION_VARS = ["GA4_PROPERTY_ID", "GA4_SERVICE_ACCOUNT_KEY_PATH"] as const;

export interface Ga4Config {
  /** Digits, without «properties/». Not the «G-…» of the site's tag. */
  propertyId: string;
  /** The service account's address and key, from its key file. */
  clientEmail: string;
  privateKey: KeyObject;
}

const invalid = (what: string) => new AdsError("CONFIG_INVALID", what);

/** The settings, or null while none is set. No error repeats the path or anything of the file. */
export function readGa4Config(
  env: Env = process.env,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): Ga4Config | null {
  const values = connection("Google Analytics", GA4_CONNECTION_VARS, env);
  if (!values) return null;
  const propertyId = values.GA4_PROPERTY_ID.replace(/^properties\//, "");
  if (!/^\d{1,20}$/.test(propertyId))
    throw invalid("GA4_PROPERTY_ID must be the property's number, not the G-… of the tag");
  let text: string;
  try {
    text = readFile(values.GA4_SERVICE_ACCOUNT_KEY_PATH);
  } catch {
    throw invalid("The file of GA4_SERVICE_ACCOUNT_KEY_PATH cannot be read");
  }
  const key = parseJson(text);
  if (
    !isObject(key) ||
    key.type !== "service_account" ||
    typeof key.client_email !== "string" ||
    typeof key.private_key !== "string"
  )
    throw invalid("The file of GA4_SERVICE_ACCOUNT_KEY_PATH is not a service account's key");
  try {
    const privateKey = createPrivateKey(key.private_key);
    if (privateKey.asymmetricKeyType !== "rsa") throw new Error("not RSA");
    return { propertyId, clientEmail: key.client_email, privateKey };
  } catch {
    throw invalid("The key in the file of GA4_SERVICE_ACCOUNT_KEY_PATH cannot be used");
  }
}
