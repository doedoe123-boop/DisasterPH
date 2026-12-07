# Staff sign-in (F2)

The staff area (`/staff`) uses Supabase Auth only to identify people: an invite-only magic link, plus an authenticator app (TOTP) for admins. The Supabase token is exchanged once for DisasterPH's own staff session (`/api/staff/session`), and every staff request re-reads the person's role and status from `staff_members`.

Roles: **reviewer** < **moderator** < **admin**. Each includes the one before. Code: `src/lib/staff/`; tables: `supabase/009_staff.sql`.

## Setup (once)

The protections below depend on these Supabase settings. Configure them before inviting anyone.

1. **Supabase → Authentication → Sign In / Providers**
   - Email provider: on.
   - **Allow new users to sign up: off.** Without this, anyone can create an account with the public key. They still can't get staff access, but they can fill the user list and the audit log.
   - **Anonymous sign-ins: off.**
   - Optional: CAPTCHA protection.
2. **Supabase → Authentication → Multi-Factor**
   - **TOTP (authenticator app): on.**
   - Leave other methods (phone, WebAuthn) off.
3. **Supabase → Authentication → URL Configuration**
   - Site URL: `https://disaster-ph.vercel.app`
   - Redirect URLs: **exactly** `https://disaster-ph.vercel.app/staff/sign-in`.
   - No wildcards such as `*.vercel.app`: a sign-in link must never be able to land on a site you don't control.
4. **Vercel → Environment Variables** (Production): give names only, never commit or share the values.
   - `STAFF_SESSION_SECRET`: a random string of at least 32 characters (signs the staff cookie). Changing it signs everyone out.
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`: the project's public anon key (used by the sign-in page). Also needed: `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, both already set.
5. **Run** `supabase/009_staff.sql` in the SQL editor.

## First admin

1. **Invite yourself:** Supabase → Authentication → Users → *Invite user*. Accept the email once.
2. **Make yourself admin** (SQL editor):
   ```sql
   insert into public.staff_members (user_id, display_name, role)
   select id, 'Your name', 'admin' from auth.users where email = 'you@example.com';
   ```
3. **Set up your authenticator:** go to `/staff/sign-in`, request a link and open it. Set up the authenticator app it shows, and enter a code. The page then says another admin must approve it. That is expected: a newly set-up authenticator never gives admin access until it is approved.
4. **Approve your authenticator** (SQL editor). Check the factor was created by you, just now:
   ```sql
   select f.id, f.friendly_name, f.created_at
   from auth.mfa_factors f join auth.users u on u.id = f.user_id
   where u.email = 'you@example.com' and f.status = 'verified';
   -- It should match the newest 'staff.mfa_enrolled' entry:
   select at, target_id from public.audit_log where action = 'staff.mfa_enrolled' order by at desc limit 1;

   update public.staff_members set mfa_factor_id = '<factor id>'
   where user_id = (select id from auth.users where email = 'you@example.com');
   ```
5. **Sign in again:** link, then code. You're in.

## Other staff

1. Invite them in Supabase (Authentication → Users → *Invite user*).
2. Add their row with `role` `reviewer` or `moderator`, as in step 2 above. (From F2 PR 3: from the staff admin page instead.)
3. Reviewers and moderators sign in with the link only. A new admin sets up an authenticator, and an existing admin approves it as in step 4.

## Routine

- **Remove someone:**
  ```sql
  update public.staff_members set active = false, deactivated_at = now() where user_id = '…';
  ```
  Their session stops working on the next request.
- **Sign someone out everywhere:**
  ```sql
  update public.staff_members set session_version = session_version + 1 where user_id = '…';
  ```
- **Lost authenticator (admin):**
  1. Delete their factor in Supabase (Authentication → Users → the user → MFA factors).
  2. Clear the approval: `update public.staff_members set mfa_factor_id = null where user_id = '…';`
  3. They set up a new one at sign-in, and another admin approves it (step 4).
- **What happened:** `select * from public.audit_log order by at desc;`. It is append-only: sign-ins, refusals, new authenticators, and from PR 2 moderation.
