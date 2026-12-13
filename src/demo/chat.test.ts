import { describe, expect, it } from "vitest";
import { locales } from "@/i18n/config";
import { visiblePages } from "@/lib/permissions";
import { chatScriptFor } from "./chat";
import { orders } from "./orders";
import { aiSpend } from "./settings";
import { formatMoney, formatMoneyWhole } from "@/lib/format";

describe("chat scripts", () => {
  it("have an intro and at least one chip in every language for every owner page", () => {
    for (const page of visiblePages("owner")) {
      const script = chatScriptFor(page);
      for (const locale of locales) {
        expect(script.intro.question[locale], `${page} ${locale}`).not.toBe("");
        expect(script.intro.lines.every((l) => l[locale].length > 0)).toBe(true);
        expect(script.chips.length).toBeGreaterThan(0);
      }
    }
  });

  it("quote the seed amounts on Orders", () => {
    const ana = orders.find((o) => o.number === "#0142");
    const text = chatScriptFor("orders").intro.lines[0].ru;
    expect(text).toContain(formatMoneyWhole(ana?.amountCents ?? 0));
  });

  it("quote the AI spend on Settings", () => {
    const text = chatScriptFor("settings").intro.lines[0].ru;
    expect(text).toContain(formatMoney(aiSpend.monthCents));
  });
});
