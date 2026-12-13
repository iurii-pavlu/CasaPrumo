"use client";

import { useState } from "react";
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
import {
  accessScope,
  canManageUsers,
  moduleAccess,
  requiresTwoFactor,
  roles,
  shellPages,
  type ModuleAccess,
} from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./confirm-dialog";
import {
  canDeactivate,
  deactivateUser,
  devicesFor,
  emptyInvite,
  invitableRoles,
  inviteUser,
  reactivateUser,
  signOutDevice,
  twoFactorState,
  userState,
  usersFor,
  validateInvite,
  type InviteDraft,
  type InviteErrors,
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

/**
 * Settings → «Пользователи и права» (S-24 `GUESS`, A-28b): users with invite
 * and deactivate (never delete), the role × module matrix read from
 * `src/lib/permissions.ts`, and the signed-in devices with remote sign-out.
 * In the prototype changes stay on this screen; Phase B moves them to the
 * users service with the journal (docs/BACKEND.md §7, §8.1).
 */
export function UsersTab() {
  const t = useTranslations("usersSettings");
  const locale = useLocale() as Locale;
  const [role] = useDemoRole();
  const [users, setUsers] = useState<readonly AppUser[]>(demoUsers);
  const [devices, setDevices] = useState<readonly UserDevice[]>(demoDevices);
  const visibleUsers = usersFor(role, users);
  const visibleDevices = devicesFor(role, devices);
  const canEdit = canManageUsers(role);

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
          canEdit={canEdit}
          users={visibleUsers}
          onInvite={(draft) => {
            const errors = validateInvite(draft, users);
            if (Object.keys(errors).length > 0) return errors;
            const result = inviteUser(role, users, draft, `user-${Date.now().toString(36)}`);
            setUsers(result.users);
            toast.success(t("invite.sent", { email: result.user.email }), {
              description: t("invite.sentNote"),
            });
            return null;
          }}
          onDeactivate={(user) => {
            const result = deactivateUser(role, users, devices, user.id);
            setUsers(result.users);
            setDevices(result.devices);
            toast(t("deactivated", { name: user.name[locale], count: result.signedOut }));
          }}
          onReactivate={(user) => {
            setUsers(reactivateUser(role, users, user.id).users);
            toast(t("reactivated", { name: user.name[locale] }));
          }}
        />
        <MatrixCard />
        <DevicesCard
          canEdit={canEdit}
          users={visibleUsers}
          devices={visibleDevices}
          onSignOut={(device) => {
            setDevices(signOutDevice(role, devices, device.id).devices);
            toast(t("devices.signedOut", { device: device.label }));
          }}
        />
      </div>
    </ScreenState>
  );
}

interface UsersCardProps {
  canEdit: boolean;
  users: readonly AppUser[];
  onInvite: (draft: InviteDraft) => InviteErrors | null;
  onDeactivate: (user: AppUser) => void;
  onReactivate: (user: AppUser) => void;
}

function UsersCard({ canEdit, users, onInvite, onDeactivate, onReactivate }: UsersCardProps) {
  const t = useTranslations("usersSettings");
  const tRoles = useTranslations("shell.roles");
  const locale = useLocale() as Locale;
  const [inviting, setInviting] = useState(false);
  const [confirm, setConfirm] = useState<AppUser | null>(null);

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

      {inviting && (
        <InviteForm
          onCancel={() => setInviting(false)}
          onSubmit={(draft) => {
            const errors = onInvite(draft);
            if (!errors) setInviting(false);
            return errors;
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
                <span className="text-[12.5px] text-muted-foreground">{user.position[locale]}</span>
              </div>
              <div className="justify-self-end lg:justify-self-start">
                <span
                  className={cn("rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold", stateTone[state])}
                >
                  {t(`state.${state}`)}
                </span>
              </div>
              <span className={cn("text-[13px]", twoFactorTone[twoFactor])}>
                <span className="text-muted-foreground lg:hidden">{t("users.cols.twoFactor")}: </span>
                {t(`twoFactor.${twoFactor}`)}
              </span>
              <span className="text-right text-[13px] text-ink-soft tabular-nums lg:text-left">
                <span className="text-muted-foreground lg:hidden">{t("users.cols.lastLogin")}: </span>
                {user.lastLoginAt ? moment(user.lastLoginAt, locale) : t("users.never")}
              </span>
              <div className="col-span-2 flex lg:col-span-1 lg:w-28 lg:justify-end">
                {canEdit && canDeactivate(user) && (
                  <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => setConfirm(user)}>
                    {t("deactivate")}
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
                {user.role === "owner" && (
                  <span className="text-[12.5px] text-muted-foreground">{t("you")}</span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="text-[12.5px] text-muted-foreground">{t("users.note")}</p>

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
    </Card>
  );
}

function InviteForm({
  onSubmit,
  onCancel,
}: {
  onSubmit: (draft: InviteDraft) => InviteErrors | null;
  onCancel: () => void;
}) {
  const t = useTranslations("usersSettings.invite");
  const tRoles = useTranslations("shell.roles");
  const [draft, setDraft] = useState<InviteDraft>(emptyInvite);
  const [errors, setErrors] = useState<InviteErrors>({});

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
        const result = onSubmit(draft);
        if (result) setErrors(result);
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
      {draft.role && requiresTwoFactor(draft.role) && (
        <p className="text-[12.5px] text-[#8A5200]">{t("twoFactorNote")}</p>
      )}
      <p className="text-[12.5px] text-muted-foreground">{t("note")}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11">
          {t("submit")}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onCancel}>
          {t("cancel")}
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

/**
 * Role × module × view/edit/export. Read from `moduleAccess` and
 * `accessScope` in `src/lib/permissions.ts`, the functions the screens and
 * rules already use; Phase B seeds `role_permissions` from the same rows.
 */
function MatrixCard() {
  const t = useTranslations("usersSettings.matrix");
  const tRoles = useTranslations("shell.roles");
  const tSections = useTranslations("sectionTitles");

  const cell = (access: ModuleAccess) => {
    const said = [access.view && t("view"), access.edit && t("edit"), access.export && t("export")].filter(
      Boolean,
    );
    return (
      <span className="inline-flex gap-0.5" role="img" aria-label={said.length ? said.join(", ") : t("none")}>
        <Mark on={access.view} icon={Eye} label={t("view")} />
        <Mark on={access.edit} icon={Pencil} label={t("edit")} />
        <Mark on={access.export} icon={Download} label={t("export")} />
      </span>
    );
  };

  return (
    <Card className="gap-3 p-4" data-testid="permission-matrix">
      <div className="flex flex-col gap-1">
        <CardLabel>{t("label")}</CardLabel>
        <SectionTitle>{t("title")}</SectionTitle>
        <p className="text-[13px] text-muted-foreground">{t("lead")}</p>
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
                  return (
                    <td key={r} className={td} data-testid={`matrix-${page}-${r}`}>
                      {cell(moduleAccess(r, page))}
                      {scope && (
                        <span className="mt-1 block text-[11.5px] text-muted-foreground">
                          {t(`scope.${scope}`)}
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
        <li>{t("note")}</li>
      </ul>
    </Card>
  );
}

function DevicesCard({
  canEdit,
  users,
  devices,
  onSignOut,
}: {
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
        <p className="text-[13px] text-muted-foreground">{t("lead")}</p>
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
      <p className="text-[12.5px] text-muted-foreground">{t("note")}</p>
    </Card>
  );
}
