-- Run this in Supabase Dashboard > SQL Editor

-- The last refresh of official data (incidents, source health, PHIVOLCS
-- tsunami information), saved by the server so a cold serverless instance
-- answers at once instead of scraping every agency site first. One row.
-- Public data only, no personal data. Server-side only
-- (SUPABASE_SERVICE_ROLE_KEY), like push_sent.
create table if not exists incidents_snapshot (
  id smallint primary key default 1 check (id = 1),
  generated_at timestamptz not null,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

alter table incidents_snapshot enable row level security;

-- No public RLS policies are defined intentionally. Do not expose this table
-- to browser clients.
revoke all on table incidents_snapshot from anon, authenticated;

-- Save a snapshot only if it is newer than the saved one, so two overlapping
-- refreshes can never roll the row back. Returns true if it was written.
create or replace function public.save_incidents_snapshot(p_generated_at timestamptz, p_payload jsonb)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with saved as (
    insert into public.incidents_snapshot as s (id, generated_at, payload, updated_at)
    values (1, p_generated_at, p_payload, now())
    on conflict (id) do update
      set generated_at = excluded.generated_at,
          payload = excluded.payload,
          updated_at = now()
      where s.generated_at < excluded.generated_at
    returning 1
  )
  select exists (select 1 from saved);
$$;

revoke all on function public.save_incidents_snapshot(timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.save_incidents_snapshot(timestamptz, jsonb) to service_role;
