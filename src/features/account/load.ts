import { headers } from "next/headers";
import { authDeps, listOwnSessions } from "@/server/auth";

/** One signed-in device as the screen gets it (dates as ISO strings). */
export interface DeviceRow {
  id: string;
  /** "Chrome · Windows", or "" when the browser was not recognised. */
  label: string;
  ip: string | null;
  signedInAt: string;
  lastActiveAt: string;
  current: boolean;
}

/** Invented devices of the clickable demo (LGPD: no real data). */
const demoDevices: DeviceRow[] = [
  {
    id: "demo-current",
    label: "Chrome · Windows",
    ip: "203.0.113.24",
    signedInAt: "2026-12-14T11:02:00.000Z",
    lastActiveAt: "2026-12-15T12:40:00.000Z",
    current: true,
  },
  {
    id: "demo-phone",
    label: "Safari · iPhone",
    ip: "198.51.100.61",
    signedInAt: "2026-12-12T22:15:00.000Z",
    lastActiveAt: "2026-12-15T09:05:00.000Z",
    current: false,
  },
];

/**
 * The person's signed-in devices for «Безопасность входа» (B-09b): the real
 * list from the sessions, or the invented one in the demo. Call after the
 * page's `guardPage`.
 */
export async function loadOwnDevices(): Promise<{ demo: boolean; devices: DeviceRow[] }> {
  const deps = await authDeps();
  if (!deps) return { demo: true, devices: demoDevices };
  const sessions = (await listOwnSessions(deps, await headers())) ?? [];
  return {
    demo: false,
    devices: sessions.map((s) => ({
      ...s,
      signedInAt: s.signedInAt.toISOString(),
      lastActiveAt: s.lastActiveAt.toISOString(),
    })),
  };
}
