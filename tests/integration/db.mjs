import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
const ROOT = process.env.APP_ROOT;
export const sql = (name) => readFileSync(`${ROOT}/supabase/${name}`, "utf8");

/** Fresh in-memory Postgres emulating Supabase's API roles and default grants. */
export async function freshDb({ migrations }) {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    -- Supabase Auth's users table (only what migrations reference).
    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key, email text);
    grant usage on schema auth to service_role;
    grant select on auth.users to service_role;
  `);
  for (const m of migrations) await db.exec(sql(m));
  return db;
}

/** Run a statement as a given API role, returning {rows} or {error}. */
export async function asRole(db, role, query, params = []) {
  try {
    return await db.transaction(async (tx) => {
      await tx.query(`set local role ${role}`);
      const r = await tx.query(query, params);
      return { rows: r.rows, affected: r.affectedRows };
    });
  } catch (e) {
    return { error: e.message };
  }
}
