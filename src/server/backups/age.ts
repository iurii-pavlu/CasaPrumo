/**
 * age (https://age-encryption.org, v1 format) as the offsite copy uses it (B-36b,
 * docs/adr/0013-backups-offsite.md). Every backup file is encrypted to the owner's public key
 * (one X25519 recipient, `age1…`) before it leaves the machine; the private key stays with the
 * owner. Pure functions, unit-tested; the `age` binary itself runs in the database container.
 */

/** bech32 characters (lower case for the public key, upper case for the private key). */
const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

/** The owner's public key: `age1` and 58 bech32 characters (an X25519 recipient). */
export const AGE_RECIPIENT = new RegExp(`^age1[${BECH32}]{58}$`);

/** The owner's private key line in an `age-keygen` file. */
export const AGE_IDENTITY = new RegExp(`^AGE-SECRET-KEY-1[${BECH32.toUpperCase()}]{58}$`);

/** Header of a file encrypted to one X25519 recipient: version line, one stanza, MAC line. */
const HEADER_BYTES = 168;
/** The payload's nonce, written once after the header. */
const NONCE_BYTES = 16;
/** Plaintext per STREAM chunk, and the tag each chunk adds. */
const CHUNK_BYTES = 64 * 1024;
const TAG_BYTES = 16;

/**
 * Exact size of `plainBytes` encrypted by `age -r <one age1… key>`. Every chunk holds 64 KiB of
 * plaintext plus a 16-byte tag; an empty file is still one (empty) chunk. Lets the copy check an
 * upload byte for byte and `backup_verify` check sizes offsite without the private key.
 */
export function encryptedSize(plainBytes: number): number {
  if (!Number.isSafeInteger(plainBytes) || plainBytes < 0) throw new Error(`Bad file size: ${plainBytes}`);
  const chunks = Math.max(1, Math.ceil(plainBytes / CHUNK_BYTES));
  return HEADER_BYTES + NONCE_BYTES + plainBytes + chunks * TAG_BYTES;
}

/** The plaintext size of an age file of `encryptedBytes`, or null when no plaintext gives that size. */
export function plainSize(encryptedBytes: number): number | null {
  const payload = encryptedBytes - HEADER_BYTES - NONCE_BYTES;
  if (!Number.isSafeInteger(payload) || payload < TAG_BYTES) return null;
  const plain = payload - Math.ceil(payload / (CHUNK_BYTES + TAG_BYTES)) * TAG_BYTES;
  return encryptedSize(plain) === encryptedBytes ? plain : null;
}

/**
 * The private key line of an `age-keygen` file (comments and blank lines are skipped). Throws
 * when the text holds no key or more than one, without ever putting the key in the message.
 */
export function identityLine(text: string): string {
  // Other lines (age-keygen's comments, a pasted "Public key: age1…") are ignored.
  const keys = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^AGE-SECRET-KEY-1/i.test(line));
  if (keys.length !== 1 || !AGE_IDENTITY.test(keys[0]))
    throw new Error(
      "The key file must hold exactly one age private key (a line starting AGE-SECRET-KEY-1), as age-keygen writes it",
    );
  return keys[0];
}

/**
 * Text of a key file as Windows may save it: PowerShell 5 writes `>` output as UTF-16 with a
 * byte-order mark, Notepad may add a UTF-8 one.
 */
export function keyFileText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2));
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  return bytes.toString("utf8").replace(/^\uFEFF/, "");
}
