-- PostBus mobile app: a phone gets order alerts only while its own sign-in lasts.
--
-- Alerts show customer names, so a phone whose sign-in was ended from elsewhere (a new password, for
-- example) must stop getting them even though the app never ran to say so. Removing the sign-in
-- removes the phone; the app adds it again at the next sign-in.
-- A phone registered before this has no session_id until the app is next opened, and keeps its alerts.

set local lock_timeout = '3s';

alter table public.mobile_devices
  add column if not exists session_id uuid references auth.sessions(id) on delete cascade;

create index if not exists mobile_devices_session_idx on public.mobile_devices (session_id);

-- Phones whose owner is already signed out everywhere.
delete from public.mobile_devices d
where d.session_id is null
  and not exists (select 1 from auth.sessions s where s.user_id = d.user_id);
