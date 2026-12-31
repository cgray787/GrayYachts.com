// Several people using the portal at the same time, and what each may see.
//
// Everything in src/ runs for real, including both Supabase client factories.
// Only the edges are fake: the request's cookies, and `fetch`, which answers as
// Supabase Auth, the database, file storage and GrayYachts Sign. A session,
// client or answer kept in shared module state would therefore show up here.
//
// The fake database does NOT enforce row-level security, so these tests prove
// the checks in code. portal-cross-vessel-rls.test.ts covers the policies.
// Synthetic data only.
import { AsyncLocalStorage } from "node:async_hooks";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockGraySign, type MockRecipient } from "@/lib/graysign/mock";
import type { PortalEnvelope } from "@/lib/graysign/server";
import { createClient } from "@/lib/supabase/server";
import { FakeDb } from "./fake-db.test-helper";

const SUPABASE = "https://synthetic-portal.supabase.co";
const GRAYSIGN = "https://api.example.test";
const SERVICE_KEY = "service-key-synthetic";

/** Who is making the current request. Follows each request through its awaits. */
const request = vi.hoisted(() => ({ caller: null as unknown as AsyncLocalStorage<string | null> }));
request.caller = new AsyncLocalStorage();

vi.mock("next/headers", () => ({
  cookies: async () => {
    const who = request.caller.getStore();
    const session = { access_token: `token-${who}`, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 4102444800, user: {} };
    return {
      getAll: () => (who ? [{ name: "sb-synthetic-portal-auth-token", value: JSON.stringify(session) }] : []),
      set: () => {},
    };
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import ContractsPage from "@/app/(portal)/portal/contracts/page";
import { GET as certificateRoute } from "@/app/(portal)/portal/contracts/[id]/certificate/route";
import { POST as signRoute } from "@/app/(portal)/portal/contracts/[id]/sign/route";
import { GET as signedPdfRoute } from "@/app/(portal)/portal/contracts/[id]/signed-pdf/route";
import DashboardPage from "@/app/(portal)/portal/dashboard/page";
import YachtPage from "@/app/(portal)/portal/my-yachts/[id]/page";
import { GET as downloadRoute } from "@/app/api/portal/documents/[documentId]/download/route";
import { GET as documentsRoute } from "@/app/api/portal/vessels/[vesselId]/documents/route";
import { GET as membersRoute } from "@/app/api/portal/vessels/[vesselId]/members/route";
import { GET as vesselsRoute } from "@/app/api/portal/vessels/route";

/* ───── People, boats, documents and contracts ───── */

const uuid = (kind: number, n: number) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BOAT_A = uuid(1, 1);
const BOAT_B = uuid(1, 2);
const NO_SUCH_ID = uuid(9, 9);

const PEOPLE = ["ownerA", "coOwnerA", "ownerB", "captainA", "spouseA", "mixed", "removedA"] as const;
type Person = (typeof PEOPLE)[number];
const idOf = (p: Person) => uuid(3, PEOPLE.indexOf(p) + 1);
const emailOf = (p: Person) => `${p.toLowerCase()}@example.test`;
const nameOf = (p: Person) => `First${p}`;

/** Role per boat. `mixed` is a captain on boat A and a co-owner of boat B. */
const ROLES: Record<Person, Record<string, string>> = {
  ownerA: { [BOAT_A]: "owner" },
  coOwnerA: { [BOAT_A]: "co_owner" },
  ownerB: { [BOAT_B]: "owner" },
  captainA: { [BOAT_A]: "captain" },
  spouseA: { [BOAT_A]: "spouse" },
  mixed: { [BOAT_A]: "captain", [BOAT_B]: "co_owner" },
  removedA: {},
};

interface Doc { id: string; boat: string; title: string; folder: string; source: string; ownersOnly: boolean }
const docsFor = (boat: string, tag: string, base: number): Doc[] => [
  { id: uuid(2, base + 1), boat, title: `${tag}-signed-listing`, folder: "listing_agreement", source: "graysign", ownersOnly: true },
  // Filed by the signing service outside the owners' folders: the source marks it.
  { id: uuid(2, base + 2), boat, title: `${tag}-signed-elsewhere`, folder: "marketing_assets", source: "graysign", ownersOnly: true },
  { id: uuid(2, base + 3), boat, title: `${tag}-offer`, folder: "offers_closing", source: "broker_upload", ownersOnly: true },
  { id: uuid(2, base + 4), boat, title: `${tag}-survey`, folder: "survey_mechanical", source: "broker_upload", ownersOnly: false },
  { id: uuid(2, base + 5), boat, title: `${tag}-brochure`, folder: "marketing_assets", source: "broker_upload", ownersOnly: false },
];
const DOCS = [...docsFor(BOAT_A, "alpha", 0), ...docsFor(BOAT_B, "bravo", 10)];

/** The rule, written out independently of the code under test. */
const maySee = (p: Person, d: Doc) => {
  const role = ROLES[p][d.boat];
  return role !== undefined && (!d.ownersOnly || role === "owner" || role === "co_owner");
};
const visibleTitles = (p: Person, boat: string) => DOCS.filter((d) => d.boat === boat && maySee(p, d)).map((d) => d.title).sort();

/**
 * Everyone has written an activity note on BOTH boats, including boats they are
 * not on. The dashboard shows a person their own notes, and only on boats they
 * own or co-own, because a note could name an agreement. The yacht page shows none.
 */
const ACTIVITY = PEOPLE.flatMap((by) =>
  ([["A", BOAT_A], ["B", BOAT_B]] as const).map(([letter, boat]) => ({ by, boat, note: `Note by ${by} on boat ${letter}` })),
);
const NOTES_SHOWN: Record<Person, string[]> = {
  ownerA: ["Note by ownerA on boat A"],
  coOwnerA: ["Note by coOwnerA on boat A"],
  ownerB: ["Note by ownerB on boat B"],
  captainA: [],
  spouseA: [],
  mixed: ["Note by mixed on boat B"],
  removedA: [],
};
const notesIn = (page: string) => ACTIVITY.map((a) => a.note).filter((note) => page.includes(note));

const envelope = (id: string, over: Partial<PortalEnvelope> = {}): PortalEnvelope => ({
  id, title: `Contract ${id}`, status: "sent", recipientStatus: "invited", certificateAvailable: false,
  documents: [{ id: `file-${id}`, name: `${id}.pdf` }], ...over,
});
/** Everyone has one contract to sign and one completed. */
const openId = (p: Person) => `open-${p}`;
const doneId = (p: Person) => `done-${p}`;
const contractsOf = (p: Person) => [
  envelope(openId(p)),
  envelope(doneId(p), { status: "completed", recipientStatus: "signed", certificateAvailable: true, completedAt: "2026-12-05T20:00:00Z" }),
];

/* ───── The fake outside world ───── */

type AuthUser = { id: string; email?: string; email_confirmed_at?: string | null; [key: string]: unknown };
let users: Record<string, AuthUser>;
let recipients: MockRecipient[];
let db: FakeDb;
/** Requests that carried someone else's identity. Must stay empty. */
let crossed: string[];
let storageReads: string[];
let serviceKeyQueries: number;
let graySignCalls: { caller: string; path: string; id: string | null; bodyOrQueryId: string | null; email: string | null }[];
let gate: { need: number; arrived: number; open: () => void; opened: Promise<void> } | null;
let ticks: number;

/** Uneven waits, the same on every run, so requests overtake each other. */
const jitter = () => new Promise((r) => setTimeout(r, (ticks++ * 7) % 5));

async function query(table: string, url: URL, headers: Headers): Promise<Response> {
  let q = db.from(table).select("*", { count: "exact" });
  for (const [column, condition] of url.searchParams) {
    if (column === "select") continue;
    if (column === "order") {
      const [by, direction] = condition.split(".");
      q = q.order(by, { ascending: direction !== "desc" });
      continue;
    }
    const [, op, value] = /^(\w+)\.(.*)$/.exec(condition) ?? [];
    if (op === "eq") q = q.eq(column, value === "true" ? true : value === "false" ? false : value);
    else if (op === "is" && value === "null") q = q.is(column, null);
    else if (op === "in") q = q.in(column, value.slice(1, -1).split(",").map((v) => v.replace(/^"|"$/g, "")));
    else throw new Error(`The fake database does not know this filter: ${column}=${condition}`);
  }
  const { data, count } = await q;
  const rows = data as object[];
  const range = `${rows.length ? `0-${rows.length - 1}` : "*"}/${count}`;
  return Response.json(rows, { headers: (headers.get("Prefer") ?? "").includes("count=exact") ? { "Content-Range": range } : {} });
}

async function world(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const headers = new Headers(init.headers);
  const caller = request.caller.getStore() ?? "nobody";
  const bearer = headers.get("Authorization")?.replace("Bearer ", "") ?? "";
  const note = (what: string) => void crossed.push(`${caller}: ${what}`);

  if (url.origin === SUPABASE && url.pathname === "/auth/v1/user") {
    if (bearer !== `token-${caller}`) note(`auth with ${bearer}`);
    if (gate && ++gate.arrived === gate.need) gate.open();
    await gate?.opened;
    await jitter();
    const user = users[bearer.replace("token-", "")];
    return user ? Response.json({ aud: "authenticated", app_metadata: {}, user_metadata: {}, ...user }) : Response.json({ message: "bad token" }, { status: 401 });
  }
  if (url.origin === SUPABASE && url.pathname.startsWith("/rest/v1/")) {
    if (bearer === SERVICE_KEY) serviceKeyQueries += 1;
    else if (bearer !== `token-${caller}`) note(`query with ${bearer}`);
    await jitter();
    const answer = await query(url.pathname.slice("/rest/v1/".length), url, headers);
    await jitter();
    return answer;
  }
  if (url.origin === SUPABASE && url.pathname.startsWith("/storage/v1/object/")) {
    const path = url.pathname.split("/").pop()!;
    storageReads.push(`${caller}:${path}`);
    await jitter();
    return new Response(`bytes of ${path}`);
  }
  if (url.origin === GRAYSIGN) {
    const body = init.body ? (JSON.parse(String(init.body)) as { profileId?: string }) : undefined;
    const id = headers.get("X-GraySign-Acting-User-Id");
    const email = headers.get("X-GraySign-Acting-User-Email");
    const bodyOrQueryId = url.searchParams.get("profileId") ?? body?.profileId ?? null;
    graySignCalls.push({ caller, path: url.pathname, id, bodyOrQueryId, email });
    if (id !== users[caller]?.id || bodyOrQueryId !== id || email !== users[caller]?.email) note(`GraySign as ${id} ${email}`);
    await jitter();
    const { api } = createMockGraySign(recipients);
    const client = { id: id ?? "", email: email ?? "" };
    const [, envelopeId, , documentId] = url.pathname.replace("/api/v1/portal/envelopes", "").split("/");
    try {
      if (!envelopeId) return Response.json({ envelopes: await api.listEnvelopes(client) });
      if (url.pathname.endsWith("/signing-link")) return Response.json({ url: await api.createSigningLink(client, envelopeId) });
      const file = url.pathname.endsWith("/certificate")
        ? await api.downloadCertificate(client, envelopeId)
        : await api.downloadSignedPdf(client, envelopeId, documentId);
      return new Response(file.bytes as Uint8Array<ArrayBuffer>);
    } catch {
      return new Response("{}", { status: 404 });
    }
  }
  throw new Error(`Unexpected request to ${url.origin}`);
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  vi.stubEnv("GRAYSIGN_API_URL", GRAYSIGN);
  vi.stubEnv("GRAYSIGN_API_TOKEN", "graysign-token-synthetic");
  vi.stubGlobal("fetch", world);
  crossed = [];
  storageReads = [];
  graySignCalls = [];
  serviceKeyQueries = 0;
  gate = null;
  ticks = 0;
  users = Object.fromEntries(PEOPLE.map((p) => [p, { id: idOf(p), email: emailOf(p), email_confirmed_at: "2026-11-01T00:00:00Z" }]));
  recipients = PEOPLE.map((p) => ({ id: idOf(p), email: emailOf(p), envelopes: contractsOf(p) }));
  const boat = (id: string, owner: Person, name: string) => ({
    id, user_id: idOf(owner), name, builder: "Example", model: "40", year: 2020, length_m: null, type: null, status: null, location: null,
  });
  db = new FakeDb({
    profiles: PEOPLE.map((p) => ({ id: idOf(p), full_name: `${nameOf(p)} Sample` })),
    yachts: [boat(BOAT_A, "ownerA", "Example Alpha"), boat(BOAT_B, "ownerB", "Example Bravo")],
    portal_vessel_members: [
      { yacht_id: BOAT_A, profile_id: idOf("coOwnerA"), role: "co_owner", revoked_at: null },
      { yacht_id: BOAT_A, profile_id: idOf("captainA"), role: "captain", revoked_at: null },
      { yacht_id: BOAT_A, profile_id: idOf("spouseA"), role: "spouse", revoked_at: null },
      { yacht_id: BOAT_A, profile_id: idOf("mixed"), role: "captain", revoked_at: null },
      { yacht_id: BOAT_B, profile_id: idOf("mixed"), role: "co_owner", revoked_at: null },
      { yacht_id: BOAT_A, profile_id: idOf("removedA"), role: "co_owner", revoked_at: "2026-12-01T00:00:00Z" },
    ],
    portal_vessel_documents: DOCS.map((d) => ({
      id: d.id, yacht_id: d.boat, folder: d.folder, client_visible: true, internal_kind: null, status: "active", title: d.title, description: null,
      file_name: `${d.title}.pdf`, file_type: "application/pdf", file_size: 10, storage_bucket: "portal-vessel-documents", storage_path: d.id,
      source: d.source, created_at: "2026-12-10T20:00:00Z",
    })),
    maintenance_records: [],
    // The dashboard lists only the newest five items, so the notes that must stay
    // hidden are the newest: a leaked one cannot go unseen by falling off the list.
    activity_log: ACTIVITY.map((a, n) => ({
      id: uuid(4, n), user_id: idOf(a.by), yacht_id: a.boat, action: a.note,
      created_at: NOTES_SHOWN[a.by].includes(a.note) ? "2026-12-12T20:00:00Z" : "2026-12-14T20:00:00Z",
    })),
    portal_profile_builds: [
      { envelope_id: doneId("ownerA"), yacht_id: BOAT_A },
      { envelope_id: doneId("coOwnerA"), yacht_id: BOAT_A },
      { envelope_id: doneId("ownerB"), yacht_id: BOAT_B },
    ],
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  // In every test: no request ever carried another person's session or identity.
  expect(crossed).toEqual([]);
});

/* ───── What a person can do ───── */

const as = <T>(who: string | null, work: () => Promise<T>): Promise<T> => request.caller.run(who, work);
const req = (query = "", init?: RequestInit) => new Request(`https://portal.example.test/x${query}`, init);
const vessels = () => vesselsRoute();
const documents = (vesselId: string, query = "") => documentsRoute(req(query), { params: Promise.resolve({ vesselId }) });
const download = (documentId: string, query = "") => downloadRoute(req(query), { params: Promise.resolve({ documentId }) });
const members = (vesselId: string) => membersRoute(req(), { params: Promise.resolve({ vesselId }) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const html = async (page: () => Promise<unknown>) => renderToStaticMarkup(createElement("div", null, (await page()) as ReactElement));
const yachtPage = (id: string) => html(() => YachtPage({ params: Promise.resolve({ id }) }));

const GATE_TIMEOUT_MS = 3000;

/**
 * Runs all of these at once. None is answered by Auth until every one has asked.
 *
 * Invariant: the gate opens only after every request has called /auth/v1/user.
 * It counts calls, so each request must be signed in and must wait for its first
 * Auth answer before asking again. A request that never asks (a signed-out
 * visitor, say) would hold up all the others, so that fails after a few seconds.
 */
async function together<T extends readonly (() => Promise<unknown>)[]>(...work: T) {
  let release = () => {};
  const opened = new Promise<void>((r) => (release = r));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    clearTimeout(timer);
    release();
  };
  const current = { need: work.length, arrived: 0, open, opened };
  gate = current;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`together(): only ${current.arrived} of ${current.need} requests called /auth/v1/user within ${GATE_TIMEOUT_MS} ms, so the gate never opened`)),
      GATE_TIMEOUT_MS,
    );
  });
  try {
    const results = await Promise.race([Promise.all(work.map((w) => w())), stalled]);
    expect(current.arrived).toBeGreaterThanOrEqual(work.length);
    return results as { [K in keyof T]: Awaited<ReturnType<T[K]>> };
  } finally {
    clearTimeout(timer);
    gate = null;
  }
}

type VesselsBody = { vessels: { id: string; name: string; role: string }[] };
type DocumentsBody = { folders: { folder: string; documents: { id: string; vesselId: string; title: string }[] }[] };
const bodyOf = async <T>(res: Response) => (await res.json()) as T;
const titlesIn = (body: DocumentsBody) => body.folders.flatMap((f) => f.documents.map((d) => d.title)).sort();

/** Each thing one person does, as separate requests, with what must come back. */
function visit(p: Person): { work: (() => Promise<unknown>)[]; expected: unknown[] } {
  const work: (() => Promise<unknown>)[] = [];
  const expected: unknown[] = [];
  const step = (expectation: unknown, run: () => Promise<unknown>) => {
    work.push(() => as(p, run));
    expected.push(expectation);
  };
  step(
    Object.entries(ROLES[p]).map(([id, role]) => [id, role]).sort(),
    async () => (await bodyOf<VesselsBody>(await vessels())).vessels.map((v) => [v.id, v.role]).sort(),
  );
  for (const boat of [BOAT_A, BOAT_B]) {
    step(ROLES[p][boat] ? visibleTitles(p, boat) : 404, async () => {
      const res = await documents(boat);
      return res.status === 200 ? titlesIn(await bodyOf<DocumentsBody>(res)) : res.status;
    });
  }
  for (const d of DOCS) {
    step(maySee(p, d) ? [200, `bytes of ${d.id}`] : [404, '{"error":"not_found"}'], async () => {
      const res = await download(d.id);
      return [res.status, await res.text()];
    });
  }
  // Contracts: this person's two, and no one else's.
  step([openId(p), doneId(p)].sort(), async () => {
    const page = await html(ContractsPage);
    return PEOPLE.flatMap((q) => [openId(q), doneId(q)]).filter((id) => page.includes(`Contract ${id}<`)).sort();
  });
  for (const q of PEOPLE) {
    step(p === q ? [200, `signed:${doneId(q)}:file-${doneId(q)}`] : [404, "Not found"], async () => {
      const res = await signedPdfRoute(req(), ctx(doneId(q)));
      return [res.status, await res.text()];
    });
  }
  return { work, expected };
}

async function visitTogether(people: Person[]) {
  const visits = people.map(visit);
  // Interleave: first request of each person, then the second of each, and so on.
  const order = visits[0].work.flatMap((_, step) => visits.map((_v, person) => [person, step] as const));
  const results = await together(...order.map(([person, step]) => visits[person].work[step]));
  order.forEach(([person, step], i) => expect([people[person], step, results[i]]).toEqual([people[person], step, visits[person].expected[step]]));
}

/* ───── 1. Concurrency ───── */

describe("at the same time", () => {
  it("(check on this file) a session shared between requests would be noticed", async () => {
    let shared: ReturnType<typeof createClient> | undefined; // The mistake, made on purpose.
    const leaky = async () => (await (await (shared ??= createClient())).auth.getUser()).data.user?.id;
    const [a, b] = await Promise.all([as("ownerA", leaky), as("ownerB", leaky)]);
    expect([a, b]).toEqual([idOf("ownerA"), idOf("ownerA")]);
    expect(crossed).toEqual(["ownerB: auth with token-ownerA"]);
    crossed = [];
  });

  it("(check on this file) a request that never asks Auth fails with a clear error instead of hanging", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const failure = together(() => as("ownerA", vessels), () => as(null, vessels)).catch((e: Error) => e.message);
      await vi.advanceTimersByTimeAsync(GATE_TIMEOUT_MS);
      expect(await failure).toContain("only 1 of 2 requests called /auth/v1/user");
    } finally {
      vi.useRealTimers();
    }
  });

  it("two different clients each get only their own boat, documents, files and contracts", async () => {
    await visitTogether(["ownerA", "ownerB"]);
    // The files read from storage are exactly each owner's own five.
    for (const [p, boat] of [["ownerA", BOAT_A], ["ownerB", BOAT_B]] as const) {
      const read = storageReads.filter((r) => r.startsWith(`${p}:`)).map((r) => r.split(":")[1]);
      expect(read.sort()).toEqual(DOCS.filter((d) => d.boat === boat).map((d) => d.id).sort());
    }
  });

  it("an owner and a co-owner of one boat share its documents but not their contracts", async () => {
    await visitTogether(["ownerA", "coOwnerA"]);
  });

  it("everyone at once, including people with different roles on the same boat", async () => {
    await visitTogether([...PEOPLE]);
  });

  it("the same people again and again, arriving in a different order each time", async () => {
    for (const order of [["ownerA", "ownerB", "coOwnerA"], ["coOwnerA", "ownerA", "ownerB"], ["ownerB", "coOwnerA", "ownerA"]] as Person[][]) {
      await visitTogether(order);
    }
  });

  it("dashboards and yacht pages rendered together show only that person's name, activity and contracts", async () => {
    const three = ["ownerA", "coOwnerA", "ownerB"] as const;
    const pages = await together(
      ...three.map((p) => () => as(p, () => html(DashboardPage))),
      ...three.map((p) => () => as(p, () => yachtPage(Object.keys(ROLES[p])[0]))),
    );
    three.forEach((p, i) => {
      const [dashboard, yacht] = [pages[i], pages[i + three.length]];
      expect(dashboard).toContain(nameOf(p));
      expect(notesIn(dashboard)).toEqual(NOTES_SHOWN[p]);
      expect(notesIn(yacht)).toEqual([]);
      expect(yacht).toContain(`Contract ${doneId(p)}`);
      for (const q of PEOPLE.filter((other) => other !== p)) {
        for (const theirs of [nameOf(q),`Contract ${openId(q)}`, `Contract ${doneId(q)}`]) {
          expect(dashboard).not.toContain(theirs);
          expect(yacht).not.toContain(theirs);
        }
      }
      const [own, other] = p === "ownerB" ? ["Bravo", "Alpha"] : ["Alpha", "Bravo"];
      for (const page of [dashboard, yacht]) {
        expect(page).toContain(`Example ${own}`);
        expect(page).not.toMatch(new RegExp(other, "i"));
      }
    });
  });

  it("everyone's activity: only their own notes, and only on boats they own or co-own", async () => {
    const dashboards = await together(...PEOPLE.map((p) => () => as(p, () => html(DashboardPage))));
    PEOPLE.forEach((p, i) => expect([p, notesIn(dashboards[i])]).toEqual([p, NOTES_SHOWN[p]]));

    const visits = PEOPLE.flatMap((p) => Object.keys(ROLES[p]).map((boat) => [p, boat] as const));
    const yachts = await together(...visits.map(([p, boat]) => () => as(p, () => yachtPage(boat))));
    visits.forEach(([p, boat], i) => expect([p, boat, notesIn(yachts[i])]).toEqual([p, boat, []]));
  });

  it("a visitor who is not signed in gets nothing while an owner is being served", async () => {
    const target = DOCS[0];
    const [mine, list, boats, file, pdf, page] = await Promise.all([
      as("ownerA", () => download(target.id)),
      as(null, () => documents(BOAT_A)),
      as(null, () => vessels()),
      as(null, () => download(target.id)),
      as(null, () => signedPdfRoute(req(), ctx(doneId("ownerA")))),
      as(null, () => html(ContractsPage).catch((e: Error) => e.message)),
    ]);
    expect(mine.status).toBe(200);
    expect([list.status, boats.status, file.status, pdf.status]).toEqual([401, 401, 401, 404]);
    expect(page).toBe("REDIRECT /login");
    expect(storageReads).toEqual([`ownerA:${target.id}`]);
  });

  it("access removed between two rounds is gone in the next, while the owner carries on", async () => {
    const round = () =>
      together(
        () => as("ownerA", () => download(DOCS[0].id)),
        () => as("coOwnerA", () => download(DOCS[0].id)),
        () => as("coOwnerA", () => documents(BOAT_A)),
        () => as("coOwnerA", vessels),
      );
    expect((await round()).map((r) => r.status)).toEqual([200, 200, 200, 200]);
    (db.tables.portal_vessel_members[0] as { revoked_at: string | null }).revoked_at = "2026-12-20T00:00:00Z";
    const after = await round();
    expect(after.map((r) => r.status)).toEqual([200, 404, 404, 200]);
    expect(await bodyOf<VesselsBody>(after[3])).toEqual({ vessels: [] });
  });
});

