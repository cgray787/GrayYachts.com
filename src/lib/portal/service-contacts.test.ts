// Synthetic people only.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import BerthMarinaPage from "@/app/(portal)/portal/services/berth-marina/page";
import CaptainCrewPage from "@/app/(portal)/portal/services/captain-crew/page";
import EngineBoatPage from "@/app/(portal)/portal/services/engine-boat/page";
import InsurancePage from "@/app/(portal)/portal/services/insurance/page";
import ServicesPage from "@/app/(portal)/portal/services/page";
import { listedContact, SERVICE_CONTACTS, type ServiceContact, type ServiceSpot } from "./service-contacts";

const PAGES: [string, () => React.ReactElement, ServiceSpot[]][] = [
  ["Berth & Marina", BerthMarinaPage, ["moorageElliottBay", "moorageLeschi"]],
  ["Insurance", InsurancePage, ["insurance", "surveyor", "financing"]],
  ["Captain & Crew", CaptainCrewPage, ["captain", "crew"]],
  ["Engine & Boat", EngineBoatPage, ["engineTechnician", "fiberglass", "painting", "hullCleaning", "detailing", "canvas"]],
];
const SPOTS = Object.keys(SERVICE_CONTACTS) as ServiceSpot[];
const original = structuredClone(SERVICE_CONTACTS);
const show = (page: () => React.ReactElement) => renderToStaticMarkup(createElement(page));
const fill = (over: (spot: ServiceSpot) => object) => {
  for (const spot of SPOTS) {
    SERVICE_CONTACTS[spot] = { ...original[spot], name: `Zed ${spot}`, company: `Quux ${spot}`, phone: "+1 (206) 555-0100", email: `${spot}@example.test`, ...over(spot) } as ServiceContact;
  }
};
const TRACE = /Zed|Quux|555|example\.test|tel:/;
const count = (page: string, text: string) => page.split(text).length - 1;
afterEach(() => void Object.assign(SERVICE_CONTACTS, structuredClone(original)));

it("gives every role a spot on one page", () => {
  expect(SPOTS).toHaveLength(13);
  expect(PAGES.flatMap(([, , spots]) => spots).sort()).toEqual([...SPOTS].sort());
});

it("leads to financing from the Services overview, and promises nothing about it", () => {
  const overview = show(ServicesPage);
  expect(overview).toMatch(/href="\/portal\/services\/insurance"(?:(?!<\/a>).)*Insurance &amp; Financing/);
  for (const html of [overview, show(InsurancePage)]) expect(html).not.toMatch(/\brates?\b|\bapr\b|approv|\bterms\b|lender|\bbank\b|\d ?%/i);
});

it("keeps no details in the public file for anyone who is not confirmed", () => {
  for (const contact of Object.values(original)) if (contact.confirmed !== true) expect(Object.keys(contact).sort()).toEqual(["confirmed", "role"]);
});

describe.each(PAGES)("%s", (_name, page, spots) => {
  it("never shows an unconfirmed name, company, number or email", () => {
    for (const confirmed of [false, undefined, null, "true", 1]) {
      fill(() => ({ confirmed }));
      const html = show(page);
      expect(html).not.toMatch(TRACE);
      expect(count(html, "Details coming soon")).toBe(spots.length);
      expect(html).toContain("mailto:connor@grayyachts.com");
    }
  });

  it("shows a confirmed contact, and only that one", () => {
    fill((spot) => ({ confirmed: spot === spots[0] }));
    const html = show(page);
    for (const text of [`Zed ${spots[0]}`, `Quux ${spots[0]}`, 'href="tel:+12065550100"', `mailto:${spots[0]}@example.test`]) expect(html).toContain(text);
    for (const spot of spots.slice(1)) expect(html).not.toMatch(new RegExp(`(Zed|Quux) ${spot}|${spot}@`));
    expect(count(html, "Details coming soon")).toBe(spots.length - 1);
  });

  it("leaves out details that are missing, and stays coming soon without a name or company", () => {
    fill(() => ({ confirmed: true, name: undefined, phone: " ", email: undefined }));
    let html = show(page);
    expect(html).toContain(`Quux ${spots[0]}`);
    expect(html).not.toMatch(/tel:|undefined|example\.test/);
    fill(() => ({ confirmed: true, name: "", company: undefined }));
    html = show(page);
    expect(html).not.toMatch(TRACE);
    expect(count(html, "Details coming soon")).toBe(spots.length);
  });
});

it("reads a confirmed company without a person", () => {
  expect(listedContact({ role: "Canvas", company: "Quux", confirmed: true })).toEqual({ title: "Quux", company: null, phone: null, email: null });
});

it("the service pages claim nothing about the marinas and never link the lapsed marina domain", () => {
  const root = path.resolve(__dirname, "../../app/(portal)/portal/services");
  const source = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx")).map((f) => readFileSync(path.join(root, f), "utf8")).join("\n");
  expect(source).not.toMatch(/concierge|24\/7|\d+-\d+ ?ft|premier|premium|full-service|experienced staff|sheltered|protected moorage|stunning|minutes from|easy access|ideal for/i);
  expect(source).not.toMatch(/elliottbaymarina\.|https?:\/\//i);
});
