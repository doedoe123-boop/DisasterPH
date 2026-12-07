# Saved snapshot of official data (fast first load)

## Why

Pages and `/api/incidents` used to wait while a cold serverless instance
scraped every agency site (5–12 s on a first visit). Now the server keeps
the last refresh in Supabase (table `incidents_snapshot`, one row) and
answers from it at once.

## How it works

- **Every minute** Supabase pg_cron calls `/api/cron/refresh` with
  `Authorization: Bearer <CRON_SECRET>`. The route loads the snapshot, fetches
  only the sources that are due, and saves the snapshot again:
  - PHIVOLCS tsunami information: every minute;
  - everything else (PHIVOLCS earthquakes and volcanoes, PAGASA bulletins and
    rainfall pages, NASA EONET): every 3 minutes.

  "Due" is judged by each source's last fetch time stored in the snapshot,
  not by the instance's memory, so a cold instance doesn't scrape everything.
  Each run logs `[cron/refresh] fetched: …; skipped: …; saved: …` (Vercel →
  Logs) and returns the same as JSON.
- **The snapshot is loaded before any fetch.** A failed fetch keeps the last
  known data and its `last_success_at`, as on a warm instance.
- **Pages and `/api/incidents`** read the snapshot. An instance reads it again
  at most every 30 seconds. If the data is older than 3 minutes (the cron job
  stopped), the read starts one refresh per instance after the response
  (`after()` from `next/server`).
- **Nothing to read** (no row yet, or Supabase unreachable on a cold
  instance): the page scrapes the sources and waits, as before. A run that
  could not read the snapshot never saves over it.
- **Never older over newer:** `save_incidents_snapshot` writes only if its
  `generated_at` is newer than the saved one.
- **Freshness is judged against the time now.** Source health is saved as it
  was, so a snapshot 2 hours old shows "Unavailable" (and faint rain areas),
  never "None active". `meta.generated_at` is when the data was produced,
  not when the request was answered.
- **Browser polling:** a server-rendered page first asks `/api/incidents`
  after the normal minute, then every minute. A page whose data is over 5
  minutes old (restored by Back or from the offline cache) asks at once.

Server only: RLS on, no public policies, `anon` and `authenticated` revoked;
only `SUPABASE_SERVICE_ROLE_KEY` reads and writes it. Public data only, no
personal data.

## Setup (production)

Run each block in the Supabase SQL editor of the production project. Make sure
no text is highlighted before clicking Run.

1. Run all of `supabase/005_incidents_snapshot.sql`.

   Check (should show `rowsecurity = true`):

   ```sql
   select relname, relrowsecurity as rowsecurity
   from pg_class where relname = 'incidents_snapshot';
   ```

2. The job. It uses the same Vault secret as the tsunami job
   (`disasterph_cron_secret`, see [background-push.md](background-push.md)).
   Returns its id:

   ```sql
   select cron.schedule(
     'disasterph-refresh',
     '* * * * *',
     $$
     select net.http_get(
       url := 'https://disaster-ph.vercel.app/api/cron/refresh',
       headers := jsonb_build_object(
         'Authorization',
         'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'disasterph_cron_secret')
       ),
       timeout_milliseconds := 30000
     );
     $$
   );
   ```

3. After 2–3 minutes:

   ```sql
   -- The job's answers, newest first (look for "fetched" and "saved":true).
   select created, status_code, left(content, 300) as content
   from net._http_response
   where content like '%"fetched"%'
   order by created desc
   limit 5;

   -- The saved row: its age and size.
   select generated_at, now() - generated_at as age,
          pg_size_pretty(pg_column_size(payload)::bigint) as stored,
          pg_size_pretty(length(payload::text)::bigint) as as_text
   from incidents_snapshot;
   ```

   `age` should stay under about a minute.

Stop it with `select cron.unschedule('disasterph-refresh');`. The site keeps
working without it: reads then refresh in the background when the data is
older than 3 minutes.

## Advisory records

**What gets recorded.** After each refresh, and after each every-minute tsunami check, the versions of official PAGASA and PHIVOLCS products read in that run are written to `advisories` (`supabase/007_advisories.sql`, `src/lib/advisories/`).

**Append-only.**
- A new agency version is a new row and supersedes the previous one.
- An unchanged version only moves `last_seen_at`.
- Recorded rows never change.

**Complete reads only.** Only sources read completely in that run are recorded, each with the time it was read.

**Ending.** A product is ended only when a complete read of the agency page no longer shows it. The fetchers also report products they saw but did not display, so DisasterPH's own age windows never end anything (`008`). Earthquake bulletins and volcano advisories are only superseded.

**Failures and limits.**
- A version the database cannot store is skipped (`[advisories] … skipped`).
- A failed write is logged (`[advisories] not recorded`) and never stops the snapshot or the tsunami alerts.
- If another recording is still running, the run records nothing and the next one catches up.

**Retention.** Rows no longer current are deleted 2 years after they were last seen; no other deletes are allowed.

Which bulletins are kept, and how versions are told apart, is in `computed-values.md`.

## Function region

`vercel.json` sets where the Vercel functions run: `"regions": ["iad1"]` (US East, the region they already ran in). The snapshot, the cron and every page read go from the function to Supabase, so the function should run near the database:

1. Find the Supabase region: Supabase → Project Settings → General.
2. If it is Singapore (`ap-southeast-1`), change `iad1` to `sin1` in `vercel.json` and deploy. For another region, pick the nearest Vercel region.
3. Check after deploy: the `x-vercel-id` response header shows the function region after the edge (e.g. `sin1::sin1::…`), and `/api/incidents` should answer faster.

On the Hobby plan functions run in one region; this setting chooses it.

## Troubleshooting

- **`saved: false` in every run:** check Vercel → Logs for
  `[snapshot] save failed` (the migration not run, or
  `SUPABASE_SERVICE_ROLE_KEY` missing) or `[snapshot] read failed`.
- **`401`:** same causes as the tsunami job (`CRON_SECRET` in Vercel and the
  Vault secret differ; redeploy after changing the Vercel value).
- **Start over:** `delete from incidents_snapshot;` The next run saves a new
  one (the first page view after that waits for a live scrape).
