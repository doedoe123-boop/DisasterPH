-- 007: Advisory records (DisasterPH 2.0, step F1)
-- Run after 006 (Supabase Dashboard > SQL Editor, or psql). Safe to re-run.
--
-- An append-only record of each version of an official PHIVOLCS or PAGASA
-- product as DisasterPH read it: tropical cyclone bulletins, rainfall warnings
-- and advisories, river basin status and basin bulletins, volcano bulletins
-- and advisories, tsunami information, and earthquake bulletins (M4.0 and
-- above, or with reported intensities, or expected damage). AI briefs (F3)
-- will cite rows here, so a recorded version never changes:
--
-- * Content columns are fixed once written (trigger). Only the sighting
--   columns move: last_seen_at (forward only), and superseded_at /
--   supersede_reason / ended_at (set once).
-- * official_text holds only text the agency published; `title` is
--   DisasterPH's label (briefs cite official_text, not title).
-- * source_hash: SHA-256 of the agency's content only (normalised text,
--   version marker, issue time). A new source_hash = a new version from the
--   agency. parsed_hash: SHA-256 of DisasterPH's parsed fields. Same
--   source_hash with a different parsed_hash = DisasterPH's parser changed:
--   a new row flagged is_parser_change, the old row kept as it was.
-- * Only complete reads of a source are recorded (src/lib/advisories/recorder.ts).
--   Each version carries the time its source was read; an older reading
--   never supersedes a newer one.
-- * ended_at: only for tropical cyclone bulletins and basin status, and only
--   when a complete read no longer shows the product (PAGASA's page says no
--   cyclone; the basin is back to Non-Flood Watch). For other products,
--   DisasterPH's own filters (age windows, unmatched provinces) can also hide
--   a product, so absence is not proof the agency lifted it: they are never
--   ended, only superseded by newer versions.
-- * issued_at is the agency's own time; null when the page does not state one
--   (volcano bulletins state a date only: it is in official_text).
-- * No raw HTML or PDF: the agency's words as extracted, plus the source URL.
-- * Retention: rows no longer current are deleted 2 years after last_seen_at,
--   and only those (delete guard). Step F3 adds brief_sources with
--   ON DELETE RESTRICT and makes the purge skip rows a brief cites.
-- * One bad row (e.g. text the database cannot store) is skipped and counted,
--   never aborting the rest of the batch.
-- * Server-only, like the other tables.

begin;

create table if not exists public.advisories (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('PHIVOLCS', 'PAGASA')),
  -- The source-health entry that read it.
  feed text not null check (feed in ('PHIVOLCS', 'PHIVOLCS_VOLCANO', 'PHIVOLCS_TSUNAMI', 'PAGASA', 'PAGASA_RAIN')),
  product text not null check (product in (
    'tc_bulletin', 'rainfall_warning', 'rainfall_advisory', 'basin_status', 'basin_bulletin',
    'volcano_bulletin', 'volcano_advisory', 'tsunami_info', 'earthquake_bulletin'
  )),
  product_key text not null check (char_length(product_key) between 1 and 200),
  version_key text check (version_key is null or char_length(version_key) between 1 and 200),
  issued_at timestamptz,
  source_url text check (source_url is null or source_url ~ '^https://([a-z0-9-]+\.)*(phivolcs|pagasa)\.dost\.gov\.ph(/|$)'),
  title text not null check (char_length(title) between 1 and 500),
  official_text text not null check (char_length(official_text) between 1 and 20000),
  parsed jsonb not null check (jsonb_typeof(parsed) = 'object' and pg_column_size(parsed) <= 131072),
  parser_version text not null check (char_length(parser_version) between 1 and 40),
  source_hash text not null check (source_hash ~ '^[0-9a-f]{64}$'),
  parsed_hash text not null check (parsed_hash ~ '^[0-9a-f]{64}$'),
  is_parser_change boolean not null default false,
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  superseded_at timestamptz,
  supersede_reason text check (supersede_reason in ('source', 'parser')),
  ended_at timestamptz,
  check (last_seen_at >= first_seen_at),
  check ((superseded_at is null) = (supersede_reason is null))
);

