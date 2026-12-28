import { describe, expect, it } from "vitest";
import { demoPhotoConsents, demoPortfolio } from "@/demo/portfolio";
import { clients, orders } from "@/demo/orders";
import { consentAnswer } from "@/features/photo-consent/consent";
import { portfolioFileName, worksForKr } from "./data";

describe("portfolio (C-03)", () => {
  it("counts for the key result only works with photos before and after", () => {
    const [work] = demoPortfolio.works;
    const photos = [{ fileId: "f", jobId: "j" }];
    expect(
      worksForKr([
        { ...work, hasBefore: true, photos },
        { ...work, hasBefore: false, photos },
        { ...work, hasBefore: true, photos: [] },
      ]),
    ).toBe(1);
  });

  it("names a file by the order's number only", () => {
    expect(portfolioFileName("#0145", 2)).toBe("casa-prumo-obra-0145-2.jpg");
  });

  it("no recorded answer counts as no", () => {
    expect(consentAnswer(null)).toBe("no");
    expect(consentAnswer(undefined)).toBe("no");
    expect(consentAnswer({ answer: "anonymous" })).toBe("anonymous");
  });
});

describe("demo portfolio", () => {
  it("shows only works whose client agreed, and names no client", () => {
    for (const work of demoPortfolio.works) {
      expect(consentAnswer(demoPhotoConsents[work.orderNumber]), work.orderNumber).toBe("anonymous");
      const order = orders.find((o) => o.number === work.orderNumber)!;
      const client = clients.find((c) => c.id === order.clientId)!;
      expect(JSON.stringify(work)).not.toContain(client.firstName);
    }
  });
});
