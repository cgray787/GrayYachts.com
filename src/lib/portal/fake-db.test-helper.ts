// In-memory stand-in for the Supabase query builder used by the portal data
// layer. It deliberately does NOT enforce RLS, so these tests prove the
// application-layer checks hold even if a database policy were missing.
type Row = object;

export class FakeDb {
  /** Rows the server returns at most for a list, as Supabase does. The count still says how many there are. */
  maxRows = 1000;
  constructor(public tables: Record<string, Row[]>) {}
  from(table: string) {
    return new FakeQuery(this.tables[table] ?? [], this.maxRows);
  }
}

class FakeQuery {
  private filters: ((r: Row) => boolean)[] = [];
  private orderBy: { col: string; asc: boolean } | null = null;
  private mode: "many" | "single" = "many";
  private counted = false;
  constructor(private rows: Row[], private maxRows: number) {}
  select(_columns?: string, opts?: { count?: string }) { this.counted = opts?.count === "exact"; return this; }
  eq(col: string, val: unknown) { this.filters.push((r) => ((r as Record<string, unknown>)[col]) === val); return this; }
  is(col: string, val: unknown) { this.filters.push((r) => (val === null ? ((r as Record<string, unknown>)[col]) === null || ((r as Record<string, unknown>)[col]) === undefined : ((r as Record<string, unknown>)[col]) === val)); return this; }
  in(col: string, vals: unknown[]) { this.filters.push((r) => vals.includes(((r as Record<string, unknown>)[col]))); return this; }
  order(col: string, opts?: { ascending?: boolean }) { this.orderBy = { col, asc: opts?.ascending !== false }; return this; }
  maybeSingle() { this.mode = "single"; return this; }
  private run() {
    let out = this.rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.orderBy) {
      const { col, asc } = this.orderBy;
      out = [...out].sort((a, b) => String((a as Record<string, unknown>)[col] ?? "").localeCompare(String((b as Record<string, unknown>)[col] ?? "")) * (asc ? 1 : -1));
    }
    return out;
  }
  then(resolve: (v: { data: unknown; error: null; count: number | null }) => unknown, reject?: (e: unknown) => unknown) {
    const out = this.run();
    const data = this.mode === "single" ? (out[0] ?? null) : out.slice(0, this.maxRows);
    return Promise.resolve({ data, error: null, count: this.counted ? out.length : null }).then(resolve, reject);
  }
}
