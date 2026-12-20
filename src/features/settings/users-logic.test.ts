import { describe, expect, it } from "vitest";
import { people } from "@/demo/company";
import { demoDevices, demoUsers } from "@/demo/users";
import { roles } from "@/lib/permissions";
import {
  canChangeRole,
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
  parseInvite,
  parseRoleDraft,
  roleDraftOf,
  validateInvite,
  validateRoleDraft,
  type InviteDraft,
} from "./users-logic";

const invite: InviteDraft = {
  name: "Ana Gerente",
  email: "  Gerente@CasaPrumo.example ",
  role: "manager",
  position: "Gerente comercial",
  locale: "pt-BR",
  work: [],
};

describe("demo users seed", () => {
  it("has one user per person, with invented addresses and no secrets", () => {
    expect(demoUsers.map((u) => u.id)).toEqual(people.map((p) => p.id));
    for (const user of demoUsers) {
      expect(user.email.endsWith(".example"), user.id).toBe(true);
      const keys = Object.keys(user).join(" ").toLowerCase();
      expect(keys, user.id).not.toMatch(/password|hash|secret|token/);
    }
  });

  it("puts every device on a known user, and only one is this device", () => {
    for (const d of demoDevices)
      expect(
        demoUsers.some((u) => u.id === d.userId),
        d.id,
      ).toBe(true);
    expect(demoDevices.filter((d) => d.current)).toHaveLength(1);
  });
});

describe("access (data layer, not only the screen)", () => {
  it("gives users and devices to the owner only", () => {
    for (const role of roles) {
      expect(usersFor(role, demoUsers).length > 0, role).toBe(role === "owner");
      expect(devicesFor(role, demoDevices).length > 0, role).toBe(role === "owner");
    }
  });

  it("refuses every change from any role but the owner", () => {
    for (const role of roles.filter((r) => r !== "owner")) {
      expect(() => inviteUser(role, demoUsers, invite, "x"), role).toThrow();
      expect(() => deactivateUser(role, demoUsers, demoDevices, "installer-1"), role).toThrow();
      expect(() => reactivateUser(role, demoUsers, "installer-1"), role).toThrow();
      expect(() => signOutDevice(role, demoDevices, "dev-installer-phone"), role).toThrow();
    }
  });
});

describe("states", () => {
  it("shows 2FA as on, or required while not on yet, for every role", () => {
    const owner = demoUsers.find((u) => u.role === "owner")!;
    const installer = demoUsers.find((u) => u.role === "installer")!;
    expect(twoFactorState(owner)).toBe("on");
    expect(twoFactorState(installer)).toBe("on");
    expect(twoFactorState({ ...installer, totpEnabled: false })).toBe("required");
    expect(twoFactorState({ ...installer, role: "manager", totpEnabled: false })).toBe("required");
  });

  it("shows the stored status: a person who set a password is active before the first full sign-in", () => {
    const user = demoUsers[1];
    expect(userState(user)).toBe("active");
    expect(userState({ ...user, lastLoginAt: null })).toBe("active");
    expect(userState({ ...user, status: "inactive" })).toBe("inactive");
  });

  it("takes the real invited status as it is (B-12)", () => {
    expect(userState({ ...demoUsers[1], status: "invited" })).toBe("invited");
    expect(canDeactivate({ ...demoUsers[1], status: "invited" })).toBe(true);
  });
});

describe("invitations", () => {
  it("never hands out the owner role", () => {
    expect(invitableRoles).not.toContain("owner");
    expect(validateInvite({ ...invite, role: "owner" }, demoUsers).role).toBe("roleRequired");
  });

  it("asks for name, a real-looking e-mail, role and position", () => {
    expect(validateInvite(emptyInvite, demoUsers)).toEqual({
      name: "nameRequired",
      email: "emailInvalid",
      role: "roleRequired",
      position: "positionRequired",
    });
    expect(validateInvite({ ...invite, email: "ana@" }, demoUsers).email).toBe("emailInvalid");
  });

  it("refuses an address already in the list, whatever the case", () => {
    expect(validateInvite({ ...invite, email: "MESTRE@casaprumo.example" }, demoUsers).email).toBe(
      "emailTaken",
    );
  });

  it("adds the user invited, never signed in, 2FA off", () => {
    const { users, user } = inviteUser("owner", demoUsers, invite, "user-new");
    expect(users).toHaveLength(demoUsers.length + 1);
    expect(user).toMatchObject({
      email: "gerente@casaprumo.example",
      role: "manager",
      status: "invited",
      lastLoginAt: null,
      totpEnabled: false,
    });
    expect(userState(user)).toBe("invited");
    expect(twoFactorState(user)).toBe("required");
  });

  it("asks a contractor's work and keeps it for contractors only", () => {
    const contractor: InviteDraft = { ...invite, role: "contractor", work: [] };
    expect(validateInvite(contractor, demoUsers).work).toBe("workRequired");
    expect(validateInvite({ ...contractor, work: ["content"] }, demoUsers).work).toBeUndefined();
    const parsed = parseInvite({ ...contractor, work: ["content", "ads", "content"] });
    expect(parsed.ok && parsed.value.contractorWork).toEqual(["ads", "content"]);
    const manager = parseInvite({ ...invite, work: ["ads"] });
    expect(manager.ok && manager.value.contractorWork).toEqual([]);
  });

  it("parses for the server: trimmed, address lower-cased, lengths bounded", () => {
    const parsed = parseInvite({ ...invite, name: "  Ana  " });
    expect(parsed).toEqual({
      ok: true,
      value: {
        name: "Ana",
        email: "gerente@casaprumo.example",
        role: "manager",
        position: "Gerente comercial",
        locale: "pt-BR",
        contractorWork: [],
      },
    });
    expect(parseInvite({ ...invite, name: "x".repeat(81) })).toEqual({
      ok: false,
      errors: { name: "nameTooLong" },
    });
    expect(parseInvite({ ...invite, position: "x".repeat(61) }).ok).toBe(false);
    expect(parseInvite({ ...invite, role: "owner" }).ok).toBe(false);
    expect(parseInvite({ ...invite, locale: "en" as never }).ok).toBe(false);
  });

  it("refuses an invalid draft even if the screen skipped the check", () => {
    expect(() => inviteUser("owner", demoUsers, emptyInvite, "x")).toThrow();
  });
});

