import { describe, expect, it } from "vitest";
import { locales } from "@/i18n/config";
import { roles, shellPages } from "@/lib/permissions";
import { appModule, userLocale, userRole } from "./enums";

// The database enums and the app's lists must not drift apart (B-02).
describe("database enums", () => {
  it("user_role has the app's roles", () => {
    expect(userRole.enumValues).toEqual(roles);
  });

  it("app_module has every module of the role matrix", () => {
    expect(appModule.enumValues).toEqual(shellPages);
  });

  it("user_locale has the app's languages", () => {
    expect(userLocale.enumValues).toEqual(locales);
  });
});
