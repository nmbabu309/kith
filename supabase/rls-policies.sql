-- ============================================================
-- RUN THIS ONCE in your existing Supabase project:
-- Dashboard -> SQL Editor -> New query -> paste -> Run
--
-- Adds Row Level Security so the anon key can only do what
-- the app needs. Safe to run multiple times (idempotent).
-- ============================================================

alter table public.rooms enable row level security;
alter table public.participants enable row level security;

drop policy if exists "rooms_readable" on public.rooms;
create policy "rooms_readable" on public.rooms for select using (true);

drop policy if exists "rooms_creatable" on public.rooms;
create policy "rooms_creatable" on public.rooms for insert with check (true);

drop policy if exists "participants_readable" on public.participants;
create policy "participants_readable" on public.participants for select using (true);

drop policy if exists "participants_creatable" on public.participants;
create policy "participants_creatable" on public.participants for insert with check (true);

drop policy if exists "participants_updatable" on public.participants;
create policy "participants_updatable" on public.participants for update using (true) with check (true);

drop policy if exists "participants_removable" on public.participants;
create policy "participants_removable" on public.participants for delete using (true);
