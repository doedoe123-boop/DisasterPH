-- 009: Staff accounts and audit log (DisasterPH 2.0, step F2)
-- Run after 008 (Supabase Dashboard > SQL Editor, or psql). Safe to re-run.
--
-- Named staff instead of one shared moderator token. Identity comes from
-- Supabase Auth (invite-only magic link; admins also use TOTP). Everything
-- else stays server-side: the browser never reads or writes these tables;
-- server routes check the DisasterPH staff session and the role on every
-- request (src/lib/staff/).
--
-- * staff_members: who may sign in to /staff, with which role. Roles are
--   hierarchical: reviewer < moderator < admin. People are deactivated, never
--   deleted, so the audit log keeps resolving. session_version: raising it
--   ends every DisasterPH session of that person ("sign out everywhere").
-- * audit_log: append-only record of staff actions (sign-ins, moderation,
--   later brief reviews). It cannot be updated or deleted. actor_user_id is
--   set only for staff; a refused sign-in keeps the Supabase user id in
--   target_id, so it never blocks deleting that Supabase user.
-- * community_reports.moderated_by_user: the person who moderated a report
--   (used from F2 PR 2; the old "Moderator" label stays for older rows).
-- * Server-only, like the other tables.
--
-- First admin: see docs/operations/staff-sign-in.md (Supabase settings, then
-- invite yourself, add your staff row, set up your authenticator, and approve
-- its factor id from the audit log).

begin;

create table if not exists public.staff_members (
  user_id uuid primary key references auth.users (id) on delete restrict,
  display_name text not null check (char_length(display_name) between 1 and 80),
  role text not null check (role in ('reviewer', 'moderator', 'admin')),
  active boolean not null default true,
  session_version integer not null default 1 check (session_version >= 1),
  -- Admins: the one authenticator (Supabase TOTP factor id) approved for them.
  -- A factor set up but not approved here never gives admin access.
  mfa_factor_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete restrict,
  deactivated_at timestamptz,
  check (active or deactivated_at is not null)
);

alter table public.staff_members enable row level security;
revoke all on table public.staff_members from public, anon, authenticated, service_role;
grant select, insert, update on table public.staff_members to service_role;

create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_user_id uuid references auth.users (id) on delete restrict,
  -- The actor's name and role at the time (they may change later).
  actor_name text check (actor_name is null or char_length(actor_name) <= 80),
  actor_role text check (actor_role is null or actor_role in ('reviewer', 'moderator', 'admin')),
  action text not null check (action in (
    'staff.signed_in', 'staff.signed_out', 'staff.sign_in_refused',
    'staff.mfa_enrolled', 'staff.mfa_approved',
    'staff.invited', 'staff.role_changed', 'staff.deactivated', 'staff.reactivated', 'staff.sessions_ended',
    'report.approved', 'report.rejected', 'report.deleted',
    'brief.reviewed', 'brief.published', 'brief.rejected'
  )),
  target_type text check (target_type is null or char_length(target_type) <= 40),
  target_id text check (target_id is null or char_length(target_id) <= 200),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object' and pg_column_size(details) <= 8192)
);

create index if not exists audit_log_at_idx on public.audit_log (at desc);
create index if not exists audit_log_actor_idx on public.audit_log (actor_user_id, at desc);
create index if not exists audit_log_target_idx on public.audit_log (target_type, target_id, at desc);

alter table public.audit_log enable row level security;
revoke all on table public.audit_log from public, anon, authenticated, service_role;
grant select, insert on table public.audit_log to service_role;

-- Append-only: no update or delete, whoever asks.
create or replace function public.audit_log_append_only()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  raise exception 'audit_log is append-only';
end;
$$;

revoke execute on function public.audit_log_append_only() from public, anon, authenticated;

drop trigger if exists audit_log_append_only on public.audit_log;
create trigger audit_log_append_only
  before update or delete on public.audit_log
  for each row execute function public.audit_log_append_only();

drop trigger if exists audit_log_no_truncate on public.audit_log;
create trigger audit_log_no_truncate
  before truncate on public.audit_log
  for each statement execute function public.audit_log_append_only();

alter table public.community_reports
  add column if not exists moderated_by_user uuid references auth.users (id) on delete restrict;

commit;

-- Post-migration checks (expect no rows):
--   select table_name, grantee, privilege_type from information_schema.role_table_grants
--   where table_schema = 'public' and table_name in ('staff_members', 'audit_log')
--     and grantee in ('anon', 'authenticated');
