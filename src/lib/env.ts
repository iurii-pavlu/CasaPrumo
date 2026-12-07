/** Small helper kept to prove the unit-test setup; extended as the app grows. */
export function isProduction(nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  return nodeEnv === "production";
}
