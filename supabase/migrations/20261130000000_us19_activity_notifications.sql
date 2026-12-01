begin;

create or replace function public.create_connection_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  recipient uuid;
  actor uuid;
  event_type public.notification_type_enum;
  event_title text;
  event_body text;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending' then return new; end if;
    recipient := new.receiver_id;
    actor := new.requester_id;
    event_type := 'connection_request';
    event_title := 'New connection request';
    event_body := 'You received a new study connection request.';
  elsif tg_op = 'UPDATE' and new.status is distinct from old.status then
    if new.status = 'accepted' then
      recipient := new.requester_id;
      actor := new.receiver_id;
      event_type := 'connection_accepted';
      event_title := 'Request accepted';
      event_body := 'Your study connection request was accepted.';
    elsif new.status = 'rejected' then
      recipient := new.requester_id;
      actor := new.receiver_id;
      event_type := 'connection_rejected';
      event_title := 'Request rejected';
      event_body := 'Your study connection request was rejected.';
    elsif new.status = 'cancelled' then
      recipient := new.receiver_id;
      actor := new.requester_id;
      event_type := 'system';
      event_title := 'Request cancelled';
      event_body := 'A study connection request was cancelled.';
    else
      return new;
    end if;
  else
    return new;
  end if;

  insert into public.notifications
    (user_id, title, body, metadata, type)
  values (
    recipient,
    event_title,
    event_body,
    jsonb_build_object(
      'connection_id', new.id,
      'actor_id', actor,
      'event', case
        when new.status = 'cancelled' then 'connection_cancelled'
        else event_type::text
      end
    ),
    event_type
  );

  return new;
end;
$$;

revoke all on function public.create_connection_notification()
from public, anon, authenticated;

commit;
