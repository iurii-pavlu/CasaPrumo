"use client";

import { useId, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, Download, Eye, Minus, Pencil } from "lucide-react";
import { toast } from "sonner";
import { ScreenState, SkeletonBlock } from "@/components/blocks/screen-state";
import { useDemoRole } from "@/components/shell/demo-role";
import { Button } from "@/components/ui/button";
import { Card, CardLabel } from "@/components/ui/card";
import { demoDevices, demoUsers, type AppUser, type UserDevice } from "@/demo/users";
import { locales, type Locale } from "@/i18n/config";
import { formatClock, formatDayParts } from "@/lib/dates";
import type { Role } from "@/demo/types";
import {
  canEditCell,
  cellOf,
  flipCell,
  isNarrowed,
  matrixActions,
  type MatrixAction,
} from "@/lib/permission-edits";
import {
  accessScope,
  canManageUsers,
  moduleAccess,
  requiresTwoFactor,
  roles,
  shellPages,
  type RolePermissionRow,
  type ShellPage,
} from "@/lib/permissions";
import { cn } from "@/lib/utils";
import type { StaffDeviceRow, UserRow } from "@/server/users";
import { ConfirmDialog } from "./confirm-dialog";
import {
  changeRoleAction,
  deactivateUserAction,
  endAllStaffSessionsAction,
  endStaffSessionAction,
  inviteUserAction,
  reactivateUserAction,
  renewInviteAction,
  resetTwoFactorAction,
  restorePermissionsAction,
  setPermissionAction,
} from "./users-actions";
import {
  canChangeRole,
  canDeactivate,
  deactivateUser,
  devicesFor,
  emptyInvite,
  invitableRoles,
  inviteUser,
  reactivateUser,
  roleDraftOf,
  signOutDevice,
  twoFactorState,
  userState,
  usersFor,
  validateInvite,
  validateRoleDraft,
  type InviteDraft,
  type InviteErrors,
  type RoleDraft,
  type RoleErrors,
} from "./users-logic";

const fieldClass =
  "min-h-11 w-full rounded-md border border-input bg-card px-2.5 text-base text-ink md:min-h-9 md:text-[13.5px] aria-invalid:border-destructive";
const labelClass = "flex flex-col gap-1.5 text-[12.5px] font-semibold text-ink-soft";
const th =
  "px-2 py-2.5 text-left text-[11px] font-semibold tracking-[0.04em] text-muted-foreground uppercase";
const td = "border-t border-border px-2 py-2.5 align-top";

const stateTone = {
  active: "bg-[#E6F3EC] text-success",
  invited: "bg-[#FFF4E0] text-[#8A5200]",
  inactive: "bg-[#EEF0F2] text-ink-soft",
} as const;

const twoFactorTone = {
  on: "text-success",
  required: "text-[#8A5200]",
  optional: "text-muted-foreground",
} as const;

/** "Пн 07/12 08:05" in São Paulo time. */
function moment(iso: string, locale: Locale): string {
  const { weekday, date } = formatDayParts(iso.slice(0, 10), locale);
  return `${weekday} ${date} ${formatClock(iso)}`;
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="text-base font-semibold">{children}</h2>;
}

/** A row of the users service as the screen's user (one name for both languages). */
function fromRow(row: UserRow): AppUser {
  const position = row.position ?? "";
  return {
    id: row.id,
    name: { ru: row.name, "pt-BR": row.name },
    email: row.email,
    role: row.role,
    position: { ru: position, "pt-BR": position },
    status: row.status,
    locale: row.locale,
    totpEnabled: row.totpEnabled,
    lastLoginAt: row.lastLoginAt,
    contractorWork: row.contractorWork,
    inviteExpiresAt: row.inviteExpiresAt,
  };
}

/** Real data for the screen (B-12): the owner's list and who is looking; null in the demo. */
export interface UsersTabData {
  users: UserRow[];
  /** Staff devices (B-12b); owners' own devices are on «Безопасность». */
  devices: StaffDeviceRow[];
  /** The stored role matrix (B-12c). */
  permissions: RolePermissionRow[];
  viewerId: string;
}

function fromDeviceRow(row: StaffDeviceRow, unknown: string, noIp: string): UserDevice {
  return {
    id: row.id,
    userId: row.userId,
    label: row.label || unknown,
    place: row.ip ?? noIp,
    lastActiveAt: row.lastActiveAt,
  };
}

/** A fresh invitation link, shown once for the owner to copy. */
interface ShownLink {
  name: string;
  email: string;
  link: string;
}

type Refused = "demo" | "signed_out" | "forbidden" | "not_allowed" | "error";

