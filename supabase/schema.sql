-- Supabase SQL: run this in the Supabase SQL Editor
-- Enables Anonymous Auth-backed RLS, room locks, 5-person default cap, and clean presence.
-- Prerequisite: In Supabase Dashboard -> Authentication -> Providers -> Enable "Anonymous Sign-Ins".

create schema if not exists private;
revoke all on schema private from PUBLIC, anon;
grant usage on schema private to authenticated;

-- Rooms table
create table if not exists public.rooms (
  id text primary key,
  name text not null,
  owner_id text not null,
  owner_user_id uuid default auth.uid(),
  owner_display_name text not null,
  is_locked boolean not null default false,
  max_participants integer not null default 5 check (max_participants between 2 and 20),
  last_active_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- Participants table
create table if not exists public.participants (
  id text primary key,
  room_id text not null references public.rooms(id) on delete cascade,
  user_id uuid default auth.uid(),
  display_name text not null,
  color text not null default '#6366f1',
  role text not null default 'member' check (role in ('owner', 'moderator', 'member')),
  is_muted boolean not null default false,
  is_video_on boolean not null default false,
  is_screen_sharing boolean not null default false,
  last_seen_at timestamptz not null default now(),
  joined_at timestamptz not null default now()
);

-- Safe migrations if tables already existed from an earlier testing setup
alter table public.rooms add column if not exists owner_user_id uuid default auth.uid();
alter table public.rooms add column if not exists is_locked boolean not null default false;
alter table public.rooms add column if not exists max_participants integer not null default 5;
alter table public.rooms add column if not exists last_active_at timestamptz not null default now();

alter table public.participants add column if not exists user_id uuid default auth.uid();
alter table public.participants add column if not exists last_seen_at timestamptz not null default now();

-- Enable Realtime (safe to re-run)
do $$
begin
  alter publication supabase_realtime add table public.rooms;
exception
  when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.participants;
exception
  when duplicate_object then null;
end $$;

-- Indexes for query & RLS performance
create index if not exists idx_rooms_owner_user on public.rooms(owner_user_id);
create index if not exists idx_rooms_last_active on public.rooms(last_active_at);
create index if not exists idx_participants_room on public.participants(room_id);
create index if not exists idx_participants_user on public.participants(user_id);
create index if not exists idx_participants_room_last_seen on public.participants(room_id, last_seen_at);

-- Helper to check room membership without RLS recursion
create or replace function private.is_room_member(p_room_id text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.participants
    where room_id = $1
      and user_id = (select auth.uid())
  );
$$;

revoke execute on function private.is_room_member(text) from PUBLIC, anon;
grant execute on function private.is_room_member(text) to authenticated;

-- Join a room safely by exact ID (prevents listing all rooms and enforces lock + capacity)
create or replace function public.join_room_by_id(
  p_room_id text,
  p_participant_id text,
  p_display_name text,
  p_color text default '#6366f1'
)
returns public.participants
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_room public.rooms%rowtype;
  v_active_count integer;
  v_row public.participants%rowtype;
begin
  v_uid := (select auth.uid());
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_room
  from public.rooms
  where id = p_room_id;

  if not found then
    raise exception 'Room not found';
  end if;

  if v_room.is_locked then
    raise exception 'Room is locked by the host';
  end if;

  -- Sweep stale disconnected rows in this room before counting capacity
  delete from public.participants
  where room_id = p_room_id
    and last_seen_at < now() - interval '3 minutes';

  select count(*) into v_active_count
  from public.participants
  where room_id = p_room_id;

  if v_active_count >= v_room.max_participants then
    raise exception 'Room is full (max % participants)', v_room.max_participants;
  end if;

  insert into public.participants (
    id, room_id, user_id, display_name, color, role,
    is_muted, is_video_on, is_screen_sharing, last_seen_at, joined_at
  )
  values (
    p_participant_id, p_room_id, v_uid, p_display_name, p_color, 'member',
    false, false, false, now(), now()
  )
  returning * into v_row;

  update public.rooms
  set last_active_at = now()
  where id = p_room_id;

  return v_row;
end;
$$;

revoke all on function public.join_room_by_id(text, text, text, text) from PUBLIC, anon;
grant execute on function public.join_room_by_id(text, text, text, text) to authenticated;

-- Allow active room members to sweep stale crashed participants (>3 min without heartbeat)
create or replace function public.cleanup_stale_participants(p_room_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;

  if not private.is_room_member(p_room_id) then
    raise exception 'Not a member of this room';
  end if;

  delete from public.participants
  where room_id = p_room_id
    and last_seen_at < now() - interval '3 minutes';
end;
$$;

revoke all on function public.cleanup_stale_participants(text) from PUBLIC, anon;
grant execute on function public.cleanup_stale_participants(text) to authenticated;

-- ============================================
-- Row Level Security
-- ============================================

revoke all on public.rooms from anon;
revoke all on public.participants from anon;
grant select, insert, update on public.rooms to authenticated;
grant select, insert, update, delete on public.participants to authenticated;

alter table public.rooms enable row level security;
alter table public.participants enable row level security;

-- Rooms: only visible to owner or active participants; only owner can update
drop policy if exists "rooms_readable" on public.rooms;
create policy "rooms_readable" on public.rooms
  for select
  to authenticated
  using (
    owner_user_id = (select auth.uid())
    or (select private.is_room_member(id))
  );

drop policy if exists "rooms_creatable" on public.rooms;
create policy "rooms_creatable" on public.rooms
  for insert
  to authenticated
  with check (owner_user_id = (select auth.uid()));

drop policy if exists "rooms_updatable" on public.rooms;
create policy "rooms_updatable" on public.rooms
  for update
  to authenticated
  using (owner_user_id = (select auth.uid()))
  with check (owner_user_id = (select auth.uid()));

-- Participants: visible only to fellow room members; insert/update self; delete self or kicked by room owner
drop policy if exists "participants_readable" on public.participants;
create policy "participants_readable" on public.participants
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or (select private.is_room_member(room_id))
  );

drop policy if exists "participants_creatable" on public.participants;
create policy "participants_creatable" on public.participants
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and role = 'owner'
    and exists (
      select 1 from public.rooms r
      where r.id = room_id
        and r.owner_user_id = (select auth.uid())
    )
  );

drop policy if exists "participants_updatable" on public.participants;
create policy "participants_updatable" on public.participants
  for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "participants_removable" on public.participants;
create policy "participants_removable" on public.participants
  for delete
  to authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1 from public.rooms r
      where r.id = room_id
        and r.owner_user_id = (select auth.uid())
    )
  );
