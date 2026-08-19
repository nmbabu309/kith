-- Enable the pg_cron extension if it's not already enabled
create extension if not exists pg_cron;

-- Create a function to clean up old rooms
create or replace function public.cleanup_old_rooms()
returns void
language plpgsql
security definer
as $$
begin
  -- Delete rooms that are older than 24 hours
  -- Note: The participants table has 'on delete cascade', 
  -- so all participants belonging to these rooms will also be automatically deleted.
  delete from public.rooms
  where created_at < now() - interval '24 hours';
end;
$$;

-- Schedule the cleanup job to run every hour
-- If a job with this name exists, unschedule it first to avoid duplicates
select cron.unschedule('cleanup-old-rooms-job');
select cron.schedule(
  'cleanup-old-rooms-job', -- Job name
  '0 * * * *',             -- Cron expression (Runs at minute 0 of every hour)
  'select public.cleanup_old_rooms();' -- Command to execute
);
