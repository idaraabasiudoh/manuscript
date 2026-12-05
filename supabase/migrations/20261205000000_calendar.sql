-- Calendar: each person's own schedule of script deadlines, shoots, meetings and anything else, optionally tied
-- to a project. Times are stored as instants (timestamptz) and shown in the viewer's timezone; all-day events keep
-- their calendar dates. A private feed link (token) lets Apple Calendar and Google Calendar subscribe to it.
-- "calendar" becomes a reserved project name for the page.

create table public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users (id) on delete cascade,
  title text not null check (length(title) between 1 and 200),
  kind text not null default 'other' check (kind in ('script', 'shoot', 'meeting', 'deadline', 'other')),
  starts timestamptz not null,
  ends timestamptz not null,
  all_day boolean not null default false,
  timezone text not null default 'UTC' check (length(timezone) <= 64),
  location text not null default '' check (length(location) <= 300),
  notes text not null default '' check (length(notes) <= 5000),
  project_id text references public.projects (id) on delete set null,
  created timestamptz not null default now(),
  updated timestamptz not null default now(),
  check (ends >= starts)
);
create index calendar_events_owner on public.calendar_events (owner, starts);
alter table public.calendar_events enable row level security;
revoke all on public.calendar_events from anon, authenticated;

create table public.calendar_feeds (
  user_id uuid primary key references auth.users (id) on delete cascade,
  token text not null unique,
  created timestamptz not null default now()
);
alter table public.calendar_feeds enable row level security;
revoke all on public.calendar_feeds from anon, authenticated;

create function public.event_json(e public.calendar_events) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', e.id, 'title', e.title, 'kind', e.kind, 'starts', e.starts, 'ends', e.ends, 'allDay', e.all_day,
    'timezone', e.timezone, 'location', e.location, 'notes', e.notes, 'projectId', e.project_id,
    'projectTitle', (select p.title from public.projects p where p.id = e.project_id),
    'created', e.created, 'updated', e.updated
  )
$$;

create function public.list_events(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to use your calendar'; end if;
  return coalesce((
    select jsonb_agg(public.event_json(e) order by e.starts)
    from public.calendar_events e
    where e.owner = auth.uid() and e.ends >= p_from and e.starts < p_to
  ), '[]'::jsonb);
end
$$;

-- Creates (p_id null) or updates one of your events.
create function public.save_event(p_id uuid, p_event jsonb) returns jsonb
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
  return public.event_json(v_row);
end
$$;

create function public.delete_event(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to use your calendar'; end if;
  delete from public.calendar_events where id = p_id and owner = auth.uid();
end
$$;

-- Your private feed token (made on first use). p_reset makes a new one, so old subscriptions stop working.
create function public.calendar_feed_token(p_reset boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_token text;
begin
  if v_uid is null then raise exception 'Sign in to use your calendar'; end if;
  if p_reset then delete from public.calendar_feeds where user_id = v_uid; end if;
  select token into v_token from public.calendar_feeds where user_id = v_uid;
  if v_token is null then
    v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    insert into public.calendar_feeds (user_id, token) values (v_uid, v_token);
  end if;
  return v_token;
end
$$;

revoke execute on function public.event_json(public.calendar_events), public.list_events(timestamptz, timestamptz),
  public.save_event(uuid, jsonb), public.delete_event(uuid), public.calendar_feed_token(boolean)
  from public, anon, authenticated;
grant execute on function public.list_events(timestamptz, timestamptz), public.save_event(uuid, jsonb),
  public.delete_event(uuid), public.calendar_feed_token(boolean)
  to authenticated;

create or replace function public.open_project(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
begin
  if p_id !~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$' then raise exception 'Invalid project name'; end if;
  if p_id in ('settings', 'login', 'signup', 'auth', 'account', 'admin', 'api', 'new', 'home', 'projects', 'calendar') then
    return jsonb_build_object('status', 'reserved');
  end if;

  if not exists (select 1 from public.projects where id = p_id) then
    if v_uid is null then return jsonb_build_object('status', 'sign-in-to-create'); end if;
    insert into public.projects (id, owner, access) values (p_id, v_uid, 'restricted') on conflict (id) do nothing;
    if found then
      insert into public.project_visits (user_id, project_id) values (v_uid, p_id);
      return public.project_json(p_id) || jsonb_build_object('status', 'ok', 'role', 'owner', 'isNew', true);
    end if;
  end if;

  v_role := public.project_role(p_id);
  if v_role is null then
    return jsonb_build_object('status', 'denied', 'signedIn', v_uid is not null);
  end if;
  if v_uid is not null then
    insert into public.project_visits (user_id, project_id) values (v_uid, p_id)
    on conflict (user_id, project_id) do update set opened = now();
  end if;
  return public.project_json(p_id) || jsonb_build_object('status', 'ok', 'role', v_role, 'isNew', false);
end
$$;
