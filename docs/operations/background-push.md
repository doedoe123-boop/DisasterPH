# Tsunami alerts outside the page: Web Push and Telegram

DisasterPH can push PHIVOLCS Tsunami Warnings and Advisories to browsers even
when DisasterPH is closed. It is **off** until every step below is done.

## How it works

- A scheduler calls `GET /api/cron/tsunami` every minute with
  `Authorization: Bearer <CRON_SECRET>`. Production uses Supabase's own
  scheduler (`pg_cron` + `pg_net`, see "Scheduler" below), so no server of
  our own is needed. Vercel Hobby cron jobs run at most once a day, which is
  too slow for tsunamis.
- The route checks PHIVOLCS Tsunami Information and pushes each new warning or
  advisory once. The record of what was sent is kept in the Supabase table
  `push_sent`.
- Pushes go to every browser with closed-tab alerts on, for the whole country.
  Saved places never leave the device, so the server stores no regions: only
  the browser's push subscription (`push_subscriptions`).
- The cron secret can only trigger a check. It cannot choose what is sent.
  `/api/push/dispatch` (`PUSH_DISPATCH_SECRET`) is separate and not needed for
  this.
- The response holds counts only, never subscriber addresses.

## Setup

Do these in order. Use a disposable Vercel preview or Supabase project first if
you want to try it without touching production.

1. **Supabase table.** In the Supabase SQL editor, run
   `supabase/004_push_sent.sql`. `push_subscriptions`
   (`supabase/002_push_subscriptions.sql`) must already exist.
2. **VAPID keys.** On your own computer, run `npx web-push generate-vapid-keys`.
   Keep the private key secret.
