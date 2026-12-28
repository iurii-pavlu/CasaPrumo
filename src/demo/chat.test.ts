import { describe, expect, it } from "vitest";
import { locales } from "@/i18n/config";
import { pagesFor, visiblePages } from "@/lib/permissions";
import { contractorPanelFor, demoViewer } from "@/features/contractor/panel";
import { roas } from "@/features/marketing/logic";
import { socialFor } from "@/features/social/access";
import { chatScriptFor, type ChatScript } from "./chat";
import { socialPosts } from "./social";
import { campaigns } from "./marketing";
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

  it("give the contractor only their own campaigns on every page they open", () => {
    const panel = contractorPanelFor(demoViewer("contractor"), "contractor-ads", "all")!;
    const all = (script: ChatScript) =>
      [script.intro, ...script.chips].flatMap((a) => a.lines.flatMap((l) => Object.values(l))).join(" ");
    for (const page of visiblePages("contractor")) {
      const text = all(chatScriptFor(page, "contractor", ["ads"]));
      expect(text, page).toContain(formatMoneyWhole(panel.kpis.spendCents!));
      expect(text, page).toContain(formatMoneyWhole(panel.kpis.revenueCents));
      // No client names and no company totals (paid orders and reviews of the sprint, cash).
      for (const word of [
        "Beatriz",
        "Ana",
        "Patrícia",
        "Marcos",
        "Fernanda",
        "Rafael",
        "25",
        "отзыв",
        "avalia",
      ])
        expect(text, `${page}: ${word}`).not.toContain(word);
    }
    const ig03 = campaigns.find((c) => c.code === "IG03")!;
    expect(chatScriptFor("partner-panel", "contractor", ["ads"]).intro.lines[1].ru).toContain(
      String(roas(ig03.revenueCents, ig03.spendCents)).replace(".", ","),
    );
    expect(chatScriptFor("partner-panel", "owner")).toBe(chatScriptFor("goals", "contractor", ["ads"]));
  });

  it("give the content contractor only their own posts on every page they open", () => {
    const view = socialFor(demoViewer("contractor", "contractor-content"), socialPosts)!;
    const youtube = view.posts.find((p) => p.status === "published")!;
    const all = (script: ChatScript) =>
      [script.intro, ...script.chips].flatMap((a) => a.lines.flatMap((l) => Object.values(l))).join(" ");
    for (const page of pagesFor("contractor", ["content"])) {
      const text = all(chatScriptFor(page, "contractor", ["content"]));
      expect(text, page).toContain(new Intl.NumberFormat("pt-BR").format(youtube.stats!.views));
      for (const word of ["Beatriz", "Fernanda", "Mariana", "R$", "подписч", "seguidor", "IG03"])
        expect(text, `${page}: ${word}`).not.toContain(word);
    }
    expect(view.posts.filter((p) => p.status === "scheduled")).toHaveLength(3);
    expect(view.posts.filter((p) => p.status === "draft")).toHaveLength(1);
  });

  it("give a contractor with no known work no figures at all", () => {
    const all = (script: ChatScript) =>
      [script.intro, ...script.chips].flatMap((a) => a.lines.flatMap((l) => Object.values(l))).join(" ");
    for (const page of visiblePages("contractor")) {
      const text = all(chatScriptFor(page, "contractor"));
      expect(text, page).not.toMatch(/\d/);
      expect(chatScriptFor(page, "contractor"), page).not.toBe(chatScriptFor(page, "contractor", ["ads"]));
      expect(chatScriptFor(page, "contractor"), page).not.toBe(
        chatScriptFor(page, "contractor", ["content"]),
      );
    }
  });
});