/* ───── 2. Isolation ───── */

describe("another boat's documents", () => {
  it.each(["ownerA", "coOwnerA", "captainA", "spouseA"] as const)("%s is refused all of boat B, by list and by document id", async (p) => {
    for (const d of DOCS.filter((x) => x.boat === BOAT_B)) {
      // Naming their own boat, or the other owner, in the address changes nothing.
      for (const query of ["", `?vesselId=${BOAT_A}`, `?userId=${idOf("ownerB")}&profileId=${idOf("ownerB")}&email=${emailOf("ownerB")}`]) {
        expect((await as(p, () => download(d.id, query))).status).toBe(404);
      }
    }
    for (const query of ["", "?folder=listing_agreement", "?folder=survey_mechanical", `?userId=${idOf("ownerB")}`]) {
      expect((await as(p, () => documents(BOAT_B, query))).status).toBe(404);
    }
    expect((await as(p, () => members(BOAT_B))).status).toBe(404);
    await expect(as(p, () => yachtPage(BOAT_B))).rejects.toThrow("NOT_FOUND");
    expect(storageReads).toEqual([]);
    expect(serviceKeyQueries).toBe(0);
  });

  it("the refusal is the same as for an id that does not exist", async () => {
    const same = async (work: (id: string) => Promise<Response>, theirs: string) => {
      const [a, b] = [await as("ownerA", () => work(theirs)), await as("ownerA", () => work(NO_SUCH_ID))];
      expect([a.status, await a.text(), [...a.headers]]).toEqual([b.status, await b.text(), [...b.headers]]);
    };
    await same(download, DOCS.find((d) => d.boat === BOAT_B)!.id);
    await same(documents, BOAT_B);
    await same(members, BOAT_B);
  });
});

