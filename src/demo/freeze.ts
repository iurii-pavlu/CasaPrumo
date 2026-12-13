/**
 * Freezes a seed value and everything inside it, so no screen can change an
 * append-only record by accident (docs/BACKEND.md §8.1: the journal has no
 * UPDATE or DELETE). Writing to a frozen field throws in strict mode.
 */
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Reflect.ownKeys(value)) deepFreeze((value as Record<PropertyKey, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}