-- At most one current row per product version.
create unique index if not exists advisories_current_version
  on public.advisories (product_key, source_hash, parsed_hash)
  where superseded_at is null and ended_at is null;
create index if not exists advisories_product_idx on public.advisories (product_key, first_seen_at desc);
create index if not exists advisories_source_hash_idx on public.advisories (source_hash);
create index if not exists advisories_current_feed_idx on public.advisories (feed) where superseded_at is null and ended_at is null;
create index if not exists advisories_last_seen_idx on public.advisories (last_seen_at);

alter table public.advisories enable row level security;
revoke all on table public.advisories from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.advisories to service_role;

-- Recorded content never changes; sighting columns only move forward or are set once.
create or replace function public.advisories_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- Only the retention purge: no longer current and unseen for 2 years.
    if (old.superseded_at is null and old.ended_at is null) or old.last_seen_at >= now() - interval '2 years' then
      raise exception 'advisories: only versions no longer current and unseen for 2 years can be deleted';
    end if;
    return old;
  end if;
  if (new.id, new.source, new.feed, new.product, new.product_key, new.version_key, new.issued_at,
      new.source_url, new.title, new.official_text, new.parsed, new.parser_version,
      new.source_hash, new.parsed_hash, new.is_parser_change, new.first_seen_at)
     is distinct from
     (old.id, old.source, old.feed, old.product, old.product_key, old.version_key, old.issued_at,
      old.source_url, old.title, old.official_text, old.parsed, old.parser_version,
      old.source_hash, old.parsed_hash, old.is_parser_change, old.first_seen_at) then
    raise exception 'advisories: a recorded version cannot change';
  end if;
  if new.last_seen_at < old.last_seen_at then
    raise exception 'advisories: last_seen_at cannot move back';
  end if;
  if old.superseded_at is not null and (new.superseded_at, new.supersede_reason) is distinct from (old.superseded_at, old.supersede_reason) then
    raise exception 'advisories: superseded_at is set once';
  end if;
  if old.ended_at is not null and new.ended_at is distinct from old.ended_at then
    raise exception 'advisories: ended_at is set once';
  end if;
  return new;
end;
$$;

revoke execute on function public.advisories_guard() from public, anon, authenticated;

drop trigger if exists advisories_guard on public.advisories;
create trigger advisories_guard
  before update or delete on public.advisories
  for each row execute function public.advisories_guard();

-- An earlier draft of this migration had a three-argument version.
drop function if exists public.record_advisory_versions(jsonb, timestamptz, jsonb);

-- Record the versions read in one run.
--   p_rows: array of versions (one per product key), as built by
--     src/lib/advisories/records.ts, each with seen_at = when its source was read
--   p_end_feeds: [{feed, seen_at}] for sources read completely in this run
--   p_present_keys: product keys those reads still show (also products whose
--     version could not be built); only tc_bulletin and basin_status not among
--     them are ended
create or replace function public.record_advisory_versions(
  p_rows jsonb,
  p_end_feeds jsonb default '[]'::jsonb,
  p_present_keys jsonb default '[]'::jsonb
)
returns table (inserted integer, seen integer, stale integer, skipped integer, ended integer, busy boolean)
language plpgsql
security invoker
set search_path = ''
set lock_timeout = '5s'
as $$
declare
  r jsonb;
  v_seen timestamptz;
  existing uuid;
  new_id uuid;
  parser_change boolean;
  n_inserted integer := 0;
  n_seen integer := 0;
  n_stale integer := 0;
  n_skipped integer := 0;
  n_ended integer := 0;
