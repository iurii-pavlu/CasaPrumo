import { describe, expect, it } from "vitest";
import { orderStatuses } from "@/demo/types";
import { leadSources } from "@/demo/leads";
import { refusalReasons } from "@/demo/orders-board";
import { partnerStatuses, partnerTypes } from "@/demo/partners";
import { priceTestSteps } from "@/demo/price-test";
import { locales } from "@/i18n/config";
import { roles, shellPages } from "@/lib/permissions";
import {
  appModule,
  leadSource,
  orderStatus,
  partnerStatus,
  partnerType,
  priceStepCode,
  refusalReason,
  userLocale,
  userRole,
} from "./enums";

// The database enums and the app's lists must not drift apart (B-02, B-04).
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

  it("lead_source has the sources of the new-lead form", () => {
    expect(leadSource.enumValues).toEqual(Object.keys(leadSources));
  });

  it("partner_type and partner_status match Partners", () => {
    expect(partnerType.enumValues).toEqual(partnerTypes);
    expect(partnerStatus.enumValues).toEqual(partnerStatuses);
  });

  it("price_step_code has the rows of the price test", () => {
    expect(priceStepCode.enumValues).toEqual(priceTestSteps);
  });

  it("refusal_reason has the reasons of the pipeline", () => {
    expect(refusalReason.enumValues).toEqual(refusalReasons);
  });

  it("order_status has every board column, in board order", () => {
    const boardOnly = orderStatus.enumValues.filter((s) => (orderStatuses as readonly string[]).includes(s));
    expect(boardOnly).toEqual(orderStatuses);
  });
});
