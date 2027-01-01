// Client portal schema contract test.
//
// Checks every table and column the /portal pages, portal API routes and the
// portal data layer read or write against the columns of the LIVE database
// (./schema/live-public-schema.json, a read-only snapshot of information_schema
// taken 2026-12-23). The repo migrations are not a safe reference here: 001
// defines yachts.manufacturer and yachts.image_url, but the live table has
// builder and no image_url, which is how the Documents page broke unnoticed.
//
// Admin-only pages whose tables are not in the live database at all (marine
// tech) are listed in KNOWN_MISSING_TABLES so they stay visible without
// hiding a new mismatch.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import liveSchema from "./schema/live-public-schema.json";
import { DOCUMENT_COLUMNS, VESSEL_COLUMNS } from "./server";
import { LISTING_STATS_COLUMNS, LISTING_STATUS_COLUMNS } from "./listing";
import { MARKETING_METRICS_COLUMNS, MARKETING_NOTES_COLUMNS, MARKETING_SHOWING_COUNTS_COLUMNS, MARKETING_SHOWINGS_COLUMNS } from "./marketing";

const SRC = path.resolve(__dirname, "../..");
const ROOTS = ["app/(portal)", "app/api/portal", "lib/portal", "components/portal", "lib/graysign"];
const EXTRA_FILES = ["middleware.ts"];

/** Tables queried by admin-only portal pages that do not exist in the live database (found 2026-12-23). */
const KNOWN_MISSING_TABLES = new Set([
  "jobs",
  "service_reports",
  "pdi_reports",
  "checklist_items",
  "report_photos",
  "service_campaigns",
  "campaign_log",
  "boats",
  "customers",
  "marinas",
  // Created by claude-os 2026-12-29_portal_profile_builds.sql. Until it is applied
  // the read fails and agreements simply show no boat link.
  "portal_profile_builds",
  // Migration 017, not applied yet. Without them there is no listing photo or listed price.
  "portal_listing_status",
  "portal_listing_stats",
  // Migration 018, not applied yet. Without them the Marketing tab falls back to 017, or stays hidden.
  // Their columns are checked against the migration itself below.
  "portal_marketing_monthly_metrics",
  "portal_marketing_monthly_showings",
  "portal_marketing_monthly_showing_counts",
  "portal_marketing_monthly_notes",
]);

const tables: Record<string, string[]> = liveSchema.tables;

interface Ref {
  file: string;
  table: string;
  columns: string[];
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".test-helper.ts")) out.push(p);
  }
  return out;
}

function portalFiles(): string[] {
  const files = ROOTS.flatMap((r) => walk(path.join(SRC, r)));
  for (const f of EXTRA_FILES) files.push(path.join(SRC, f));
  return files;
}