begin
  if jsonb_typeof(p_rows) is distinct from 'array'
     or jsonb_typeof(p_end_feeds) is distinct from 'array'
     or jsonb_typeof(p_present_keys) is distinct from 'array' then
    raise exception 'record_advisory_versions: rows, feeds and keys must be arrays';
  end if;

  -- One recorder at a time; if another is running, this run records nothing
  -- (the next run, a minute later, records the same versions).
  if not pg_try_advisory_xact_lock(hashtext('public.record_advisory_versions')) then
    return query select 0, 0, 0, 0, 0, true;
    return;
  end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    begin
      v_seen := (r->>'seen_at')::timestamptz;
      if v_seen is null then
        raise exception 'seen_at missing';
      end if;

      select a.id into existing
      from public.advisories a
      where a.product_key = r->>'product_key'
        and a.source_hash = r->>'source_hash'
        and a.parsed_hash = r->>'parsed_hash'
        and a.superseded_at is null and a.ended_at is null;

      if found then
        -- Same version again: only the sighting moves.
        update public.advisories set last_seen_at = greatest(last_seen_at, v_seen) where id = existing;
        n_seen := n_seen + 1;
        continue;
      end if;

      -- A newer reading of this product is already recorded: this one is older, skip it.
      if exists (
        select 1 from public.advisories a
        where a.product_key = r->>'product_key'
          and a.superseded_at is null and a.ended_at is null
          and a.first_seen_at > v_seen
      ) then
        n_stale := n_stale + 1;
        continue;
      end if;

      -- A parser change: the current version has the same agency content, read differently.
      parser_change := exists (
        select 1 from public.advisories a
        where a.product_key = r->>'product_key'
          and a.source_hash = r->>'source_hash'
          and a.parsed_hash <> r->>'parsed_hash'
          and a.superseded_at is null and a.ended_at is null
      );

      insert into public.advisories (
        source, feed, product, product_key, version_key, issued_at, source_url, title,
        official_text, parsed, parser_version, source_hash, parsed_hash, is_parser_change,
        first_seen_at, last_seen_at
      ) values (
        r->>'source', r->>'feed', r->>'product', r->>'product_key', r->>'version_key',
        (r->>'issued_at')::timestamptz, r->>'source_url', r->>'title', r->>'official_text',
        r->'parsed', r->>'parser_version', r->>'source_hash', r->>'parsed_hash', parser_change,
        v_seen, v_seen
      )
      returning id into new_id;

      update public.advisories a
      set superseded_at = v_seen,
          supersede_reason = case when parser_change then 'parser' else 'source' end
      where a.product_key = r->>'product_key'
        and a.id <> new_id
        and a.superseded_at is null and a.ended_at is null;

      n_inserted := n_inserted + 1;
    exception when others then
      -- Text the database cannot store, a value out of range, a broken row:
      -- skip this version only; the rest of the batch is recorded.
      n_skipped := n_skipped + 1;
    end;
  end loop;

  -- Lifted: a tropical cyclone bulletin or a basin status that a complete read no longer shows.
  update public.advisories a
  set ended_at = f.seen_at
  from (
    select x.value->>'feed' as feed, (x.value->>'seen_at')::timestamptz as seen_at
    from jsonb_array_elements(p_end_feeds) x
  ) f
  where a.feed = f.feed
    and a.superseded_at is null and a.ended_at is null
    and a.product in ('tc_bulletin', 'basin_status')
    and a.last_seen_at < f.seen_at
    and not exists (select 1 from jsonb_array_elements_text(p_present_keys) k where k.value = a.product_key);
  get diagnostics n_ended = row_count;

  -- Retention, about one call in 100: versions no longer current, unseen for 2 years.
  if random() < 0.01 then
    delete from public.advisories a
    where a.last_seen_at < now() - interval '2 years'
      and (a.superseded_at is not null or a.ended_at is not null);
  end if;

  return query select n_inserted, n_seen, n_stale, n_skipped, n_ended, false;
end;
$$;

revoke execute on function public.record_advisory_versions(jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.record_advisory_versions(jsonb, jsonb, jsonb) to service_role;

commit;

-- Post-migration checks (expect no rows):
--   select grantee, privilege_type from information_schema.role_table_grants
--   where table_schema = 'public' and table_name = 'advisories' and grantee in ('anon', 'authenticated');
--   select grantee from information_schema.role_routine_grants
--   where routine_schema = 'public' and routine_name = 'record_advisory_versions'
--     and grantee in ('PUBLIC', 'anon', 'authenticated');