/**
 * Settings → «Пользователи и права» (S-24, A-28b, B-12): users with invite
 * and deactivate (never delete), the role × module matrix read from
 * `src/lib/permissions.ts`, and in the demo the signed-in devices.
 * With the real sign-in (`real`) the list is the `users` table and every
 * change goes through the users service with the journal (server actions in
 * `users-actions.ts`); an invitation shows its link once for the owner to
 * copy, until the company mailbox exists. In the demo the changes stay on
 * this screen, as in Phase A.
 */
export function UsersTab({ real = null }: { real?: UsersTabData | null }) {
  const t = useTranslations("usersSettings");
  const tRoles = useTranslations("shell.roles");
  const tSections = useTranslations("sectionTitles");
  const locale = useLocale() as Locale;
  const [role] = useDemoRole();
  const [users, setUsers] = useState<readonly AppUser[]>(() => (real ? real.users.map(fromRow) : demoUsers));
  const [devices, setDevices] = useState<readonly UserDevice[]>(demoDevices);
  const toDevices = (rows: readonly StaffDeviceRow[]) =>
    rows.map((row) => fromDeviceRow(row, t("devices.unknown"), t("devices.noIp")));
  const [realDevices, setRealDevices] = useState<readonly UserDevice[]>(() =>
    real ? toDevices(real.devices) : [],
  );
  /** A real change's answer: the people and staff devices as the server has them now. */
  const apply = (result: { users: UserRow[]; devices: StaffDeviceRow[] }) => {
    setUsers(result.users.map(fromRow));
    setRealDevices(toDevices(result.devices));
  };
  const [permissions, setPermissions] = useState<readonly RolePermissionRow[]>(() => real?.permissions ?? []);
  const [shown, setShown] = useState<ShownLink | null>(null);
  const [, startTransition] = useTransition();
  // Real data comes only to the owner (the page and the service check it); the demo filters by role.
  const visibleUsers = real ? users : usersFor(role, users);
  const visibleDevices = real ? realDevices : devicesFor(role, devices);
  const canEdit = real ? true : canManageUsers(role);
  const isSelf = (user: AppUser) => (real ? user.id === real.viewerId : user.role === "owner");

  const refused = (status: Refused) => toast.error(t(`failed.${status}`));

  return (
    <ScreenState
      skeleton={
        <div className="flex flex-col gap-4">
          <SkeletonBlock className="h-72" />
          <SkeletonBlock className="h-96" />
        </div>
      }
      empty={{ text: t("empty") }}
    >
      <div className="flex flex-col gap-4" data-testid="users-tab">
        <h1 className="sr-only">{t("title")}</h1>
        <UsersCard
          real={real !== null}
          canEdit={canEdit}
          users={visibleUsers}
          isSelf={isSelf}
          shown={shown}
          onCloseLink={() => setShown(null)}
          onInvite={async (draft) => {
            if (!real) {
              const errors = validateInvite(draft, users);
              if (Object.keys(errors).length > 0) return errors;
              const result = inviteUser(role, users, draft, `user-${Date.now().toString(36)}`);
              setUsers(result.users);
              toast.success(t("invite.sent", { email: result.user.email }), {
                description: t("invite.sentNote"),
              });
              return null;
            }
            const result = await inviteUserAction(draft);
            if (result.status === "invalid") return result.errors;
            if (result.status !== "ok") {
              refused(result.status);
              return {};
            }
            apply(result);
            setShown({ name: draft.name.trim(), email: result.email, link: result.link });
            return null;
          }}
          onRenew={(user) =>
            startTransition(async () => {
              const result = await renewInviteAction(user.id);
              if (result.status !== "ok") return void refused(result.status);
              apply(result);
              setShown({ name: user.name[locale], email: user.email, link: result.link });
            })
          }
          onDeactivate={(user) => {
            if (!real) {
              const result = deactivateUser(role, users, devices, user.id);
              setUsers(result.users);
              setDevices(result.devices);
              toast(t("deactivated", { name: user.name[locale], count: result.signedOut }));
              return;
            }
            startTransition(async () => {
              const result = await deactivateUserAction(user.id);
              if (result.status !== "ok") return void refused(result.status);
              apply(result);
              if (shown?.email === user.email) setShown(null);
              toast(t("deactivated", { name: user.name[locale], count: result.endedSessions }));
            });
          }}
          devicesOf={(user) => visibleDevices.filter((d) => d.userId === user.id).length}
          onResetTwoFactor={(user) =>
            startTransition(async () => {
              const result = await resetTwoFactorAction(user.id);
              if (result.status !== "ok") return void refused(result.status);
              apply(result);
              toast(t("resetDone", { name: user.name[locale], count: result.endedSessions }));
            })
          }
          onChangeRole={async (user, draft) => {
            const result = await changeRoleAction(user.id, draft);
            if (result.status === "invalid") return result.errors;
            if (result.status === "open_jobs") return "open_jobs";
            if (result.status !== "ok") {
              refused(result.status);
              return {};
            }
            apply(result);
            toast(t(result.changed ? "role.saved" : "role.unchanged", { name: user.name[locale] }));
            return null;
          }}
          onSignOutAll={(user) =>
            startTransition(async () => {
              const result = await endAllStaffSessionsAction(user.id);
              if (result.status !== "ok") return void refused(result.status);
              apply(result);
              toast(t("signedOutAll", { name: user.name[locale], count: result.ended }));
            })
          }
          onReactivate={(user) => {
            if (!real) {
              setUsers(reactivateUser(role, users, user.id).users);
              toast(t("reactivated", { name: user.name[locale] }));
              return;
            }
            startTransition(async () => {
              const result = await reactivateUserAction(user.id);
              if (result.status !== "ok") return void refused(result.status);
              apply(result);
              toast(
                t(result.state === "active" ? "reactivated" : "reactivatedInvited", {
                  name: user.name[locale],
                }),
              );
            });
          }}
        />
        <MatrixCard
          edits={
            real
              ? {
                  rows: permissions,
                  onFlip: (r, page, action) =>
                    startTransition(async () => {
                      const from = cellOf(permissions, r, page);
                      const cell = flipCell(r, page, from, action);
                      const result = await setPermissionAction({ role: r, module: page, from, cell });
                      if (result.status === "conflict") {
                        setPermissions(result.permissions);
                        return void toast.error(t("matrix.conflict"));
                      }
                      if (result.status !== "ok") return void refused(result.status);
                      setPermissions(result.permissions);
                      toast(t("matrix.saved", { role: tRoles(r), module: tSections(page) }));
                    }),
                  onRestore: () =>
                    startTransition(async () => {
                      const result = await restorePermissionsAction();
                      if (result.status !== "ok") return void refused(result.status);
                      setPermissions(result.permissions);
                      toast(t("matrix.restored", { count: result.changed }));
                    }),
                }
              : null
          }
        />
        <DevicesCard
          real={real !== null}
          canEdit={canEdit}
          users={visibleUsers}
          devices={visibleDevices}
          onSignOut={(device) => {
            if (!real) {
              setDevices(signOutDevice(role, devices, device.id).devices);
              toast(t("devices.signedOut", { device: device.label }));
              return;
            }
            startTransition(async () => {
              const result = await endStaffSessionAction(device.id);
              if (result.status !== "ok") return void refused(result.status);
              apply(result);
              toast(t("devices.signedOut", { device: device.label }));
            });
          }}
        />
      </div>
    </ScreenState>
  );
}

