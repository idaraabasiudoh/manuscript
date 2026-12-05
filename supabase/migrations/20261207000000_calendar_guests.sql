-- Guests on calendar events, and seeing other people's calendars next to yours.
-- Guests are other Manuscript users added by @username; the event shows on their calendar (and in their feed),
-- read-only, and they can leave it. You can look at the calendars of people you work with (you share a project
-- or an event): you see their events as "Busy" blocks, with the details only for events you're also on.

create table public.calendar_event_guests (
  event_id uuid not null references public.calendar_events (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  added timestamptz not null default now(),
  primary key (event_id, user_id)
);
create index calendar_event_guests_user on public.calendar_event_guests (user_id);
alter table public.calendar_event_guests enable row level security;
revoke all on public.calendar_event_guests from anon, authenticated;

create or replace function public.event_json(e public.calendar_events) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', e.id, 'title', e.title, 'kind', e.kind, 'starts', e.starts, 'ends', e.ends, 'allDay', e.all_day,
    'timezone', e.timezone, 'location', e.location, 'notes', e.notes, 'projectId', e.project_id,
    'projectTitle', (select p.title from public.projects p where p.id = e.project_id),
    'created', e.created, 'updated', e.updated,
    'mine', e.owner = auth.uid(),
    'owner', (select pr.username from public.profiles pr where pr.id = e.owner),
    'guests', coalesce((
      select jsonb_agg(pr.username order by lower(pr.username))
      from public.calendar_event_guests g join public.profiles pr on pr.id = g.user_id
      where g.event_id = e.id and pr.username is not null
    ), '[]'::jsonb)
  )
$$;

-- Your events and the ones you're a guest on.
create or replace function public.list_events(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to use your calendar'; end if;
  return coalesce((
    select jsonb_agg(public.event_json(e) order by e.starts)
    from public.calendar_events e
    where (e.owner = auth.uid() or exists (select 1 from public.calendar_event_guests g where g.event_id = e.id and g.user_id = auth.uid()))
      and e.ends >= p_from and e.starts < p_to
  ), '[]'::jsonb);
end
$$;

-- The guest list when p_event has "guests" (usernames); owners only. Unknown usernames are an error.
create function public.set_event_guests(p_id uuid, p_guests jsonb) returns void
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
  insert into public.calendar_event_guests (event_id, user_id) select p_id, x from unnest(v_ids) x on conflict do nothing;
end
$$;

create or replace function public.save_event(p_id uuid, p_event jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_project text := nullif(p_event ->> 'projectId', '');
  v_row public.calendar_events;
begin
  if v_uid is null then raise exception 'Sign in to use your calendar'; end if;
  if v_project is not null and public.project_role(v_project) is null then raise exception 'You can''t link that project'; end if;
  if p_id is null then
    insert into public.calendar_events (owner, title, kind, starts, ends, all_day, timezone, location, notes, project_id)
    values (
      v_uid, trim(p_event ->> 'title'), coalesce(p_event ->> 'kind', 'other'), (p_event ->> 'starts')::timestamptz,
      (p_event ->> 'ends')::timestamptz, coalesce((p_event ->> 'allDay')::boolean, false), coalesce(p_event ->> 'timezone', 'UTC'),
      coalesce(p_event ->> 'location', ''), coalesce(p_event ->> 'notes', ''), v_project
    )
    returning * into v_row;
  else
    update public.calendar_events set
      title = trim(p_event ->> 'title'), kind = coalesce(p_event ->> 'kind', kind),
      starts = (p_event ->> 'starts')::timestamptz, ends = (p_event ->> 'ends')::timestamptz,
      all_day = coalesce((p_event ->> 'allDay')::boolean, all_day), timezone = coalesce(p_event ->> 'timezone', timezone),
      location = coalesce(p_event ->> 'location', ''), notes = coalesce(p_event ->> 'notes', ''), project_id = v_project,
      updated = now()
    where id = p_id and owner = v_uid
    returning * into v_row;
    if not found then raise exception 'That event is gone'; end if;
  end if;
  if p_event ? 'guests' then perform public.set_event_guests(v_row.id, p_event -> 'guests'); end if;
  return public.event_json(v_row);
end
$$;

-- A guest takes an event off their calendar.
create function public.leave_event(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to use your calendar'; end if;
  delete from public.calendar_event_guests where event_id = p_id and user_id = auth.uid();
end
$$;

-- People you work with: you share a project (owner or member) or an event. Usernames only.
create function public.calendar_connections() returns setof uuid
language sql stable security definer set search_path = '' as $$
  with my_projects as (
    select id from public.projects where owner = auth.uid()
    union select project_id from public.project_members where user_id = auth.uid()
  ), my_events as (
    select id from public.calendar_events where owner = auth.uid()
    union select event_id from public.calendar_event_guests where user_id = auth.uid()
  )
  select x from (
    select owner as x from public.projects where id in (select id from my_projects)
    union select user_id from public.project_members where project_id in (select id from my_projects)
    union select owner from public.calendar_events where id in (select id from my_events)
    union select user_id from public.calendar_event_guests where event_id in (select id from my_events)
  ) c where x is distinct from auth.uid()
$$;

create function public.calendar_people() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to use your calendar'; end if;
  return coalesce((
    select jsonb_agg(pr.username order by lower(pr.username))
    from public.profiles pr where pr.id in (select public.calendar_connections()) and pr.username is not null
  ), '[]'::jsonb);
end
$$;

-- Other people's calendars in a range: one entry per event with the person's username. Details only when
-- you're the owner or a guest of that event; otherwise just "Busy" and the times.
create function public.list_people_events(p_usernames text[], p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Sign in to use your calendar'; end if;
  if coalesce(array_length(p_usernames, 1), 0) > 20 then raise exception 'Up to 20 people at a time'; end if;
  if p_to - p_from > interval '400 days' then raise exception 'That range is too long'; end if;
  return coalesce((
    select jsonb_agg(x order by x ->> 'starts')
    from (
      select case when e.owner = v_uid or exists (select 1 from public.calendar_event_guests g2 where g2.event_id = e.id and g2.user_id = v_uid)
          then public.event_json(e) || jsonb_build_object('person', pr.username)
          else jsonb_build_object('id', e.id, 'title', 'Busy', 'kind', 'other', 'starts', e.starts, 'ends', e.ends, 'allDay', e.all_day,
            'timezone', e.timezone, 'location', '', 'notes', '', 'projectId', null, 'busy', true, 'mine', false, 'guests', '[]'::jsonb,
            'person', pr.username)
        end as x
      from public.profiles pr
      join public.calendar_events e on e.ends >= p_from and e.starts < p_to and (
        e.owner = pr.id or exists (select 1 from public.calendar_event_guests g where g.event_id = e.id and g.user_id = pr.id))
      where lower(pr.username) in (select lower(ltrim(u, '@')) from unnest(p_usernames) u)
        and pr.id in (select public.calendar_connections())
    ) s
  ), '[]'::jsonb);
end
$$;

revoke execute on function public.set_event_guests(uuid, jsonb), public.leave_event(uuid), public.calendar_connections(),
  public.calendar_people(), public.list_people_events(text[], timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.leave_event(uuid), public.calendar_people(), public.list_people_events(text[], timestamptz, timestamptz)
  to authenticated;
