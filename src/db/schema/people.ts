/**
 * People and access (docs/BACKEND.md §2, §7). Passwords and sessions are in
 * the sign-in tables (auth.ts, B-08); TOTP secrets and backup codes are in auth.ts (B-09).
 */
import { sql } from "drizzle-orm";
import { boolean, check, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, id, instant, updatedAt } from "./columns";
import { appModule, contractorWork, userLocale, userRole, userStatus } from "./enums";

export const users = pgTable(
  "users",
  {
    id: id(),
    name: text("name").notNull(),
    /**
     * Write it in lower case (B-12 invitations, `npm run auth:set-password`): sign-in
     * looks the address up lower-cased, so «Ana@…» could not sign in.
     */
    email: text("email").notNull(),
    /** Better Auth's user field; true once a password-reset link sent to the address was used. */
    emailVerified: boolean("email_verified").notNull().default(false),
    /** Better Auth's user field (profile picture address); unused, always null. */
    image: text("image"),
    /** E.164, e.g. +5547999990000. */
    phoneE164: text("phone_e164"),
    role: userRole("role").notNull(),
    /** Job title shown in Team and Settings, e.g. «Монтажник». */
    position: text("position"),
    status: userStatus("status").notNull().default("invited"),
    /**
     * Contractors only: ads, content or both (B-11). Social opens to a content
     * contractor (own posts, A-34b); empty for every other role.
     */
    contractorWork: contractorWork("contractor_work")
      .array()
      .notNull()
      .default(sql`'{}'`),
    locale: userLocale("locale").notNull().default("ru"),
    totpEnabled: boolean("totp_enabled").notNull().default(false),
    lastLoginAt: instant("last_login_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // One account per address, whatever the letter case.
    uniqueIndex("users_email_lower_key").on(sql`lower(${t.email})`),
    check(
      "users_contractor_work_role",
      sql`${t.role} = 'contractor' or cardinality(${t.contractorWork}) = 0`,
    ),
    check("users_phone_e164_format", sql`${t.phoneE164} is null or ${t.phoneE164} ~ '^\\+[1-9][0-9]{7,14}$'`),
  ],
);

/**
 * The role matrix (role, module, view/edit/export). Seeded from
 * `rolePermissionRows()` in src/lib/permissions.ts; row-level scopes (own tasks,
 * own campaigns…) are enforced in the repository layer and RLS (invariant 6).
 */
export const rolePermissions = pgTable(
  "role_permissions",
  {
    role: userRole("role").notNull(),
    module: appModule("module").notNull(),
    canView: boolean("can_view").notNull().default(false),
    canEdit: boolean("can_edit").notNull().default(false),
    canExport: boolean("can_export").notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.role, t.module] }),
    // No edit or export without view, as on the Settings screen.
    check("role_permissions_view_first", sql`${t.canView} or not (${t.canEdit} or ${t.canExport})`),
  ],
);
