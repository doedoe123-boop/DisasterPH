-- Run this in Supabase Dashboard > SQL Editor

-- Pushes already sent by /api/cron/tsunami, so each PHIVOLCS tsunami bulletin
-- is pushed once. Keys look like "tsunami:tsunami-20260607T2337:no1".
-- No personal data. Server-side only (SUPABASE_SERVICE_ROLE_KEY).
create table if not exists push_sent (
  key text primary key,
  created_at timestamptz not null default now()
);

alter table push_sent enable row level security;

-- No public RLS policies are defined intentionally. Do not expose this table
-- to browser clients.
