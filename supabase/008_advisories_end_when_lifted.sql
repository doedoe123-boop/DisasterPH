-- 008: Advisory records: end products only when the agency stops showing them
-- Run after 007 (Supabase Dashboard > SQL Editor, or psql). Safe to re-run.
--
-- 007 ended only tropical cyclone bulletins and basin status, because for
-- other products DisasterPH's own filters (24-hour windows, unmatched
-- provinces, the 7-day tsunami read window) could hide a product the agency
-- still shows. The fetchers now also report the products they saw but did not
-- display, and the recorder sends them in p_present_keys. So rainfall warnings
-- and advisories, basin bulletins, tsunami information and volcano bulletins
-- can be ended too, and only when the agency page no longer shows them:
-- * rainfall: the PRSD page no longer has that level (or advisory);
-- * basins: back to Non-Flood Watch;
-- * tsunami: PHIVOLCS's latest bulletin for that earthquake says there is
--   no threat (a cancellation), or PHIVOLCS no longer lists the earthquake;
-- * volcano: PHIVOLCS no longer lists it at Alert Level 1 or above.
-- Earthquake bulletins and volcano advisories are still never ended.
-- Only the function changes; the table and data stay as they are.

begin;

-- Record the versions read in one run.
--   p_rows: array of versions (one per product key), as built by
--     src/lib/advisories/records.ts, each with seen_at = when its source was read
--   p_end_feeds: [{feed, seen_at}] for sources read completely in this run
--   p_present_keys: product keys those reads still show: displayed by DisasterPH,
--     or seen on the page but filtered out for display (age windows, unmatched
--     provinces); every product not among them is ended, except earthquake
--     bulletins and volcano advisories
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

  -- Lifted: a product that a complete read no longer shows at all (not even
  -- among those DisasterPH filters out for display; see p_present_keys).
  update public.advisories a
  set ended_at = f.seen_at
  from (
    select x.value->>'feed' as feed, (x.value->>'seen_at')::timestamptz as seen_at
    from jsonb_array_elements(p_end_feeds) x
  ) f
  where a.feed = f.feed
    and a.superseded_at is null and a.ended_at is null
    and a.product not in ('earthquake_bulletin', 'volcano_advisory')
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