interface UsersCardProps {
  real: boolean;
  canEdit: boolean;
  users: readonly AppUser[];
  isSelf: (user: AppUser) => boolean;
  shown: ShownLink | null;
  onCloseLink: () => void;
  onInvite: (draft: InviteDraft) => Promise<InviteErrors | null>;
  onRenew: (user: AppUser) => void;
  onDeactivate: (user: AppUser) => void;
  onReactivate: (user: AppUser) => void;
  /** Signed-in devices of the person (real data; 0 in the demo, where the card handles them). */
  devicesOf: (user: AppUser) => number;
  onResetTwoFactor: (user: AppUser) => void;
  onSignOutAll: (user: AppUser) => void;
  /** Real data only (B-12c): errors to show, "open_jobs", or null when saved. */
  onChangeRole: (user: AppUser, draft: RoleDraft) => Promise<RoleErrors | "open_jobs" | null>;
}

function UsersCard({
  real,
  canEdit,
  users,
  isSelf,
  shown,
  onCloseLink,
  onInvite,
  onRenew,
  onDeactivate,
  onReactivate,
  devicesOf,
  onResetTwoFactor,
  onSignOutAll,
  onChangeRole,
}: UsersCardProps) {
  const t = useTranslations("usersSettings");
  const tRoles = useTranslations("shell.roles");
  const locale = useLocale() as Locale;
  const [inviting, setInviting] = useState(false);
  const [confirm, setConfirm] = useState<AppUser | null>(null);
  const [confirmReset, setConfirmReset] = useState<AppUser | null>(null);
  const [editing, setEditing] = useState<AppUser | null>(null);

  return (
    <Card className="gap-3 p-4" data-testid="users-list">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <CardLabel>{t("users.label")}</CardLabel>
          <SectionTitle>{t("users.title", { count: users.length })}</SectionTitle>
          <p className="text-[13px] text-muted-foreground">{t("users.lead")}</p>
        </div>
        {canEdit && !inviting && (
          <Button className="min-h-11" onClick={() => setInviting(true)}>
            {t("invite.open")}
          </Button>
        )}
      </div>

      {shown && <InviteLinkPanel shown={shown} onClose={onCloseLink} />}

      {inviting && (
        <InviteForm
          real={real}
          onCancel={() => setInviting(false)}
          onSubmit={async (draft) => {
            const errors = await onInvite(draft);
            if (!errors) setInviting(false);
            return errors;
          }}
        />
      )}

      {editing && (
        <RoleForm
          key={editing.id}
          user={editing}
          onCancel={() => setEditing(null)}
          onSubmit={async (draft) => {
            const answer = await onChangeRole(editing, draft);
            if (answer === null) setEditing(null);
            return answer;
          }}
        />
      )}

      <ul className="flex flex-col">
        <li
          aria-hidden
          className="hidden grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.2fr)_auto] gap-3 px-1 pb-1.5 text-[11px] font-semibold tracking-[0.04em] text-muted-foreground uppercase lg:grid"
        >
          <span>{t("users.cols.name")}</span>
          <span>{t("users.cols.role")}</span>
          <span>{t("users.cols.status")}</span>
          <span>{t("users.cols.twoFactor")}</span>
          <span>{t("users.cols.lastLogin")}</span>
          <span className="w-28" />
        </li>
        {users.map((user) => {
          const state = userState(user);
          const twoFactor = twoFactorState(user);
          const self = isSelf(user);
          const work = user.role === "contractor" ? (user.contractorWork ?? []) : [];
          return (
            <li
              key={user.id}
              data-testid={`user-${user.id}`}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 border-t border-border px-1 py-3 lg:grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.2fr)_auto] lg:items-center"
            >
              <div className="col-span-2 flex min-w-0 flex-col lg:col-span-1">
                <span className="text-[14px] font-semibold">{user.name[locale]}</span>
                <span className="truncate text-[12.5px] text-muted-foreground">{user.email}</span>
              </div>
              <div className="flex flex-col text-[13px]">
                <span className="font-semibold">{tRoles(user.role)}</span>
                <span className="text-[12.5px] text-muted-foreground">
                  {[user.position[locale], ...work.map((w) => t(`invite.works.${w}`))]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              <div className="flex flex-col items-end gap-0.5 justify-self-end lg:items-start lg:justify-self-start">
                <span
                  className={cn("rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold", stateTone[state])}
                >
                  {t(`state.${state}`)}
                </span>
                {real && user.status === "invited" && (
                  <span className="text-[11.5px] text-muted-foreground">
                    {user.inviteExpiresAt
                      ? t("inviteUntil", { when: moment(user.inviteExpiresAt, locale) })
                      : t("inviteNone")}
                  </span>
                )}
              </div>
              <span className={cn("text-[13px]", twoFactorTone[twoFactor])}>
                <span className="text-muted-foreground lg:hidden">{t("users.cols.twoFactor")}: </span>
                {t(`twoFactor.${twoFactor}`)}
              </span>
              <span className="text-right text-[13px] text-ink-soft tabular-nums lg:text-left">
                <span className="text-muted-foreground lg:hidden">{t("users.cols.lastLogin")}: </span>
                {user.lastLoginAt ? moment(user.lastLoginAt, locale) : t("users.never")}
              </span>
              <div className="col-span-2 flex flex-wrap gap-2 lg:col-span-1 lg:w-28 lg:flex-col lg:items-end">
                {canEdit && real && user.status === "invited" && (
                  <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => onRenew(user)}>
                    {t("renew")}
                  </Button>
                )}
                {canEdit && real && !self && canChangeRole(user) && (
                  <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => setEditing(user)}>
                    {t("role.open")}
                  </Button>
                )}
                {canEdit && !self && canDeactivate(user) && (
                  <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => setConfirm(user)}>
                    {t("deactivate")}
                  </Button>
                )}
                {canEdit && real && !self && user.role !== "owner" && user.totpEnabled && (
                  <Button
                    variant="outline"
                    className="min-h-11 md:min-h-9"
                    onClick={() => setConfirmReset(user)}
                  >
                    {t("resetTwoFactor")}
                  </Button>
                )}
                {canEdit && real && !self && user.role !== "owner" && devicesOf(user) > 0 && (
                  <Button
                    variant="outline"
                    className="min-h-11 md:min-h-9"
                    onClick={() => onSignOutAll(user)}
                  >
                    {t("signOutAll")}
                  </Button>
                )}
                {canEdit && user.status === "inactive" && (
                  <Button
                    variant="outline"
                    className="min-h-11 md:min-h-9"
                    onClick={() => onReactivate(user)}
                  >
                    {t("reactivate")}
                  </Button>
                )}
                {self && <span className="text-[12.5px] text-muted-foreground">{t("you")}</span>}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="text-[12.5px] text-muted-foreground">{t(real ? "users.noteReal" : "users.note")}</p>

      <ConfirmDialog
        open={confirm !== null}
        title={t("confirm.title", { name: confirm?.name[locale] ?? "" })}
        body={t("confirm.body")}
        confirmLabel={t("deactivate")}
        cancelLabel={t("confirm.cancel")}
        destructive
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm) onDeactivate(confirm);
          setConfirm(null);
        }}
      />
      <ConfirmDialog
        open={confirmReset !== null}
        title={t("confirmReset.title", { name: confirmReset?.name[locale] ?? "" })}
        body={t("confirmReset.body")}
        confirmLabel={t("resetTwoFactor")}
        cancelLabel={t("confirm.cancel")}
        destructive
        onCancel={() => setConfirmReset(null)}
        onConfirm={() => {
          if (confirmReset) onResetTwoFactor(confirmReset);
          setConfirmReset(null);
        }}
      />
    </Card>
  );
}

