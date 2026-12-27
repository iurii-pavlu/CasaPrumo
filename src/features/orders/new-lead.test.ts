import { describe, expect, it } from "vitest";
import { clients, orders } from "@/demo/orders";
import {
  buildLead,
  findDuplicate,
  maskPhone,
  nextOrderNumber,
  normalisePhone,
  parseWaText,
  phoneMatchesMask,
  sourceForCode,
  validateLead,
  type NewLeadForm,
} from "./new-lead";

const form: NewLeadForm = {
  phone: "(47) 99123-4567",
  name: "Bianca",
  cityId: "blumenau",
  district: "Vila Nova",
  task: "Карниз в спальню",
  source: "ig_ads",
  campaignCode: "IG03",
  photos: 0,
  consent: true,
};

describe("new lead: pasted wa.me text", () => {
  it("finds the campaign code in brackets", () => {
    expect(parseWaText("Olá! Quero instalar um trilho no cortineiro (IG03)").campaignCode).toBe("IG03");
    expect(parseWaText("oi (igdm)").campaignCode).toBe("IGDM");
    expect(parseWaText("Olá, vi o anúncio").campaignCode).toBeNull();
  });

  it("reads an encoded link with the phone", () => {
    const parsed = parseWaText(
      "https://wa.me/5547991234567?text=Ol%C3%A1%21%20Quero%20or%C3%A7amento%20%28GA01%29",
    );
    expect(parsed).toEqual({ campaignCode: "GA01", phoneDigits: "5547991234567" });
  });

  it("does not break on a stray percent sign", () => {
    expect(parseWaText("desconto 10% (IG02)").campaignCode).toBe("IG02");
  });
});

describe("new lead: phone", () => {
  it("normalises Brazilian numbers to E.164 digits", () => {
    expect(normalisePhone("(47) 99123-4567")).toBe("5547991234567");
    expect(normalisePhone("+55 47 3322-0920")).toBe("554733220920");
    expect(normalisePhone("047 99123-4567")).toBe("5547991234567");
    expect(normalisePhone("12345")).toBeNull();
    expect(normalisePhone("+1 415 555 0100")).toBeNull();
  });

  it("masks like the demo phones and matches masks position by position", () => {
    expect(maskPhone("5547991234567")).toBe("+55 47 9····-4567");
    expect(phoneMatchesMask("5547990002218", "+55 47 9····-2218")).toBe(true);
    expect(phoneMatchesMask("5547990002219", "+55 47 9····-2218")).toBe(false);
    expect(phoneMatchesMask("554790002218", "+55 47 9····-2218")).toBe(false);
  });

  it("finds Ana Ribeiro by her phone", () => {
    expect(findDuplicate(normalisePhone("47 98877-2218"), clients)?.firstName).toBe("Ana Ribeiro");
    expect(findDuplicate(normalisePhone("47 98877-0000"), clients)).toBeNull();
    expect(findDuplicate(null, clients)).toBeNull();
  });
});

const campaigns = [
  { code: "IG03", channel: "meta" },
  { code: "GA01", channel: "google_ads" },
  { code: "GM01", channel: "google_maps" },
  { code: "CP01", channel: "other" },
] as const;

describe("new lead: source and saving", () => {
  it("maps campaign codes to sources", () => {
    expect(sourceForCode("IG03", campaigns)).toBe("ig_ads");
    expect(sourceForCode("GA01", campaigns)).toBe("google_ads");
    expect(sourceForCode("GM01", campaigns)).toBe("google_maps");
    expect(sourceForCode("CP01", campaigns)).toBe("other");
    expect(sourceForCode("IGDM", campaigns)).toBe("instagram_dm");
    expect(sourceForCode("ZZ99", campaigns)).toBeNull();
    expect(sourceForCode(null, campaigns)).toBeNull();
  });

  it("numbers the next order after the highest one", () => {
    expect(nextOrderNumber(orders)).toBe("#0153");
    expect(nextOrderNumber([])).toBe("#0001");
  });

  it("lists the fields that stop saving", () => {
    expect(validateLead(form)).toEqual([]);
    expect(validateLead({ ...form, phone: "123", name: " ", task: "" })).toEqual(["phone", "name", "task"]);
  });

  it("creates a new client and a new-lead order", () => {
    const { client, isNewClient, order } = buildLead(form, clients, orders);
    expect(isNewClient).toBe(true);
    expect(client).toMatchObject({
      firstName: "Bianca",
      district: "Vila Nova",
      phoneMasked: "+55 47 9····-4567",
      marketingConsent: true,
      channel: "B2C",
    });
    expect(order).toMatchObject({
      number: "#0153",
      clientId: client.id,
      status: "new_lead",
      amountCents: null,
      source: { ru: "IG реклама · IG03", "pt-BR": "Anúncio IG · IG03" },
    });
  });

  it("attaches the order to the existing client when the phone matches", () => {
    const { client, isNewClient, order } = buildLead(
      { ...form, phone: "47 98877-2218", name: "Ana" },
      clients,
      orders,
    );
    expect(isNewClient).toBe(false);
    expect(client.id).toBe("c-ana");
    expect(order.clientId).toBe("c-ana");
  });

  it("refuses to save without a valid phone", () => {
    expect(() => buildLead({ ...form, phone: "1" }, clients, orders)).toThrow();
  });
});
