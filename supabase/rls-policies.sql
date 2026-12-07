-- ============================================================
-- RUN THIS ONCE in your existing Supabase project:
-- Dashboard -> SQL Editor -> New query -> paste -> Run
--
-- Also enable Anonymous Sign-Ins in:
-- Authentication -> Providers -> Anonymous Sign-Ins -> ON
--
-- Hardens an existing project with Anonymous-Auth RLS,
-- room locking, 5-participant default cap, and safe cleanup.
-- ============================================================

create schema if not exists private;
revoke all on schema private from PUBLIC, anon;
grant usage on schema private to authenticated;

alter table public.rooms add column if not exists owner_user_id uuid default auth.uid();
alter table public.rooms add column if not exists is_locked boolean not null default false;
alter table public.rooms add column if not exists max_participants integer not null default 5;
alter table public.rooms add column if not exists last_active_at timestamptz not null default now();

alter table public.participants add column if not exists user_id uuid default auth.uid();
alter table public.participants add column if not exists last_seen_at timestamptz not null default now();

create index if not exists idx_rooms_owner_user on public.rooms(owner_user_id);
create index if not exists idx_rooms_last_active on public.rooms(last_active_at);
create index if not exists idx_participants_room on public.participants(room_id);
create index if not exists idx_participants_user on public.participants(user_id);
create index if not exists idx_participants_room_last_seen on public.participants(room_id, last_seen_at);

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

revoke all on public.rooms from anon;
revoke all on public.participants from anon;
grant select, insert, update on public.rooms to authenticated;
grant select, insert, update, delete on public.participants to authenticated;

alter table public.rooms enable row level security;
alter table public.participants enable row level security;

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
