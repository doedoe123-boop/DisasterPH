// Minimal supabase-js query-builder stand-in that executes real SQL on PGlite
// as service_role (what SUPABASE_SERVICE_ROLE_KEY maps to in Supabase).
const IDENT = /^[a-z_]+(->[a-z_]+)*(->>[a-z_]+)?$/;
const col = (c) => c.replace(/->>([a-z_]+)/g, "->>'$1'").replace(/->([a-z_]+)/g, "->'$1'");
const val = (v) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v);
const COLS = /^[a-z_*, ]+$/;
class Query {
  constructor(table) { this.table = table; this.op = "select"; this.cols = "*"; this.filters = []; this.mode = "many"; this.returning = null; }
  select(cols = "*") { if (!COLS.test(cols)) throw new Error("bad cols"); if (this.op === "select") this.cols = cols; else this.returning = cols; return this; }
  insert(v) { this.op = "insert"; this.values = v; return this; }
  update(v) { this.op = "update"; this.values = v; return this; }
  delete() { this.op = "delete"; return this; }
  eq(c, v) { if (!IDENT.test(c)) throw new Error("bad col"); this.filters.push([c, v]); return this; }
  order(c, { ascending = true } = {}) { this.orderBy = `${c} ${ascending ? "asc" : "desc"}`; return this; }
  limit(n) { this.lim = Number(n); return this; }
  single() { this.mode = "single"; return this; }
  maybeSingle() { this.mode = "maybe"; return this; }
  then(res, rej) { return this.run().then(res, rej); }
  async run() {
    const p = []; const ph = (v) => (p.push(v), `$${p.length}`);
    const where = this.filters.length ? " where " + this.filters.map(([c, v]) => `${col(c)} = ${ph(v)}`).join(" and ") : "";
    let q;
    if (this.op === "select") q = `select ${this.cols} from ${this.table}${where}${this.orderBy ? " order by " + this.orderBy : ""}${this.lim ? " limit " + this.lim : ""}`;
    else if (this.op === "insert") { const k = Object.keys(this.values); q = `insert into ${this.table} (${k.join(",")}) values (${k.map((x) => ph(val(this.values[x]))).join(",")})`; }
    else if (this.op === "update") q = `update ${this.table} set ${Object.keys(this.values).map((k) => `${k} = ${ph(val(this.values[k]))}`).join(", ")}${where}`;
    else q = `delete from ${this.table}${where}`;
    if (this.op !== "select" && this.returning) q += ` returning ${this.returning}`;
    globalThis.__queries.push(q);
    if (globalThis.__beforeQuery) await globalThis.__beforeQuery(q);
    try {
      const rows = await globalThis.__db.transaction(async (tx) => { await tx.query("set local role service_role"); return (await tx.query(q, p)).rows; });
      if (this.mode === "single") return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: "expected one row" } };
      if (this.mode === "maybe") return { data: rows[0] ?? null, error: null };
      return { data: rows, error: null };
    } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
  }
}
globalThis.__queries = [];
// supabase-js rpc(): call a SQL function with named arguments, as service_role.
// Returns a thenable with .abortSignal() like the real builder.
function rpc(fn, args = {}) {
  const run = () => runRpc(fn, args);
  return { abortSignal: () => ({ then: (res, rej) => run().then(res, rej) }), then: (res, rej) => run().then(res, rej) };
}
async function runRpc(fn, args) {
  if (!/^[a-z_]+$/.test(fn) || !Object.keys(args).every((k) => /^[a-z_]+$/.test(k))) throw new Error("bad rpc name");
  const keys = Object.keys(args);
  const q = `select * from public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`;
  globalThis.__queries.push(q);
  try {
    const rows = await globalThis.__db.transaction(async (tx) => { await tx.query("set local role service_role"); return (await tx.query(q, keys.map((k) => val(args[k])))).rows; });
    // Like supabase-js: a function returning one scalar gives that value, a table function gives rows.
    const only = rows.length === 1 ? Object.keys(rows[0]) : [];
    if (only.length === 1 && only[0] === fn) return { data: rows[0][fn], error: null };
    return { data: rows, error: null };
  } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
}
// supabase-js auth.getClaims(jwt): claims the test registered for a token, else an error.
globalThis.__claims ??= {};
// supabase-js auth: getClaims(jwt) gives the claims a test registered for a token
// (a value of "throw" makes it throw, as auth-js does for some bad tokens);
// getUser(jwt) fails once the token is in __revoked (Supabase session ended);
// admin.mfa.listFactors({ userId }) gives __factors[userId].
globalThis.__revoked ??= new Set();
globalThis.__factors ??= {};
const auth = {
  async getClaims(jwt) {
    const claims = globalThis.__claims[jwt];
    if (claims === "throw") throw new Error("jwt expired");
    return claims ? { data: { claims }, error: null } : { data: null, error: { message: "invalid JWT" } };
  },
  async getUser(jwt) {
    const claims = globalThis.__claims[jwt];
    if (!claims || claims === "throw" || globalThis.__revoked.has(jwt)) return { data: { user: null }, error: { message: "session not found" } };
    return { data: { user: { id: claims.sub } }, error: null };
  },
  admin: { mfa: { async listFactors({ userId }) { return { data: { factors: globalThis.__factors[userId] ?? [] }, error: null }; } } },
};
export function getSupabaseAdmin() { return { from: (t) => new Query(t), rpc, auth }; }
export function getSupabase() { throw new Error("anon Supabase client must not be used by report routes"); }