describe("deactivation, never deletion", () => {
  it("turns the user off and signs out all their devices at once", () => {
    const result = deactivateUser("owner", demoUsers, demoDevices, "installer-1");
    expect(result.users).toHaveLength(demoUsers.length);
    expect(result.users.find((u) => u.id === "installer-1")?.status).toBe("inactive");
    expect(result.devices.some((d) => d.userId === "installer-1")).toBe(false);
    expect(result.signedOut).toBe(1);
    expect(result.devices).toHaveLength(demoDevices.length - 1);
  });

  it("does not let the owner lock themselves out", () => {
    const owner = demoUsers.find((u) => u.role === "owner")!;
    expect(canDeactivate(owner)).toBe(false);
    expect(() => deactivateUser("owner", demoUsers, demoDevices, owner.id)).toThrow();
  });

  it("gives access back on reactivation", () => {
    const off = deactivateUser("owner", demoUsers, demoDevices, "accountant").users;
    const back = reactivateUser("owner", off, "accountant");
    expect(back.users.find((u) => u.id === "accountant")?.status).toBe("active");
    expect(back.audit?.change).toBe("reactivated");
    expect(reactivateUser("owner", demoUsers, "accountant").audit).toBeNull();
  });

  it("signs out a remote device but not the one in use", () => {
    expect(signOutDevice("owner", demoDevices, "dev-owner-phone").devices).toHaveLength(
      demoDevices.length - 1,
    );
    expect(() => signOutDevice("owner", demoDevices, "dev-owner-pc")).toThrow();
  });
});

describe("journal entries (BACKEND §3.7, §8.1)", () => {
  it("returns one Settings entry per change, with ids only", () => {
    const invited = inviteUser("owner", demoUsers, invite, "user-new").audit;
    expect(invited).toEqual({
      section: "settings",
      action: "create",
      entity: { type: "user", id: "user-new" },
      change: "invited",
    });
    const off = deactivateUser("owner", demoUsers, demoDevices, "installer-1").audit;
    expect(off).toMatchObject({ action: "update", change: "deactivated", signedOut: 1 });
    const device = signOutDevice("owner", demoDevices, "dev-owner-phone").audit;
    expect(device).toMatchObject({ action: "delete", entity: { type: "device", id: "dev-owner-phone" } });
    for (const entry of [invited, off, device]) expect(JSON.stringify(entry)).not.toMatch(/@/);
  });
});

describe("role, position and contractor work (B-12c)", () => {
  const contractor = demoUsers.find((u) => u.role === "contractor")!;
  const owner = demoUsers.find((u) => u.role === "owner")!;

  it("starts from the person as they stand", () => {
    const draft = roleDraftOf(contractor, "ru");
    expect(draft.role).toBe("contractor");
    expect(roleDraftOf({ ...contractor, contractorWork: ["ads"] }, "ru").work).toEqual(["ads"]);
    expect(roleDraftOf({ ...contractor, role: "manager" }, "ru").work).toEqual([]);
  });

  it("never on the owner or a deactivated person", () => {
    expect(canChangeRole(owner)).toBe(false);
    expect(canChangeRole({ ...contractor, status: "inactive" })).toBe(false);
    expect(canChangeRole(contractor)).toBe(true);
  });

  it("checks like an invitation: no owner role, work for a contractor, a position", () => {
    expect(validateRoleDraft({ role: "owner", position: "Dono", work: [] })).toEqual({
      role: "roleRequired",
    });
    expect(validateRoleDraft({ role: "contractor", position: "Vídeos", work: [] })).toEqual({
      work: "workRequired",
    });
    expect(validateRoleDraft({ role: "manager", position: " ", work: [] })).toEqual({
      position: "positionRequired",
    });
    expect(validateRoleDraft({ role: "manager", position: "x".repeat(61), work: [] })).toEqual({
      position: "positionTooLong",
    });
  });

  it("the server keeps work for contractors only, in a fixed order, without repeats", () => {
    expect(
      parseRoleDraft({ role: "contractor", position: " Vídeos ", work: ["content", "ads", "content"] }),
    ).toEqual({
      ok: true,
      value: { role: "contractor", position: "Vídeos", contractorWork: ["ads", "content"] },
    });
    expect(parseRoleDraft({ role: "manager", position: "Atendimento", work: ["ads"] })).toEqual({
      ok: true,
      value: { role: "manager", position: "Atendimento", contractorWork: [] },
    });
    expect(parseRoleDraft({ role: "owner", position: "Dono", work: [] }).ok).toBe(false);
  });
});
