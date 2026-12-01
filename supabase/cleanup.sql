-- Enable the pg_cron extension if it's not already enabled
create extension if not exists pg_cron;

-- Create a function to clean up old rooms
create or replace function public.cleanup_old_rooms()
returns void
language plpgsql
security definer
as $$
begin
  -- Delete rooms with no activity for 30 days.
  -- Note: The participants table has 'on delete cascade',
  -- so all participants belonging to these rooms will also be automatically deleted.
  -- Kith promises persistent rooms, so don't set this too aggressively.
  delete from public.rooms
  where created_at < now() - interval '30 days';
end;
$$;

-- Unschedule safely (does nothing on first run when the job doesn't exist yet)
do $$
begin
  perform cron.unschedule('cleanup-old-rooms-job');
exception
  when others then null;
end $$;

-- Schedule the cleanup job to run every hour
select cron.schedule(
  'cleanup-old-rooms-job', -- Job name
  '0 * * * *',             -- Cron expression (Runs at minute 0 of every hour)
  'select public.cleanup_old_rooms();' -- Command to execute
);