describe("signed agreements and Offers & Closing", () => {
  const OWNERS_ONLY_A = DOCS.filter((d) => d.boat === BOAT_A && d.ownersOnly);

  it.each(["captainA", "spouseA", "mixed"] as const)("%s, who does not own boat A, finds no trace and cannot open one", async (p) => {
    const list = await as(p, () => documents(BOAT_A));
    const text = await list.text();
    expect(titlesIn(JSON.parse(text) as DocumentsBody)).toEqual(["alpha-brochure", "alpha-survey"]);
    expect(text).not.toMatch(/signed|offer|closing|listing_agreement/i);
    for (const folder of ["listing_agreement", "offers_closing"]) {
      expect(await bodyOf(await as(p, () => documents(BOAT_A, `?folder=${folder}`)))).toMatchObject({ folders: [] });
    }
    for (const d of OWNERS_ONLY_A) expect((await as(p, () => download(d.id))).status).toBe(404);
    expect(storageReads).toEqual([]);
    expect(await as(p, () => yachtPage(BOAT_A))).not.toMatch(/alpha-signed|alpha-offer|Contract |offers &amp; closing/i);
  });

  it.each(["ownerA", "coOwnerA"] as const)("%s sees and opens every one", async (p) => {
    const body = await bodyOf<DocumentsBody>(await as(p, () => documents(BOAT_A)));
    expect(body.folders.map((f) => f.folder)).toEqual(expect.arrayContaining(["listing_agreement", "offers_closing"]));
    expect(titlesIn(body)).toEqual(expect.arrayContaining(OWNERS_ONLY_A.map((d) => d.title)));
    for (const d of OWNERS_ONLY_A) expect(await (await as(p, () => download(d.id))).text()).toBe(`bytes of ${d.id}`);
  });

  it("a captain of one boat who co-owns another sees agreements only on the boat they co-own", async () => {
    const [a, b] = await together(
      () => as("mixed", () => documents(BOAT_A)),
      () => as("mixed", () => documents(BOAT_B)),
    );
    expect(titlesIn(await bodyOf<DocumentsBody>(a))).toEqual(visibleTitles("mixed", BOAT_A));
    expect(titlesIn(await bodyOf<DocumentsBody>(b))).toEqual(DOCS.filter((d) => d.boat === BOAT_B).map((d) => d.title).sort());
    const dashboard = await as("mixed", () => html(DashboardPage));
    expect(dashboard).toContain("bravo-signed-listing");
    expect(dashboard).not.toMatch(/alpha-(signed|offer)/);
  });
});

