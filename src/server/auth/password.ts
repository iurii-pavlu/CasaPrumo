/**
 * Password hashing (docs/BACKEND.md §7: argon2id). Parameters are the OWASP
 * Password Storage Cheat Sheet minimum for argon2id: 19 MiB memory, 2
 * iterations, 1 lane; the PHC string stores them, so raising them later only
 * affects new hashes.
 */
import { hash, verify } from "@node-rs/argon2";

/** `Algorithm.Argon2id`: the package exports a const enum, which isolated modules cannot read. */
const ARGON2ID = 2;
const OPTIONS = { algorithm: ARGON2ID, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

/** False for a wrong password and for anything that is not an argon2 hash (never throws on bad input). */
export async function verifyPassword({
  hash: stored,
  password,
}: {
  hash: string;
  password: string;
}): Promise<boolean> {
  if (!stored.startsWith("$argon2")) return false;
  try {
    return await verify(stored, password);
  } catch {
    return false;
  }
}
