-- Enable the pg_cron extension if it's not already enabled
create extension if not exists pg_cron;

-- Clean up rooms inactive for 30 days (based on last_active_at, not created_at)
create or replace function public.cleanup_old_rooms()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.rooms
  where last_active_at < now() - interval '30 days';
end;
$$;

revoke all on function public.cleanup_old_rooms() from PUBLIC, anon, authenticated;

-- Clean up crashed/stale participants across all rooms (>5 minutes without heartbeat)
create or replace function public.sweep_all_stale_participants()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.participants
  where last_seen_at < now() - interval '5 minutes';
end;
$$;

revoke all on function public.sweep_all_stale_participants() from PUBLIC, anon, authenticated;

-- Unschedule safely
do $$
begin
  perform cron.unschedule('cleanup-old-rooms-job');
exception
  when others then null;
end $$;

do $$
begin
  perform cron.unschedule('sweep-stale-participants-job');
exception
  when others then null;
end $$;

-- Schedule room cleanup hourly
select cron.schedule(
  'cleanup-old-rooms-job',
  '0 * * * *',
  'select public.cleanup_old_rooms();'
);

-- Schedule stale participant sweep every 5 minutes
select cron.schedule(
  'sweep-stale-participants-job',
  '*/5 * * * *',
  'select public.sweep_all_stale_participants();'
);
