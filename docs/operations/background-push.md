# Tsunami alerts outside the page: Web Push and Telegram

DisasterPH can push PHIVOLCS Tsunami Warnings and Advisories to browsers even
when DisasterPH is closed. It is **off** until every step below is done.

## How it works

- An outside scheduler calls `GET /api/cron/tsunami` every minute with
  `Authorization: Bearer <CRON_SECRET>`. Vercel Hobby cron jobs run at most once
  a day, which is too slow for tsunamis.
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
5. **Scheduler.** In a free every-minute scheduler (for example cron-job.org),
   create a job:
   - URL: `https://<your-domain>/api/cron/tsunami`
   - Every 1 minute, method GET
   - Header `Authorization: Bearer <CRON_SECRET>`
   - Timeout 30 seconds or more
6. **Check.** The job's response should look like
   `{"source":{"healthy":true,...},"inEffect":0,"push":"on","pushed":[]}`.
   `"push":"not_configured"` means a variable from step 4 is missing. A 401
   means the header is wrong, and a 503 means `CRON_SECRET` is unset or too
   short.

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
The route then still checks PHIVOLCS but sends nothing, and the alert bell
stops offering closed-tab alerts. Pause the scheduler job too.

## Rotating secrets

- **`CRON_SECRET`:** change it in Vercel and the scheduler at the same time.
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
