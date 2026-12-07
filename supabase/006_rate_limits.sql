-- 006: Rate limits shared by every server instance
-- Run after 005 (Supabase Dashboard > SQL Editor, or psql). Safe to re-run.
--
-- The in-memory limiter in src/lib/rate-limit.ts only counts requests that
-- reach the same serverless instance, so on Vercel a client could get
-- around it by landing on different instances. This counts hits in Postgres
-- instead, for the public write routes (community reports, moderator
-- sign-in, push subscriptions).
--
-- * Clients are stored only as an HMAC of route bucket + IP (IPv6: its /64),
--   computed on the server with a server-only key: no IP addresses in the database.
-- * Fixed windows: at most p_max hits per window. A client can reach up to
--   twice p_max across the end of one window and the start of the next.
-- * Server-only, like the other tables: RLS on, no privileges for anon or
--   authenticated, the function executable by service_role only.
-- * Rows older than a day are deleted now and then by the function itself
--   (no cron job needed).

begin;

create table if not exists public.rate_limit_hits (
  bucket text not null check (char_length(bucket) between 1 and 64),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  window_start timestamptz not null,
  hits integer not null default 0 check (hits >= 0),
  primary key (bucket, key_hash, window_start)
);

create index if not exists rate_limit_hits_window_idx on public.rate_limit_hits (window_start);

alter table public.rate_limit_hits enable row level security;
revoke all on table public.rate_limit_hits from public, anon, authenticated;
grant select, insert, update, delete on table public.rate_limit_hits to service_role;

-- Count one hit for (bucket, key_hash) in the current window and say whether
-- it is allowed. Atomic: concurrent calls each get their own count.
create or replace function public.rate_limit_hit(
  p_bucket text,
  p_key_hash text,
  p_max integer,
  p_window_seconds integer
)
returns table (allowed boolean, hits integer, retry_after_seconds integer)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  w_start timestamptz;
  n integer;
begin
  if p_max is null or p_max < 1 or p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'rate_limit_hit: invalid limit';
  end if;

  w_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  insert into public.rate_limit_hits as r (bucket, key_hash, window_start, hits)
  values (p_bucket, p_key_hash, w_start, 1)
  on conflict (bucket, key_hash, window_start) do update set hits = r.hits + 1
  returning r.hits into n;

  -- About one call in 50 also clears windows that ended more than a day ago.
  if random() < 0.02 then
    delete from public.rate_limit_hits where window_start < now() - interval '1 day';
  end if;

  return query select
    n <= p_max,
    n,
    greatest(1, ceil(extract(epoch from (w_start + make_interval(secs => p_window_seconds) - now()))))::integer;
end;
$$;

revoke execute on function public.rate_limit_hit(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, text, integer, integer) to service_role;

commit;

-- Post-migration check (expect no rows):
--   select grantee, privilege_type from information_schema.role_table_grants
--   where table_schema = 'public' and table_name = 'rate_limit_hits'
--     and grantee in ('anon', 'authenticated');
--   select grantee, privilege_type from information_schema.role_routine_grants
--   where routine_schema = 'public' and routine_name = 'rate_limit_hit'
--     and grantee in ('PUBLIC', 'anon', 'authenticated');
