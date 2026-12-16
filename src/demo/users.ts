/**
 * Demo seed for Settings → «Пользователи и права» (S-24, A-28b), shaped like
 * `users`, `sessions` and `devices` of docs/BACKEND.md §2. Names come from
 * `people` and positions from Team, so the screens cannot drift apart.
 * E-mail addresses use the reserved `.example` domain; all of it is invented
 * (LGPD). No password, hash or TOTP secret exists anywhere in the seed.
 */
import type { Locale } from "@/i18n/config";
import { people } from "./company";
import { teamMembers } from "./team";
import type { ContractorWork, LocalizedText, Role } from "./types";

/**
 * `users.status`: invited until the person sets a password from the link
 * (B-12); deactivated, never deleted (docs/BACKEND.md §7).
 */
export type UserStatus = "invited" | "active" | "inactive";

export interface AppUser {
  id: string;
  name: LocalizedText;
  email: string;
  role: Role;
  position: LocalizedText;
  status: UserStatus;
  locale: Locale;
  /** `users.totp_enabled`. */
  totpEnabled: boolean;
  /** `users.last_login_at`; null until the first sign-in (an invitation). */
  lastLoginAt: string | null;
  /** Contractors: ads, content or both (`users.contractor_work`, B-11). */
  contractorWork?: readonly ContractorWork[];
  /** Real data (B-12): when the open invitation link expires; null when none is open. */
  inviteExpiresAt?: string | null;
}

/** A signed-in device (`devices` + its `sessions`). */
export interface UserDevice {
  id: string;
  userId: string;
  /** Operating system and browser as the session reported them. */
  label: string;
  /** City from the IP, rough. */
  place: string;
  lastActiveAt: string;
  /** The device this page is open on: it cannot sign itself out from here. */
  current?: boolean;
}

const contact: Record<string, Pick<AppUser, "email" | "locale" | "totpEnabled" | "lastLoginAt">> = {
  owner: {
    email: "iurii@casaprumo.example",
    locale: "ru",
    totpEnabled: true,
    lastLoginAt: "2026-12-07T08:05:00-03:00",
  },
  "installer-1": {
    email: "mestre@casaprumo.example",
    locale: "ru",
    totpEnabled: true,
    lastLoginAt: "2026-12-07T07:41:00-03:00",
  },
  "contractor-ads": {
    email: "anuncios@agencia-exemplo.example",
    locale: "pt-BR",
    totpEnabled: true,
    lastLoginAt: "2026-12-05T10:20:00-03:00",
  },
  "contractor-content": {
    email: "videos@estudio-exemplo.example",
    locale: "pt-BR",
    totpEnabled: true,
    lastLoginAt: "2026-12-06T16:05:00-03:00",
  },
  accountant: {
    email: "contabil@escritorio-exemplo.example",
    locale: "pt-BR",
    totpEnabled: true,
    lastLoginAt: "2026-12-01T09:30:00-03:00",
  },
};

export const demoUsers: readonly AppUser[] = people.flatMap((person) => {
  const member = teamMembers.find((m) => m.personId === person.id);
  const extra = contact[person.id];
  if (!member || !extra) return [];
  return [
    {
      id: person.id,
      name: person.displayName,
      role: person.role,
      position: member.position,
      status: member.status,
      ...extra,
    },
  ];
});

export const demoDevices: readonly UserDevice[] = [
  {
    id: "dev-owner-pc",
    userId: "owner",
    label: "Windows · Chrome",
    place: "Blumenau",
    lastActiveAt: "2026-12-07T17:42:00-03:00",
    current: true,
  },
  {
    id: "dev-owner-phone",
    userId: "owner",
    label: "iPhone · Safari",
    place: "Blumenau",
    lastActiveAt: "2026-12-07T12:15:00-03:00",
  },
  {
    id: "dev-installer-phone",
    userId: "installer-1",
    label: "Android · Chrome",
    place: "Balneário Camboriú",
    lastActiveAt: "2026-12-07T16:58:00-03:00",
  },
  {
    id: "dev-contractor-mac",
    userId: "contractor-ads",
    label: "macOS · Safari",
    place: "Florianópolis",
    lastActiveAt: "2026-12-05T10:48:00-03:00",
  },
  {
    id: "dev-contractor-content-phone",
    userId: "contractor-content",
    label: "Android · Chrome",
    place: "Itajaí",
    lastActiveAt: "2026-12-06T16:22:00-03:00",
  },
  {
    id: "dev-accountant-pc",
    userId: "accountant",
    label: "Windows · Edge",
    place: "Blumenau",
    lastActiveAt: "2026-12-01T09:52:00-03:00",
  },
];