describe("a removed member", () => {
  it.each(["owner", "co_owner", "spouse", "captain"])("who was %s sees no boat, document, person or activity", async (role) => {
    (db.tables.portal_vessel_members.find((m) => (m as { profile_id: string }).profile_id === idOf("removedA")) as { role: string }).role = role;
    expect(await bodyOf(await as("removedA", vessels))).toEqual({ vessels: [] });
    for (const boat of [BOAT_A, BOAT_B]) {
      expect((await as("removedA", () => documents(boat))).status).toBe(404);
      expect((await as("removedA", () => members(boat))).status).toBe(404);
      await expect(as("removedA", () => yachtPage(boat))).rejects.toThrow("NOT_FOUND");
    }
    for (const d of DOCS) expect((await as("removedA", () => download(d.id))).status).toBe(404);
    expect(await as("removedA", () => html(DashboardPage))).not.toMatch(/Example Alpha|Example Bravo|alpha-|bravo-|Note by/);
    expect(storageReads).toEqual([]);
    expect(serviceKeyQueries).toBe(0);
  });
});

/* ───── 3. The verified email rule ───── */

describe("a contract is shown only to the verified email it was signed with", () => {
  /** Every way to reach a person's contracts. */
  const reach = async (who: string, target: Person) => {
    const [page, pdf, certificate, sign] = await Promise.all([
      as(who, () => html(ContractsPage)).catch((e: Error) => e.message),
      as(who, () => signedPdfRoute(req(`?doc=file-${doneId(target)}`), ctx(doneId(target)))),
      as(who, () => certificateRoute(req(), ctx(doneId(target)))),
      as(who, () => signRoute(req("", { method: "POST" }), ctx(openId(target)))),
    ]);
    return { page, statuses: [pdf.status, certificate.status, sign.status] };
  };

  it("the matching verified email reaches them", async () => {
    const { page, statuses } = await reach("ownerA", "ownerA");
    expect(statuses).toEqual([200, 200, 303]);
    expect(page).toContain(`Contract ${doneId("ownerA")}`);
  });

  it.each([
    ["an email that was never confirmed", { email_confirmed_at: undefined }],
    ["a null confirmation date", { email_confirmed_at: null }],
    ["a confirmed phone but no confirmed email", { email_confirmed_at: null, phone_confirmed_at: "2026-11-01T00:00:00Z", confirmed_at: "2026-11-01T00:00:00Z" }],
    ["no email", { email: undefined }],
    ["an empty email", { email: "" }],
  ])("an account with %s gets nothing, and GraySign is never asked", async (_name, change) => {
    users.ownerA = { ...users.ownerA, ...change };
    const { page, statuses } = await reach("ownerA", "ownerA");
    expect(statuses).toEqual([404, 404, 404]);
    expect(page).toBe("REDIRECT /login");
    expect(await as("ownerA", () => html(DashboardPage))).not.toContain("Contract ");
    expect(await as("ownerA", () => yachtPage(BOAT_A))).not.toContain("Contract ");
    expect(graySignCalls).toEqual([]);
  });

  it("the right profile id with a different email gets nothing", async () => {
    users.ownerA.email = "someone.else@example.test";
    const { page, statuses } = await reach("ownerA", "ownerA");
    expect(statuses).toEqual([404, 404, 404]);
    expect(page).toContain("You have nothing to sign");
    expect(graySignCalls.length).toBeGreaterThan(0);
    expect(graySignCalls.every((c) => c.id === idOf("ownerA") && c.email === "someone.else@example.test")).toBe(true);
  });

  it("the right email on an account the contract is not linked to gets nothing", async () => {
    users.ownerA.id = uuid(3, 99);
    expect((await reach("ownerA", "ownerA")).statuses).toEqual([404, 404, 404]);
  });

  it("a contract sent before the client had an account goes to its email only", async () => {
    recipients = [{ id: null, email: emailOf("ownerA"), envelopes: contractsOf("ownerA") }];
    const [mine, theirs] = await Promise.all([reach("ownerA", "ownerA"), reach("ownerB", "ownerA")]);
    expect(mine.statuses).toEqual([200, 200, 303]);
    expect(theirs.statuses).toEqual([404, 404, 404]);
    expect(theirs.page).not.toContain("Contract ");
  });

  it("emails a person can type themselves are not used: profile, metadata, or a change not yet confirmed", async () => {
    const victim = emailOf("ownerB");
    users.ownerA = { ...users.ownerA, new_email: victim, user_metadata: { email: victim, email_verified: true, sub: idOf("ownerB") } };
    Object.assign(db.tables.profiles[0], { email: victim });
    const { page, statuses } = await reach("ownerA", "ownerB");
    expect(statuses).toEqual([404, 404, 404]);
    expect(page).toContain(`Contract ${doneId("ownerA")}`);
    expect(page).not.toContain(`Contract ${doneId("ownerB")}`);
    expect(graySignCalls.every((c) => c.email === emailOf("ownerA"))).toBe(true);
  });

  it("ids and emails in the address, headers or body are ignored", async () => {
    const victim = { profileId: idOf("ownerB"), userId: idOf("ownerB"), email: emailOf("ownerB") };
    const query = `?${new URLSearchParams(victim)}`;
    const headers = { "X-GraySign-Acting-User-Id": victim.userId, "X-GraySign-Acting-User-Email": victim.email, "Content-Type": "application/json" };
    const post = { method: "POST", headers, body: JSON.stringify(victim) };
    const spoof = (target: Person) =>
      Promise.all([
        as("ownerA", () => signedPdfRoute(req(query, { headers }), ctx(doneId(target)))),
        as("ownerA", () => certificateRoute(req(query, { headers }), ctx(doneId(target)))),
        as("ownerA", () => signRoute(req(query, post), ctx(openId(target)))),
      ]);
    expect((await spoof("ownerB")).map((r) => r.status)).toEqual([404, 404, 404]);
    // The same extras do not get in the way of their own.
    const own = await spoof("ownerA");
    expect(own.map((r) => r.status)).toEqual([200, 200, 303]);
    expect(await own[0].text()).toBe(`signed:${doneId("ownerA")}:file-${doneId("ownerA")}`);
    // Another contract's file id under their own contract is not found either.
    expect((await as("ownerA", () => signedPdfRoute(req(`?doc=file-${doneId("ownerB")}`), ctx(doneId("ownerA"))))).status).toBe(404);
    expect(graySignCalls.length).toBeGreaterThan(0);
    expect(graySignCalls.every((c) => c.id === idOf("ownerA") && c.bodyOrQueryId === idOf("ownerA") && c.email === emailOf("ownerA"))).toBe(true);
  });

  it("holds while the rightful client is being served at the same moment", async () => {
    // Same profile id as ownerA, one with another email and one unconfirmed.
    users.wrongEmail = { ...users.ownerA, email: "someone.else@example.test" };
    users.unconfirmed = { ...users.ownerA, email_confirmed_at: null };
    const ask = (who: string) => () => as(who, () => signedPdfRoute(req(), ctx(doneId("ownerA"))));
    const order = ["wrongEmail", "ownerA", "unconfirmed", "ownerA", "wrongEmail", "unconfirmed", "ownerA"];
    const answers = await together(...order.map(ask));
    expect(answers.map((r) => r.status)).toEqual(order.map((who) => (who === "ownerA" ? 200 : 404)));
    expect(graySignCalls.some((c) => c.caller === "unconfirmed")).toBe(false);
  });
});