3. **Cron secret.** Generate at least 32 random characters, for example with
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
4. **Vercel environment variables** (Production), then redeploy:

   | Name | Value |
   |---|---|
   | `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | VAPID public key |
   | `VAPID_PRIVATE_KEY` | VAPID private key (server only; never `NEXT_PUBLIC_`) |
   | `VAPID_SUBJECT` | `mailto:` address or https URL for push services to contact |
   | `CRON_SECRET` | the cron secret (server only) |
   | `NEXT_PUBLIC_BACKGROUND_PUSH` | `on` |

   `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` must already be
   set. `NEXT_PUBLIC_` values are built into the page, so redeploy after
   changing them.
5. **Scheduler.** Set up the every-minute call in Supabase (next section).
6. **Check.** The newest response should look like
   `{"source":{"healthy":true,...},"inEffect":0,...,"push":"on","pushed":[],"telegram":"on","posted":[]}`.
   See "Troubleshooting" for other answers.

## Scheduler: Supabase pg_cron (production)

Run each block in the Supabase SQL editor of the production project. Make sure
no text is highlighted before clicking Run (only highlighted text is run).

1. Extensions (or Database → Extensions → `pg_cron` and `pg_net` on):

   ```sql
   create extension if not exists pg_cron;
   create extension if not exists pg_net;
   ```

2. The cron secret, encrypted in Vault. Paste the same value as Vercel's
   `CRON_SECRET` over the placeholder, between the quotes, then clear the
   editor:

   ```sql
   select vault.create_secret('PASTE_CRON_SECRET_HERE', 'disasterph_cron_secret');
   ```

   If it says the name already exists, update it instead:

   ```sql
   select vault.update_secret(
     (select id from vault.secrets where name = 'disasterph_cron_secret'),
     'PASTE_CRON_SECRET_HERE'
   );
   ```

   Check without showing it (should match Vercel's value; 43 for the
   `node` command above). **22 means the placeholder text itself was saved.**

   ```sql
   select length(decrypted_secret) from vault.decrypted_secrets
   where name = 'disasterph_cron_secret';
   ```

3. The job (returns its id):

   ```sql
   select cron.schedule(
     'disasterph-tsunami-check',
     '* * * * *',
     $$
     select net.http_get(
       url := 'https://disaster-ph.vercel.app/api/cron/tsunami',
       headers := jsonb_build_object(
         'Authorization',
         'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'disasterph_cron_secret')
       ),
       timeout_milliseconds := 30000
     );
     $$
   );
   ```

4. After 2–3 minutes, the site's answers (newest first):

   ```sql
   select created, status_code, left(content, 300) as content
   from net._http_response
   order by created desc
   limit 5;
   ```

   The job list is `select * from cron.job;` and its runs
   `select * from cron.job_run_details order by start_time desc limit 5;`
   ("succeeded" there only means the request was sent).

Stop it with `select cron.unschedule('disasterph-tsunami-check');`.

A free Supabase project pauses after a long time without activity, and a
paused project runs no jobs: check the project status if posts stop.

Any other every-minute scheduler that can send an `Authorization` header
also works (for example cron-job.org, or a Google Apps Script time trigger).

## Troubleshooting

| Answer | Meaning |
|---|---|
| `200`, `"telegram":"on"` | Working. `"posted":[]` and `"pushed":[]` are normal while no tsunami warning or advisory is in effect. |
| `401` "Missing or invalid cron credentials" | The secret sent differs from the live site's `CRON_SECRET`. Check the Vault length; make sure Vercel's value is ticked for **Production** and the site was **redeployed** after it last changed. Easiest fix: set one new value in both places, redeploy, update the Vault. |
| `503` "Cron is not configured" | `CRON_SECRET` is not set in the live deployment, or is shorter than 32 characters (redeploy after setting it). |
| `"telegram":"not_configured"` | `TELEGRAM_BOT_TOKEN` or `TELEGRAM_CHANNEL_ID` missing or malformed (`@channelname` or `-100...`); redeploy after fixing. |
| `"push":"not_configured"` | Web Push is off (`NEXT_PUBLIC_BACKGROUND_PUSH` not `on`, or VAPID keys missing). Telegram still works. |
| No rows at all | The job is not scheduled (`cron.job` empty) or has not run yet. |

Only Vercel's Environment Variables and Supabase's Vault matter here.
Supabase "Edge Function Secrets" are not read by the job. A Vercel variable
marked "Sensitive" is fine.

## Telegram channel

The same route posts each new PHIVOLCS tsunami warning or advisory to a
Telegram channel, once. It works without Web Push (only steps 1, 3, 5 and 6
above are needed, plus the two variables below).

1. Create a bot with @BotFather. Keep its token secret.
2. Create a channel and add the bot as an administrator with only "Post
   Messages" allowed. Say in the channel description that it is an
   unofficial relay that may be delayed.
3. Vercel environment variables (Production), then redeploy:

   | Name | Value |
   |---|---|
   | `TELEGRAM_BOT_TOKEN` | the bot token (server only; never `NEXT_PUBLIC_`) |
   | `TELEGRAM_CHANNEL_ID` | `@channelname`, or the numeric id (`-100...`) of a private channel |

4. Use a separate bot and a private channel for testing (`.env.local`,
   which git ignores), never the public channel.

Posts are plain text: PHIVOLCS's heading and recommended action, the areas,
the time issued, a link to the PHIVOLCS bulletin (or its newer PDF), a link
to the event on DisasterPH, and "Unofficial relay; may be delayed". The
route response says `"telegram":"on"` when both variables are set and
well formed. A failed post is retried the next minute after network
trouble or a Telegram server error; a rejected post (for example the bot is
no longer in the channel) is not repeated: check the bot's admin rights.

To stop posting, remove `TELEGRAM_BOT_TOKEN` and redeploy. To replace a
leaked token, use @BotFather's /revoke, then update Vercel.

## Turning it off

Set `NEXT_PUBLIC_BACKGROUND_PUSH` to anything other than `on` and redeploy.
The route then still checks PHIVOLCS but sends no Web Push, and the alert bell
stops offering closed-tab alerts. To stop everything, including Telegram,
unschedule the Supabase job.

## Rotating secrets

- **`CRON_SECRET`:** set the new value in Vercel, redeploy, then
  `vault.update_secret` in Supabase with the same value.
- **VAPID keys:** existing subscriptions stop working. People must turn alerts
  off and on again.

## Limits

- Pushes can arrive late or not at all: push services, phone battery savers and
  the scheduler can all delay them. They don't replace official warnings,
  emergency alerts on phones, or local sirens. The alert bell says so.
- iPhone and iPad receive pushes only after DisasterPH is added to the Home
  Screen.
- The text is English, as PHIVOLCS publishes it.
- Bulletins issued more than 3 hours before the first check that sees them are
  not pushed. This avoids late pushes after an outage or right after setup.
