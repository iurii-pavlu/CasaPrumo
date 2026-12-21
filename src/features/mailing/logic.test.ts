import { describe, expect, it } from "vitest";
import { clientRecords, orderServices } from "@/demo/clients";
import { mailingLog, mailingTemplates } from "@/demo/mailing";
import { clients, orders } from "@/demo/orders";
import { buildClientRows, emptySegment, matchesSegment } from "@/features/orders/segments";
import {
  buildQueue,
  logEntry,
  markSent,
  nextToOpen,
  openChat,
  queueCounters,
  renderTemplate,
  saoPauloNow,
  sortedLog,
  waChatLink,
} from "./logic";

const rows = buildClientRows(clients, orders, { records: clientRecords, orderServices });
const template = (code: string) => mailingTemplates.find((t) => t.code === code)!;

describe("mailing: templates", () => {
  it("fills {nome} and {promo}", () => {
    expect(renderTemplate("Olá, {nome}! {promo}.", { nome: "Ana", promo: "10% off" })).toBe(
      "Olá, Ana! 10% off.",
    );
  });

  it("leaves {promo} visible when the template has no offer", () => {
    expect(renderTemplate("{nome} {promo}", { nome: "Ana" })).toBe("Ana {promo}");
  });

  it("every seed template uses {nome}, and {promo} only when it has one", () => {
    for (const t of mailingTemplates) {
      expect(t.body).toContain("{nome}");
      expect(t.body.includes("{promo}")).toBe(t.promo !== undefined);
    }
  });
});

describe("mailing: consent rule (LGPD)", () => {
  it("clients without consent never enter the queue", () => {
    const queue = buildQueue(rows, template("VERAO"));
    const ids = new Set(queue.map((i) => i.clientId));
    expect(queue).toHaveLength(11);
    for (const r of rows) expect(ids.has(r.client.id)).toBe(r.consentSince !== null);
  });

  it("a segment of non-consented clients gives an empty queue", () => {
    const noConsent = rows.filter((r) => matchesSegment(r, { ...emptySegment, consent: "no" }));
    expect(noConsent.length).toBeGreaterThan(0);
    expect(buildQueue(noConsent, template("VERAO"))).toEqual([]);
  });

  it("December birthdays: 5 prepared chats, Patricia (no consent) left out", () => {
    const december = rows.filter((r) => matchesSegment(r, { ...emptySegment, birthMonth: 12 }));
    const queue = buildQueue(december, template("ANIV"));
    expect(queue.map((i) => i.firstName)).not.toContain("Patricia");
    expect(queue).toHaveLength(5);
    expect(queue[0].text).toContain(`Olá, ${queue[0].firstName}!`);
    expect(queue[0].text).toContain("10% de desconto");
  });

  it("the seed log only names clients who had consented before the send", () => {
    for (const e of mailingLog) {
      const since = clientRecords[e.clientId]?.consentSince;
      expect(since).toBeTruthy();
      expect(since! <= e.at.slice(0, 10)).toBe(true);
    }
  });
});

describe("mailing: bulk mode", () => {
  it("opens chats one by one and counts prepared / opened / sent", () => {
    let queue = buildQueue(rows.slice(0, 6), template("REVISAO"));
    const first = nextToOpen(queue)!;
    queue = openChat(queue, first.clientId);
    expect(nextToOpen(queue)?.clientId).not.toBe(first.clientId);
    queue = markSent(queue, first.clientId);
    expect(queueCounters(queue)).toEqual({ prepared: queue.length, opened: 1, sent: 1 });
  });

  it("only an opened chat can be marked as sent", () => {
    const queue = buildQueue(rows, template("REVISAO"));
    const id = queue[0].clientId;
    expect(markSent(queue, id)[0].status).toBe("prepared");
  });

  it("nothing left to open once every chat is opened", () => {
    let queue = buildQueue(rows, template("REVISAO"));
    for (const i of queue) queue = openChat(queue, i.clientId);
    expect(nextToOpen(queue)).toBeUndefined();
  });
});

describe("mailing: links and log", () => {
  it("builds a wa.me click-to-chat link with the text encoded", () => {
    expect(waChatLink("+55 47 99123-4567", "Olá & até")).toBe(
      "https://wa.me/5547991234567?text=Ol%C3%A1%20%26%20at%C3%A9",
    );
  });

  it("log is newest first, the same instant in order of adding", () => {
    const [item] = buildQueue(rows, template("VERAO"));
    const at = "2026-12-07T17:42:00-03:00";
    const opened = logEntry(item, "opened", at, 1);
    const sent = logEntry(item, "sent_marked", at, 2);
    const log = sortedLog([...mailingLog, opened, sent]);
    expect(log.slice(0, 2)).toEqual([sent, opened]);
    expect(log.at(-1)?.id).toBe("ml-1");
  });
});

describe("saoPauloNow", () => {
  it("writes the instant with the São Paulo offset, as the log keeps it", () => {
    expect(saoPauloNow(new Date("2026-12-21T13:05:09.123Z"))).toBe("2026-12-21T10:05:09-03:00");
    expect(saoPauloNow(new Date("2026-12-22T01:00:00Z"))).toBe("2026-12-21T22:00:00-03:00");
  });
});
