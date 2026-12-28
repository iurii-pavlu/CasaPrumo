import { describe, expect, it } from "vitest";
import type { CaseStatus, CaseType } from "@/demo/cases";
import { ledgerCategories, type PayModel, type PayoutStatus } from "@/demo/finance";
import type { TaskStatus } from "@/demo/goals-week";
import { leadSources, type FollowUpKind, type FollowUpStatus } from "@/demo/leads";
import type { MailingStatus } from "@/demo/mailing";
import { orderStatuses, type ContractorWork, type KeyResult } from "@/demo/types";
import { refusalReasons } from "@/demo/orders-board";
import { partnerStatuses, partnerTypes } from "@/demo/partners";
import { priceTestSteps } from "@/demo/price-test";
import { locales } from "@/i18n/config";
import { aiEngines, aiPromptLangs, aiPromptSegments } from "@/lib/ai-visibility";
import { measurementJobTypes, measurementUnits } from "@/lib/measurements";
import { roles, shellPages } from "@/lib/permissions";
import {
  aiEngine,
  aiPromptLang,
  appModule,
  caseStatus,
  clientChannel,
  contractorWork,
  caseType,
  followUpKind,
  followUpStatus,
  krUnit,
  messageStatus,
  taskStatus,
  ledgerCategory,
  ledgerType,
  leadSource,
  measurementJobType,
  measurementUnit,
  orderStatus,
  partnerStatus,
  partnerType,
  payModelType,
  payoutStatus,
  priceStepCode,
  refusalReason,
  userLocale,
  userRole,
} from "./enums";

// The database enums and the app's lists must not drift apart (B-02, B-04, B-05a, B-05b).
describe("database enums", () => {
  it("the AI visibility enums have the lists of the check form (C-21)", () => {
    expect(aiEngine.enumValues).toEqual(aiEngines);
    expect(aiPromptLang.enumValues).toEqual(aiPromptLangs);
    expect(clientChannel.enumValues).toEqual(aiPromptSegments);
  });

  it("contractor_work has the app's kinds of contractor work", () => {
    const kinds: readonly ContractorWork[] = ["ads", "content"];
    expect(contractorWork.enumValues).toEqual(kinds);
  });

  it("user_role has the app's roles", () => {
    expect(userRole.enumValues).toEqual(roles);
  });

  it("app_module has every module of the role matrix", () => {
    expect(appModule.enumValues).toEqual(shellPages);
  });

  it("user_locale has the app's languages", () => {
    expect(userLocale.enumValues).toEqual(locales);
  });

  it("measurement_job_type and measurement_unit match the measurement templates", () => {
    expect(measurementJobType.enumValues).toEqual(measurementJobTypes);
    expect(measurementUnit.enumValues).toEqual(measurementUnits);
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

  it("ledger_type and ledger_category cover the Finance categories", () => {
    expect(ledgerType.enumValues).toEqual(Object.keys(ledgerCategories));
    const all = new Set(Object.values(ledgerCategories).flat());
    expect([...ledgerCategory.enumValues].sort()).toEqual([...all].sort());
  });

  it("pay_model_type and payout_status match Finance → Payouts", () => {
    const types: readonly PayModel["type"][] = ["fixed", "fixed_plus_bonus", "pct_of_job"];
    expect(payModelType.enumValues).toEqual(types);
    const statuses: readonly PayoutStatus[] = ["due", "paid"];
    expect(payoutStatus.enumValues).toEqual(statuses);
  });

  it("case_type and case_status match Orders → Кейсы", () => {
    const types: readonly CaseType[] = ["complaint", "warranty"];
    const statuses: readonly CaseStatus[] = ["open", "in_progress", "resolved"];
    expect(caseType.enumValues).toEqual(types);
    expect(caseStatus.enumValues).toEqual(statuses);
  });

  it("kr_unit and task_status match Goals", () => {
    const units: readonly KeyResult["unit"][] = ["count", "percent", "moneyCents", "boolean"];
    const statuses: readonly TaskStatus[] = ["todo", "in_progress", "scheduled", "done"];
    expect(krUnit.enumValues).toEqual(units);
    expect(taskStatus.enumValues).toEqual(statuses);
  });

  it("follow_up_kind and follow_up_status match the follow-up queue", () => {
    const kinds: readonly FollowUpKind[] = ["retorno_24h", "ultimo_72h"];
    const statuses: readonly FollowUpStatus[] = ["pending", "sent_marked", "cancelled"];
    expect(followUpKind.enumValues).toEqual(kinds);
    expect(followUpStatus.enumValues).toEqual(statuses);
  });

  it("message_status matches the Mailing log", () => {
    const statuses: readonly MailingStatus[] = ["prepared", "opened", "sent_marked"];
    expect(messageStatus.enumValues).toEqual(statuses);
  });
});
