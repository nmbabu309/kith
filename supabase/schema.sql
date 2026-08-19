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

-- Enable Realtime for broadcast
alter publication supabase_realtime add table public.rooms;
alter publication supabase_realtime add table public.participants;

-- Indexes
create index if not exists idx_participants_room on public.participants(room_id);