/**
 * The invitation link, shown once after «Пригласить» or «Новая ссылка»
 * (B-12): no company mailbox yet, so the owner passes it on (WhatsApp).
 * The server keeps only its hash; leaving the screen hides it for good.
 */
function InviteLinkPanel({ shown, onClose }: { shown: ShownLink; onClose: () => void }) {
  const t = useTranslations("usersSettings.link");
  const [copied, setCopied] = useState(false);
  const id = useId();
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border bg-accent-soft p-3"
      data-testid="invite-link"
      role="status"
    >
      <h3 className="text-[14px] font-semibold">{t("title", { name: shown.name })}</h3>
      <label htmlFor={id} className="sr-only">
        {t("field")}
      </label>
      <input
        id={id}
        readOnly
        value={shown.link}
        onFocus={(e) => e.currentTarget.select()}
        className={cn(fieldClass, "font-mono text-[12.5px] md:text-[12.5px]")}
        data-testid="invite-link-value"
      />
      <p className="text-[12.5px] text-ink-soft">{t("body", { email: shown.email })}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          className="min-h-11 md:min-h-9"
          onClick={() =>
            void navigator.clipboard
              ?.writeText(shown.link)
              .then(() => setCopied(true))
              .catch(() => undefined)
          }
        >
          {copied ? t("copied") : t("copy")}
        </Button>
        <Button variant="outline" className="min-h-11 md:min-h-9" onClick={onClose}>
          {t("close")}
        </Button>
      </div>
    </div>
  );
}

