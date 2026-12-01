-- Supabase SQL: run this in the Supabase SQL Editor

-- Rooms table
create table if not exists public.rooms (
  id text primary key,
  name text not null,
  owner_id text not null,
  owner_display_name text not null,
  created_at timestamptz not null default now()
);

-- Participants table
create table if not exists public.participants (
  id text primary key,
  room_id text not null references public.rooms(id) on delete cascade,
  display_name text not null,
  color text not null default '#6366f1',
  role text not null default 'member',
  is_muted boolean not null default false,
  is_video_on boolean not null default false,
  is_screen_sharing boolean not null default false,
  joined_at timestamptz not null default now()
);

-- Enable Realtime for broadcast (safe to re-run: skips if already added)
do $$
begin
  alter publication supabase_realtime add table public.rooms;
exception
  when duplicate_object then null; -- already a member
end $$;

do $$
begin
  alter publication supabase_realtime add table public.participants;
exception
  when duplicate_object then null; -- already a member
end $$;

-- Indexes
create index if not exists idx_participants_room on public.participants(room_id);

-- ============================================
-- Row Level Security
-- Kith has no accounts, so policies grant the
-- anonymous key exactly what the app needs and
-- nothing more. Without this, anyone with your
-- project URL could read/rewrite/drop all data.
-- ============================================

alter table public.rooms enable row level security;
alter table public.participants enable row level security;

-- Rooms: readable and creatable by anyone;
-- never updatable or deletable through the API.
drop policy if exists "rooms_readable" on public.rooms;
create policy "rooms_readable" on public.rooms for select using (true);

drop policy if exists "rooms_creatable" on public.rooms;
create policy "rooms_creatable" on public.rooms for insert with check (true);

-- Participants: rooms need full participant lifecycle
-- (join, status updates, leave/cleanup).
drop policy if exists "participants_readable" on public.participants;
create policy "participants_readable" on public.participants for select using (true);

drop policy if exists "participants_creatable" on public.participants;
create policy "participants_creatable" on public.participants for insert with check (true);

drop policy if exists "participants_updatable" on public.participants;
create policy "participants_updatable" on public.participants for update using (true) with check (true);

drop policy if exists "participants_removable" on public.participants;
create policy "participants_removable" on public.participants for delete using (true);
