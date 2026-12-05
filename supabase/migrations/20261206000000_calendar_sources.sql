-- Other calendars shown (read-only) on your Manuscript calendar: a Google "secret address in iCal format",
-- an iCloud public calendar link, or any .ics link. The link is a secret, so only its owner can see it,
-- and it's only fetched by the calendar-import function, never by the browser.

create table public.calendar_sources (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  url text not null check (url ~ '^https://' and length(url) <= 2000),
  color text not null default '#0b8043' check (color ~ '^#[0-9a-fA-F]{6}$'),
  created timestamptz not null default now()
);
create index calendar_sources_owner on public.calendar_sources (owner, created);
alter table public.calendar_sources enable row level security;
revoke all on public.calendar_sources from anon, authenticated;

create function public.source_json(s public.calendar_sources) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'name', s.name, 'url', s.url, 'color', s.color, 'created', s.created)
$$;

create function public.list_calendar_sources() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to use your calendar'; end if;
  return coalesce((select jsonb_agg(public.source_json(s) order by s.created) from public.calendar_sources s where s.owner = auth.uid()), '[]'::jsonb);
end
$$;

create function public.add_calendar_source(p_name text, p_url text, p_color text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_url text := regexp_replace(trim(p_url), '^webcals?://', 'https://', 'i');
  v_row public.calendar_sources;
begin
  if auth.uid() is null then raise exception 'Sign in to use your calendar'; end if;
  if v_url !~* '^https://[^/\s]+\.[^/\s]+' then raise exception 'Paste a calendar link that starts with https:// or webcal://'; end if;
  if (select count(*) from public.calendar_sources where owner = auth.uid()) >= 10 then raise exception 'You can show up to 10 other calendars'; end if;
  insert into public.calendar_sources (owner, name, url, color)
  values (auth.uid(), left(coalesce(nullif(trim(p_name), ''), 'Calendar'), 80), v_url, coalesce(p_color, '#0b8043'))
  returning * into v_row;
  return public.source_json(v_row);
end
$$;

create function public.update_calendar_source(p_id uuid, p_name text, p_color text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.calendar_sources;
begin
  update public.calendar_sources
  set name = left(coalesce(nullif(trim(p_name), ''), name), 80), color = coalesce(p_color, color)
  where id = p_id and owner = auth.uid()
  returning * into v_row;
  if not found then raise exception 'That calendar is gone'; end if;
  return public.source_json(v_row);
end
$$;

create function public.delete_calendar_source(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.calendar_sources where id = p_id and owner = auth.uid();
end
$$;

revoke execute on function public.source_json(public.calendar_sources), public.list_calendar_sources(),
  public.add_calendar_source(text, text, text), public.update_calendar_source(uuid, text, text), public.delete_calendar_source(uuid)
  from public, anon, authenticated;
grant execute on function public.list_calendar_sources(), public.add_calendar_source(text, text, text),
  public.update_calendar_source(uuid, text, text), public.delete_calendar_source(uuid)
  to authenticated;