function InviteForm({
  real,
  onSubmit,
  onCancel,
}: {
  real: boolean;
  onSubmit: (draft: InviteDraft) => Promise<InviteErrors | null>;
  onCancel: () => void;
}) {
  const t = useTranslations("usersSettings.invite");
  const tRoles = useTranslations("shell.roles");
  const [draft, setDraft] = useState<InviteDraft>(emptyInvite);
  const [errors, setErrors] = useState<InviteErrors>({});
  const [pending, startTransition] = useTransition();

  const set = <K extends keyof InviteDraft>(key: K, value: InviteDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    if (errors[key])
      setErrors((e) => {
        const next = { ...e };
        delete next[key];
        return next;
      });
  };
  const props = (key: keyof InviteDraft) => ({
    "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": errors[key] ? `invite-${key}-error` : undefined,
  });
  const error = (key: keyof InviteDraft) =>
    errors[key] ? (
      <span id={`invite-${key}-error`} className="text-[12.5px] font-normal text-destructive">
        {t(`errors.${errors[key]}`)}
      </span>
    ) : null;

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3"
      data-testid="invite-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          const result = await onSubmit(draft);
          if (result) setErrors(result);
        });
      }}
    >
      <h3 className="text-[14px] font-semibold">{t("title")}</h3>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
        <label className={labelClass}>
          {t("name")}
          <input
            className={fieldClass}
            value={draft.name}
            onChange={(e) => set("name", e.target.value)}
            {...props("name")}
          />
          {error("name")}
        </label>
        <label className={labelClass}>
          {t("email")}
          <input
            className={fieldClass}
            type="email"
            inputMode="email"
            autoComplete="off"
            value={draft.email}
            onChange={(e) => set("email", e.target.value)}
            {...props("email")}
          />
          {error("email")}
        </label>
        <label className={labelClass}>
          {t("role")}
          <select
            className={fieldClass}
            value={draft.role}
            onChange={(e) => set("role", e.target.value as InviteDraft["role"])}
            {...props("role")}
          >
            <option value="">{t("rolePick")}</option>
            {invitableRoles.map((r) => (
              <option key={r} value={r}>
                {tRoles(r)}
              </option>
            ))}
          </select>
          {error("role")}
        </label>
        <label className={labelClass}>
          {t("position")}
          <input
            className={fieldClass}
            value={draft.position}
            onChange={(e) => set("position", e.target.value)}
            {...props("position")}
          />
          {error("position")}
        </label>
        <label className={labelClass}>
          {t("locale")}
          <select
            className={fieldClass}
            value={draft.locale}
            onChange={(e) => set("locale", e.target.value as Locale)}
          >
            {locales.map((l) => (
              <option key={l} value={l}>
                {t(`locales.${l === "ru" ? "ru" : "pt"}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {draft.role === "contractor" && (
        <fieldset
          className="flex flex-col gap-1.5"
          aria-invalid={errors.work ? true : undefined}
          aria-describedby={errors.work ? "invite-work-error" : undefined}
        >
          <legend className="mb-1.5 text-[12.5px] font-semibold text-ink-soft">{t("work")}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {(["ads", "content"] as const).map((w) => (
              <label key={w} className="flex min-h-11 items-center gap-2 text-[13.5px] md:min-h-9">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={draft.work.includes(w)}
                  onChange={(e) =>
                    set("work", e.target.checked ? [...draft.work, w] : draft.work.filter((x) => x !== w))
                  }
                />
                {t(`works.${w}`)}
              </label>
            ))}
          </div>
          {error("work")}
        </fieldset>
      )}
      {draft.role && requiresTwoFactor(draft.role) && (
        <p className="text-[12.5px] text-[#8A5200]">{t("twoFactorNote")}</p>
      )}
      <p className="text-[12.5px] text-muted-foreground">{t(real ? "noteReal" : "note")}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={pending}>
          {t("submit")}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}

/**
 * «Изменить роль» (B-12c): a staff member's role, position and, for a
 * contractor, their work. The server refuses the owner role and an installer
 * with unfinished visits; the change applies at the person's next click.
 */
function RoleForm({
  user,
  onSubmit,
  onCancel,
}: {
  user: AppUser;
  onSubmit: (draft: RoleDraft) => Promise<RoleErrors | "open_jobs" | null>;
  onCancel: () => void;
}) {
  const t = useTranslations("usersSettings");
  const tRoles = useTranslations("shell.roles");
  const locale = useLocale() as Locale;
  const [draft, setDraft] = useState<RoleDraft>(() => roleDraftOf(user, locale));
  const [errors, setErrors] = useState<RoleErrors>({});
  const [openJobs, setOpenJobs] = useState(false);
  const [pending, startTransition] = useTransition();
  const set = <K extends keyof RoleDraft>(key: K, value: RoleDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setOpenJobs(false);
    if (errors[key])
      setErrors((e) => {
        const next = { ...e };
        delete next[key];
        return next;
      });
  };
  const props = (key: keyof RoleDraft) => ({
    "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": errors[key] ? `role-${key}-error` : undefined,
  });
  const error = (key: keyof RoleDraft) =>
    errors[key] ? (
      <span id={`role-${key}-error`} className="text-[12.5px] font-normal text-destructive">
        {t(`invite.errors.${errors[key]}`)}
      </span>
    ) : null;

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3"
      data-testid="role-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const found = validateRoleDraft(draft);
        if (Object.keys(found).length > 0) return void setErrors(found);
        startTransition(async () => {
          const answer = await onSubmit(draft);
          if (answer === "open_jobs") setOpenJobs(true);
          else if (answer) setErrors(answer);
        });
      }}
    >
      <h3 className="text-[14px] font-semibold">{t("role.title", { name: user.name[locale] })}</h3>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
        <label className={labelClass}>
          {t("invite.role")}
          <select
            className={fieldClass}
            value={draft.role}
            onChange={(e) => set("role", e.target.value as RoleDraft["role"])}
            {...props("role")}
          >
            {invitableRoles.map((r) => (
              <option key={r} value={r}>
                {tRoles(r)}
              </option>
            ))}
          </select>
          {error("role")}
        </label>
        <label className={labelClass}>
          {t("invite.position")}
          <input
            className={fieldClass}
            value={draft.position}
            onChange={(e) => set("position", e.target.value)}
            {...props("position")}
          />
          {error("position")}
        </label>
      </div>
      {draft.role === "contractor" && (
        <fieldset
          className="flex flex-col gap-1.5"
          aria-invalid={errors.work ? true : undefined}
          aria-describedby={errors.work ? "role-work-error" : undefined}
        >
          <legend className="mb-1.5 text-[12.5px] font-semibold text-ink-soft">{t("invite.work")}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {(["ads", "content"] as const).map((w) => (
              <label key={w} className="flex min-h-11 items-center gap-2 text-[13.5px] md:min-h-9">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={draft.work.includes(w)}
                  onChange={(e) =>
                    set("work", e.target.checked ? [...draft.work, w] : draft.work.filter((x) => x !== w))
                  }
                />
                {t(`invite.works.${w}`)}
              </label>
            ))}
          </div>
          {error("work")}
        </fieldset>
      )}
      {openJobs && (
        <p className="text-[13px] text-destructive" role="alert">
          {t("role.openJobs")}
        </p>
      )}
      <p className="text-[12.5px] text-muted-foreground">{t("role.note")}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={pending}>
          {t("role.submit")}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onCancel}>
          {t("invite.cancel")}
        </Button>
      </div>
    </form>
  );
}

function Mark({ on, icon: Icon, label }: { on: boolean; icon: typeof Eye; label: string }) {
  return (
    <span
      className={cn(
        "inline-flex size-6 items-center justify-center rounded-md",
        on ? "bg-accent-soft text-primary" : "text-border-strong",
      )}
      title={label}
    >
      {on ? <Icon className="size-3.5" aria-hidden /> : <Minus className="size-3" aria-hidden />}
    </span>
  );
}

/** The stored matrix and what the owner may do with it (B-12c); absent in the demo. */
interface MatrixEdits {
  rows: readonly RolePermissionRow[];
  onFlip: (role: Role, module: ShellPage, action: MatrixAction) => void;
  onRestore: () => void;
}

/**
 * Role × module × view/edit/export. In the demo: §4's defaults
 * (`moduleAccess` and `accessScope` in `src/lib/permissions.ts`). With real
 * data: the stored `role_permissions` rows the server checks on every
 * request; the owner switches a right off and on again, never beyond §4
 * (`canEditCell`), and can put everything back to the defaults.
 */
function MatrixCard({ edits }: { edits: MatrixEdits | null }) {
  const t = useTranslations("usersSettings.matrix");
  const tRoles = useTranslations("shell.roles");
  const tSections = useTranslations("sectionTitles");
  const [confirmRestore, setConfirmRestore] = useState(false);
  const labels: Record<MatrixAction, string> = { view: t("view"), edit: t("edit"), export: t("export") };
  const icons: Record<MatrixAction, typeof Eye> = { view: Eye, edit: Pencil, export: Download };
  const anyNarrowed =
    edits !== null && roles.some((r) => shellPages.some((page) => isNarrowed(edits.rows, r, page)));

  const cell = (r: Role, page: ShellPage) => {
    const access = edits ? cellOf(edits.rows, r, page) : moduleAccess(r, page);
    const said = matrixActions.filter((a) => access[a]).map((a) => labels[a]);
    if (!edits)
      return (
        <span
          className="inline-flex gap-0.5"
          role="img"
          aria-label={said.length ? said.join(", ") : t("none")}
        >
          {matrixActions.map((a) => (
            <Mark key={a} on={access[a]} icon={icons[a]} label={labels[a]} />
          ))}
        </span>
      );
    return (
      <span className="inline-flex gap-0.5" role="group" aria-label={`${tRoles(r)} · ${tSections(page)}`}>
        {matrixActions.map((a) => {
          if (!canEditCell(r, page, a))
            return <Mark key={a} on={access[a]} icon={icons[a]} label={labels[a]} />;
          const Icon = icons[a];
          return (
            <button
              key={a}
              type="button"
              aria-pressed={access[a]}
              aria-label={labels[a]}
              data-testid={`matrix-${page}-${r}-${a}`}
              onClick={() => edits.onFlip(r, page, a)}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none md:min-h-7 md:min-w-7"
            >
              <span
                className={cn(
                  "inline-flex size-6 items-center justify-center rounded-md border",
                  access[a]
                    ? "border-transparent bg-accent-soft text-primary"
                    : "border-dashed border-border-strong text-border-strong",
                )}
              >
                {access[a] ? (
                  <Icon className="size-3.5" aria-hidden />
                ) : (
                  <Minus className="size-3" aria-hidden />
                )}
              </span>
            </button>
          );
        })}
      </span>
    );
  };

  return (
    <Card className="gap-3 p-4" data-testid="permission-matrix">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <CardLabel>{t("label")}</CardLabel>
          <SectionTitle>{t("title")}</SectionTitle>
          <p className="text-[13px] text-muted-foreground">{t(edits ? "leadReal" : "lead")}</p>
        </div>
        {edits && anyNarrowed && (
          <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => setConfirmRestore(true)}>
            {t("restore")}
          </Button>
        )}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-soft" aria-label={t("legend")}>
        <li className="inline-flex items-center gap-1.5">
          <Mark on icon={Eye} label={t("view")} /> {t("view")}
        </li>
        <li className="inline-flex items-center gap-1.5">
          <Mark on icon={Pencil} label={t("edit")} /> {t("edit")}
        </li>
        <li className="inline-flex items-center gap-1.5">
          <Mark on icon={Download} label={t("export")} /> {t("export")}
        </li>
        <li className="inline-flex items-center gap-1.5">
          <Mark on={false} icon={Check} label={t("none")} /> {t("none")}
        </li>
      </ul>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[620px] border-collapse text-[13px]">
          <thead>
            <tr>
              <th scope="col" className={cn(th, "pl-0")}>
                {t("module")}
              </th>
              {roles.map((r) => (
                <th key={r} scope="col" className={th}>
                  {tRoles(r)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shellPages.map((page) => (
              <tr key={page} data-testid={`matrix-${page}`}>
                <th scope="row" className={cn(td, "pl-0 text-left font-semibold")}>
                  {tSections(page)}
                </th>
                {roles.map((r) => {
                  const scope = accessScope(r, page);
                  const narrowed = edits !== null && isNarrowed(edits.rows, r, page);
                  return (
                    <td key={r} className={td} data-testid={`matrix-${page}-${r}`}>
                      {cell(r, page)}
                      {scope && (
                        <span className="mt-1 block text-[11.5px] text-muted-foreground">
                          {t(`scope.${scope}`)}
                        </span>
                      )}
                      {narrowed && (
                        <span className="mt-1 block text-[11.5px] font-semibold text-[#8A5200]">
                          {t("narrowed")}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col gap-1 text-[12.5px] text-muted-foreground">
        <li>{t("installerNote")}</li>
        <li>{t("rowsNote")}</li>
        <li>{t(edits ? "noteReal" : "note")}</li>
      </ul>
      <ConfirmDialog
        open={confirmRestore}
        title={t("confirmRestore.title")}
        body={t("confirmRestore.body")}
        confirmLabel={t("restore")}
        cancelLabel={t("confirmRestore.cancel")}
        onCancel={() => setConfirmRestore(false)}
        onConfirm={() => {
          setConfirmRestore(false);
          edits?.onRestore();
        }}
      />
    </Card>
  );
}

function DevicesCard({
  real,
  canEdit,
  users,
  devices,
  onSignOut,
}: {
  real: boolean;
  canEdit: boolean;
  users: readonly AppUser[];
  devices: readonly UserDevice[];
  onSignOut: (device: UserDevice) => void;
}) {
  const t = useTranslations("usersSettings.devices");
  const locale = useLocale() as Locale;
  const name = (id: string) => users.find((u) => u.id === id)?.name[locale] ?? id;
  return (
    <Card className="gap-3 p-4" data-testid="users-devices">
      <div className="flex flex-col gap-1">
        <SectionTitle>{t("title", { count: devices.length })}</SectionTitle>
        <p className="text-[13px] text-muted-foreground">{t(real ? "leadReal" : "lead")}</p>
      </div>
      {devices.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{t("none")}</p>
      ) : (
        <ul className="flex flex-col">
          {devices.map((d) => (
            <li
              key={d.id}
              data-testid={`device-${d.id}`}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-border py-2.5 first:border-t-0"
            >
              <div className="flex min-w-0 flex-col">
                <span className="text-[13.5px] font-semibold">
                  {d.label} · {name(d.userId)}
                </span>
                <span className="text-[12.5px] text-muted-foreground">
                  {d.place} · {t("lastActive", { when: moment(d.lastActiveAt, locale) })}
                </span>
              </div>
              {d.current ? (
                <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-[11.5px] font-semibold text-primary">
                  {t("current")}
                </span>
              ) : (
                canEdit && (
                  <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => onSignOut(d)}>
                    {t("signOut")}
                  </Button>
                )
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-[12.5px] text-muted-foreground">{t(real ? "noteReal" : "note")}</p>
    </Card>
  );
}