/** Index of the bracket/paren/brace that closes the one at open, skipping strings. */
function matching(src: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "\u0060") {
      const q = c;
      i++;
      while (i < src.length && src[i] !== q) i += src[i] === "\\" ? 2 : 1;
      continue;
    }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === ")" || c === "]" || c === "}") {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/** Split a select list on top-level commas. */
function splitTop(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of list) {
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Resolve a select argument: a string literal, or a same-file string constant. */
function selectText(arg: string, src: string): string | null {
  const lit = arg.trim().match(/^"([^"]*)"$|^\u0060([^\u0060]*)\u0060$/);
  if (lit) return (lit[1] ?? lit[2]).replace(/\s+/g, " ");
  const ident = arg.trim().match(/^([A-Z_][A-Z0-9_]*)$/);
  if (ident) {
    const m = src.match(new RegExp("const " + ident[1] + " =\\s*\"([^\"]*)\""));
    if (m) return m[1];
    const exported = src.match(new RegExp("export const " + ident[1] + " =\\s*\"([^\"]*)\""));
    if (exported) return exported[1];
    // Constant imported from the portal data layer.
    if (ident[1] === "VESSEL_COLUMNS") return VESSEL_COLUMNS;
    if (ident[1] === "DOCUMENT_COLUMNS") return DOCUMENT_COLUMNS;
    if (ident[1] === "LISTING_STATUS_COLUMNS") return LISTING_STATUS_COLUMNS;
    if (ident[1] === "LISTING_STATS_COLUMNS") return LISTING_STATS_COLUMNS;
    if (ident[1] === "MARKETING_METRICS_COLUMNS") return MARKETING_METRICS_COLUMNS;
    if (ident[1] === "MARKETING_SHOWINGS_COLUMNS") return MARKETING_SHOWINGS_COLUMNS;
    if (ident[1] === "MARKETING_SHOWING_COUNTS_COLUMNS") return MARKETING_SHOWING_COUNTS_COLUMNS;
    if (ident[1] === "MARKETING_NOTES_COLUMNS") return MARKETING_NOTES_COLUMNS;
  }
  return null;
}

function addSelect(refs: Ref[], file: string, table: string, list: string) {
  for (const raw of splitTop(list)) {
    if (raw === "*") continue;
    const embed = raw.match(/^(?:[a-z_]+:)?([a-z_]+)(?:![a-z_]+)?\s*\((.*)\)$/);
    if (embed) {
      addSelect(refs, file, embed[1], embed[2]);
      continue;
    }
    const col = raw.replace(/::.*$/, "").replace(/^[a-z_]+:/, "").split(/[.\s]/)[0];
    if (col) refs.push({ file, table, columns: [col] });
  }
}

const FILTERS = /\.(eq|neq|gt|gte|lt|lte|like|ilike|is|in|contains|order|not)\(\s*"([a-z_]+)"/g;
const WRITES = /\.(update|insert|upsert)\(\s*\{/g;
const WRITE_CONST = /\.(update|insert|upsert)\(\s*([a-zA-Z_][\w]*)\s*[,)]/g;

function objectKeys(src: string, brace: number): string[] {
  const end = matching(src, brace);
  if (end < 0) return [];
  const body = src.slice(brace + 1, end);
  const keys: string[] = [];
  let depth = 0;
  let atKey = true;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"' || c === "'" || c === "\u0060") {
      const q = c;
      const start = ++i;
      while (i < body.length && body[i] !== q) i += body[i] === "\\" ? 2 : 1;
      if (depth === 0 && atKey) keys.push(body.slice(start, i));
      atKey = false;
      continue;
    }
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (depth === 0 && c === ",") atKey = true;
    else if (depth === 0 && c === ":" && atKey) atKey = false;
    else if (depth === 0 && atKey && /[a-z_]/.test(c)) {
      const m = body.slice(i).match(/^[a-z_][\w]*/)!;
      const rest = body.slice(i + m[0].length).match(/^\s*(.)/);
      if (rest && (rest[1] === ":" || rest[1] === "," || rest[1] === undefined)) keys.push(m[0]);
      i += m[0].length - 1;
      atKey = false;
    } else if (depth === 0 && atKey && /\S/.test(c)) {
      // spread or computed key: skip to next comma
      atKey = false;
    }
  }
  return keys.filter((k) => /^[a-z_][\w]*$/.test(k));
}


/** A query chain ends at the next .from( call, so filters on a later query are not attributed to this table. */
function nextFrom(src: string, from: number, limit: number): number {
  const n = src.indexOf('.from(', from);
  return n >= 0 && n < limit ? n : limit;
}
export function collectRefs(): { refs: Ref[]; unresolved: string[] } {
  const refs: Ref[] = [];
  const unresolved: string[] = [];
  for (const file of portalFiles()) {
    const src = readFileSync(file, "utf8");
    const rel = path.relative(SRC, file);
    const fromRe = /\.from\(\s*"([a-z_]+)"\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = fromRe.exec(src))) {
      const table = m[1];
      // Storage buckets use .storage.from(...) and are not tables.
      if (/storage\s*$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
      const chainEnd = nextFrom(src, m.index + m[0].length, (() => {
        // The chain ends at the next ";" at depth 0.
        let depth = 0;
        for (let i = m!.index; i < src.length; i++) {
          const c = src[i];
          if ("([{".includes(c)) depth++;
          else if (")]}".includes(c)) depth--;
          else if (c === ";" && depth <= 0) return i;
        }
        return src.length;
      })());
      const chain = src.slice(m.index, chainEnd);
      const sel = chain.match(/\.select\(\s*([^,)]*(?:\([^)]*\))?[^,)]*)/);
      if (sel) {
        // Re-read the full argument, which may span lines and contain commas inside quotes.
        const open = m.index + chain.indexOf(".select(") + ".select".length;
        const close = matching(src, open);
        const args = src.slice(open + 1, close);
        // First argument only (drop an options object), respecting quoted strings.
        let first = args;
        let quote: string | null = null;
        let depth = 0;
        for (let i = 0; i < args.length; i++) {
          const c = args[i];
          if (quote) {
            if (c === quote) quote = null;
            continue;
          }
          if (c === String.fromCharCode(34) || c === String.fromCharCode(39) || c === String.fromCharCode(96)) quote = c;
          else if (c === '(' || c === '[' || c === '{') depth++;
          else if (c === ')' || c === ']' || c === '}') depth--;
          else if (c === ',' && depth === 0) {
            first = args.slice(0, i);
            break;
          }
        }
        const text = selectText(first, src);
        if (text === null) unresolved.push(rel + ": select " + first.trim() + " on " + table);
        else addSelect(refs, rel, table, text);
      }
      for (const f of chain.matchAll(FILTERS)) refs.push({ file: rel, table, columns: [f[2]] });
      for (const or of chain.matchAll(/\.or\(\s*"([^"]*)"/g)) {
        for (const clause of or[1].split(",")) {
          const col = clause.trim().split(".")[0];
          if (/^[a-z_]+$/.test(col)) refs.push({ file: rel, table, columns: [col] });
        }
      }
      for (const w of chain.matchAll(WRITES)) {
        const brace = m.index + w.index + w[0].length - 1;
        for (const k of objectKeys(src, brace)) refs.push({ file: rel, table, columns: [k] });
      }
      for (const w of chain.matchAll(WRITE_CONST)) {
        const name = w[2];
        const decl = src.match(new RegExp("(?:const|let) " + name + "(?::[^=]+)? =\\s*\\{"));
        if (decl) {
          for (const k of objectKeys(src, decl.index! + decl[0].length - 1)) refs.push({ file: rel, table, columns: [k] });
        } else {
          // Typed arrays such as `const rows: { a: string; b: number }[] = []`.
          const typed = src.match(new RegExp("(?:const|let) " + name + "\\s*:\\s*\\{([^}]*)\\}"));
          if (typed) {
            for (const k of typed[1].split(";")) {
              const col = k.trim().split("?")[0].split(":")[0].trim();
              if (/^[a-z_]+$/.test(col)) refs.push({ file: rel, table, columns: [col] });
            }
          } else if (!(name === "patch" && /patch\[col\]/.test(chain))) {
            unresolved.push(rel + ": " + w[1] + "(" + name + ") on " + table);
          }
        }
      }
      // Dynamic patch objects: { stage } built as Record<string, unknown>.
      if (/patch\[col\]/.test(chain)) {
        const map = src.match(/STAGE_TIMESTAMP[^=]*=\s*\{([\s\S]*?)\}/);
        if (map) for (const k of map[1].matchAll(/"([a-z_]+)"/g)) refs.push({ file: rel, table, columns: [k[1]] });
        refs.push({ file: rel, table, columns: ["stage"] });
      }
    }
  }
  return { refs, unresolved };
}

