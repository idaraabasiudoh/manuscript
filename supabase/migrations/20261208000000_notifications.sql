-- In-app notifications (for now: "you were added to an event"), and finding people by username.

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  actor uuid references auth.users (id) on delete set null,
  kind text not null check (kind in ('event_guest')),
  event_id uuid references public.calendar_events (id) on delete cascade,
  created timestamptz not null default now(),
  read boolean not null default false
);
create index notifications_user on public.notifications (user_id, created desc);
alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated;

-- Same as before, and newly added guests get a notification.
create or replace function public.set_event_guests(p_id uuid, p_guests jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_ids uuid[];
  v_missing text;
begin
  if not exists (select 1 from public.calendar_events where id = p_id and owner = auth.uid()) then raise exception 'That event is gone'; end if;
  if jsonb_typeof(p_guests) <> 'array' or jsonb_array_length(p_guests) > 50 then raise exception 'Up to 50 guests'; end if;
  select u into v_missing from jsonb_array_elements_text(p_guests) u
  where not exists (select 1 from public.profiles pr where lower(pr.username) = lower(ltrim(trim(u), '@'))) limit 1;
  if v_missing is not null then raise exception 'No Manuscript account is called @%', ltrim(trim(v_missing), '@'); end if;
  select coalesce(array_agg(distinct pr.id), '{}') into v_ids from public.profiles pr
  where lower(pr.username) in (select lower(ltrim(trim(u), '@')) from jsonb_array_elements_text(p_guests) u) and pr.id <> auth.uid();
  delete from public.calendar_event_guests where event_id = p_id and not (user_id = any (v_ids));
  with added as (
    insert into public.calendar_event_guests (event_id, user_id) select p_id, x from unnest(v_ids) x
    on conflict do nothing returning user_id
  )
  insert into public.notifications (user_id, actor, kind, event_id) select user_id, auth.uid(), 'event_guest', p_id from added;
end
$$;

-- Your latest notifications, with what's needed to show them.
create function public.list_notifications() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', n.id, 'kind', n.kind, 'created', n.created, 'read', n.read,
      'actor', (select pr.username from public.profiles pr where pr.id = n.actor),
      'event', (select jsonb_build_object('id', e.id, 'title', e.title, 'starts', e.starts, 'allDay', e.all_day) from public.calendar_events e where e.id = n.event_id)
    ) order by n.created desc)
    from (
      select * from public.notifications n
      where n.user_id = auth.uid()
        -- Only while you're still on the event.
        and exists (select 1 from public.calendar_event_guests g where g.event_id = n.event_id and g.user_id = auth.uid())
      order by n.created desc limit 30
    ) n
  ), '[]'::jsonb);
end
$$;

create function public.mark_notifications_read() returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.notifications set read = true where user_id = auth.uid() and not read;
end
$$;

-- Usernames that match what you typed (at least 2 characters), people you work with first.
create function public.search_users(p_query text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := lower(ltrim(trim(coalesce(p_query, '')), '@'));
begin
  if auth.uid() is null or length(v_q) < 2 then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(username) from (
      select pr.username from public.profiles pr
      where pr.username is not null and pr.id <> auth.uid() and lower(pr.username) like '%' || replace(replace(v_q, '%', ''), '_', '\_') || '%'
      order by (pr.id in (select public.calendar_connections())) desc, (lower(pr.username) like v_q || '%') desc, length(pr.username), pr.username
      limit 8
    ) s
  ), '[]'::jsonb);
end
$$;

revoke execute on function public.list_notifications(), public.mark_notifications_read(), public.search_users(text) from public, anon, authenticated;
grant execute on function public.list_notifications(), public.mark_notifications_read(), public.search_users(text) to authenticated;
