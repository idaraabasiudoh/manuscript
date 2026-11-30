-- Moodboard: a project's reference pictures and videos (shots, compositions, looks), separate from its pages.
-- Each item is a file in the project-files bucket (<project>/<uuid>-<name>) with its own id, so it has its own
-- link (/<project>/board/<id>) and Manu AI can look at it.
-- Chat attachments use the same bucket; they also need video formats phones record (MOV, WebM) and HEIC photos.

update storage.buckets
set allowed_mime_types = array[
  'application/pdf', 'video/mp4', 'video/quicktime', 'video/webm',
  'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm',
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/heic', 'image/heif'
]
where id = 'project-files';

create table public.board_items (
  id uuid primary key default gen_random_uuid(),
  project_id text not null references public.projects (id) on delete cascade,
  path text not null check (length(path) <= 300),
  name text not null default '' check (length(name) <= 200),
  mime text not null check (mime like 'image/%' or mime like 'video/%'),
  size bigint not null default 0,
  width integer,
  height integer,
  duration real,
  caption text not null default '' check (length(caption) <= 2000),
  position double precision not null default 0,
  author uuid references auth.users (id) on delete set null,
  created timestamptz not null default now()
);
create index board_items_project on public.board_items (project_id, position);
alter table public.board_items enable row level security;
revoke all on public.board_items from anon, authenticated;

create function public.board_item_json(i public.board_items) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', i.id, 'path', i.path, 'name', i.name, 'mime', i.mime, 'size', i.size, 'width', i.width, 'height', i.height,
    'duration', i.duration, 'caption', i.caption, 'position', i.position, 'created', i.created,
    'authorName', coalesce((select p.username from public.profiles p where p.id = i.author), 'Someone')
  )
$$;

create function public.list_board(p_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_role(p_id, 'viewer');
  return coalesce((select jsonb_agg(public.board_item_json(i) order by i.position, i.created) from public.board_items i where i.project_id = p_id), '[]'::jsonb);
end
$$;

create function public.add_board_item(
  p_project text, p_path text, p_name text, p_mime text, p_size bigint, p_width integer, p_height integer, p_duration real
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_item public.board_items;
begin
  perform public.require_role(p_project, 'editor');
  if split_part(p_path, '/', 1) <> p_project then raise exception 'That file belongs to another project'; end if;
  insert into public.board_items (project_id, path, name, mime, size, width, height, duration, position, author)
  values (
    p_project, p_path, left(coalesce(p_name, ''), 200), p_mime, coalesce(p_size, 0), p_width, p_height, p_duration,
    coalesce((select min(position) from public.board_items where project_id = p_project), 1) - 1, auth.uid()
  )
  returning * into v_item;
  update public.projects set updated = now() where id = p_project;
  return public.board_item_json(v_item);
end
$$;

create function public.update_board_item(p_id uuid, p_caption text, p_position double precision) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_item public.board_items;
begin
  select * into v_item from public.board_items where id = p_id;
  if not found then raise exception 'That picture is gone'; end if;
  perform public.require_role(v_item.project_id, 'editor');
  update public.board_items
  set caption = coalesce(left(p_caption, 2000), caption), position = coalesce(p_position, position)
  where id = p_id
  returning * into v_item;
  return public.board_item_json(v_item);
end
$$;

-- Removes the item. The file itself is cleaned up with the project (the bucket is only writable by the service role).
create function public.delete_board_item(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_project text;
begin
  select project_id into v_project from public.board_items where id = p_id;
  if v_project is null then return; end if;
  perform public.require_role(v_project, 'editor');
  delete from public.board_items where id = p_id;
end
$$;

revoke execute on function public.board_item_json(public.board_items), public.list_board(text),
  public.add_board_item(text, text, text, text, bigint, integer, integer, real),
  public.update_board_item(uuid, text, double precision), public.delete_board_item(uuid)
  from public, anon, authenticated;
grant execute on function public.list_board(text), public.add_board_item(text, text, text, text, bigint, integer, integer, real),
  public.update_board_item(uuid, text, double precision), public.delete_board_item(uuid)
  to anon, authenticated;