function problems(refs: Ref[]): string[] {
  const out = new Set<string>();
  for (const r of refs) {
    const cols = tables[r.table];
    if (!cols) {
      if (!KNOWN_MISSING_TABLES.has(r.table)) out.add(r.file + ": table " + r.table + " is not in the live database");
      continue;
    }
    for (const c of r.columns) {
      if (!cols.includes(c)) out.add(r.file + ": " + r.table + "." + c + " is not a live column");
    }
  }
  return [...out].sort();
}

describe("client portal queries match the live database schema", () => {
  const { refs, unresolved } = collectRefs();

  it("finds the portal queries", () => {
    const seen = new Set(refs.map((r) => r.table));
    for (const t of ["yachts", "portal_vessel_members", "portal_vessel_documents", "profiles"]) expect(seen.has(t)).toBe(true);
    expect(refs.length).toBeGreaterThan(40);
  });

  it("understands every select and write it finds", () => {
    expect(unresolved).toEqual([]);
  });

  it("selects, filters and writes only tables and columns that exist live", () => {
    expect(problems(refs)).toEqual([]);
  });

  it("reads only columns migration 018 creates on the monthly marketing tables", () => {
    const ddl = readFileSync(path.join(SRC, "..", "supabase/migrations/018_portal_monthly_marketing.sql"), "utf8");
    for (const table of ["portal_marketing_monthly_metrics", "portal_marketing_monthly_showings", "portal_marketing_monthly_notes"]) {
      const body = ddl.split(`create table if not exists public.${table} (`)[1].split("\n);")[0];
      const created = [...body.matchAll(/^ {2}([a-z_]+) (?:uuid|date|text|integer|boolean|timestamptz)\b/gm)].map((m) => m[1]);
      const read = refs.filter((r) => r.table === table).flatMap((r) => r.columns);
      expect(read).toContain("yacht_id");
      expect(read.filter((c) => !created.includes(c))).toEqual([]);
    }
  });

  it("reads showings through the monthly count, never the staff log", () => {
    const counts = refs.filter((r) => r.table === "portal_marketing_monthly_showing_counts").flatMap((r) => r.columns);
    expect([...new Set(counts)].sort()).toEqual(["month", "showings", "yacht_id"]);
    expect(refs.filter((r) => r.table === "portal_marketing_showings_log")).toEqual([]);
  });

  it("uses the live yachts columns for vessels", () => {
    const cols = VESSEL_COLUMNS.split(",").map((c) => c.trim());
    expect(cols).toContain("builder");
    expect(cols).not.toContain("manufacturer");
    expect(cols).not.toContain("image_url");
    for (const c of cols) expect(tables.yachts).toContain(c);
    for (const c of DOCUMENT_COLUMNS.split(",").map((c) => c.trim())) expect(tables.portal_vessel_documents).toContain(c);
  });

  it("flags the old vessel columns (the bug this test guards against)", () => {
    const old: Ref[] = [
      { file: "old", table: "yachts", columns: ["manufacturer"] },
      { file: "old", table: "yachts", columns: ["image_url"] },
    ];
    expect(problems(old)).toEqual([
      "old: yachts.image_url is not a live column",
      "old: yachts.manufacturer is not a live column",
    ]);
  });

  it("records that the repo migrations disagree with the live yachts table", () => {
    const ddl = readFileSync(path.join(SRC, "..", "supabase/migrations/001_initial_schema.sql"), "utf8");
    const yachts = ddl.slice(ddl.indexOf("create table public.yachts ("));
    const body = yachts.slice(0, yachts.indexOf(");"));
    // Documents the drift: migrations describe manufacturer/image_url, live has builder and no photo column.
    expect(body).toMatch(/\bmanufacturer text/);
    expect(body).toMatch(/\bimage_url text/);
    expect(tables.yachts).toContain("builder");
    expect(tables.yachts).not.toContain("manufacturer");
    expect(tables.yachts).not.toContain("image_url");
  });
});
