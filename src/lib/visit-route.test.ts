import { describe, expect, it } from "vitest";
import { linkRange, pinColor, PIN_COLORS, pinShifts, routeLinks } from "./visit-route";

const stop = (n: number) => ({ id: `v${n}`, target: `-26.9${n},-49.0${n}` });
const query = (href: string) => new URL(href).searchParams;

describe("the day's route in the navigator (MAP-2)", () => {
  it("drives to one visit without stops in between, from where the phone is", () => {
    const [link] = routeLinks([stop(1)]);
    expect(link!.href.startsWith("https://www.google.com/maps/dir/?api=1&")).toBe(true);
    const q = query(link!.href);
    expect(q.get("destination")).toBe("-26.91,-49.01");
    expect(q.get("dir_action")).toBe("navigate");
    expect(q.get("travelmode")).toBe("driving");
    expect(q.has("waypoints")).toBe(false);
    expect(q.has("origin")).toBe(false);
  });

  it("keeps the order, four visits to a link", () => {
    const links = routeLinks([1, 2, 3, 4, 5, 6].map(stop));
    expect(links.map((l) => l.ids)).toEqual([
      ["v1", "v2", "v3", "v4"],
      ["v5", "v6"],
    ]);
    const q = query(links[0]!.href);
    expect(q.get("waypoints")).toBe("-26.91,-49.01|-26.92,-49.02|-26.93,-49.03");
    expect(q.get("destination")).toBe("-26.94,-49.04");
    expect(query(links[1]!.href).get("waypoints")).toBe("-26.95,-49.05");
    expect(routeLinks([])).toEqual([]);
  });

  it("splits long addresses before Google's limit, and an address never adds a stop", () => {
    const long = (id: string) => ({ id, target: `Rua ${"ção ".repeat(70)}|x, Blumenau, SC` });
    const links = routeLinks([long("a"), long("b"), long("c")]);
    expect(links.length).toBe(3);
    for (const link of links) expect(link.href.length < 2600).toBe(true);
    const two = routeLinks([{ id: "a", target: "Rua A|B, 1" }, stop(2)]);
    expect(query(two[0]!.href).get("waypoints")).toBe("Rua A B, 1");
  });

  it("names the visits of a link", () => {
    const numberOf = (id: string) => Number(id.slice(1));
    const [first, second] = routeLinks([1, 2, 3, 4, 5].map(stop));
    expect(linkRange(first!, numberOf)).toBe("1–4");
    expect(linkRange(second!, numberOf)).toBe("5");
    expect(linkRange(routeLinks([stop(2), stop(4)])[0]!, numberOf)).toBe("2, 4");
  });

  it("moves pins of one building apart and leaves the others", () => {
    const a = { lat: -26.9, lng: -49 };
    const b = { lat: -26.8, lng: -49 };
    expect(pinShifts([a, b, { ...a }], 30)).toEqual([-15, 0, 15]);
    expect(pinShifts([a], 30)).toEqual([0]);
    expect(pinColor(PIN_COLORS.length)).toBe(PIN_COLORS[0]);
  });
});
