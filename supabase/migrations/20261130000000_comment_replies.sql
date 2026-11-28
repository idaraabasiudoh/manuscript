-- Replies: a comment with parent_id is a reply in that comment's thread (same block and version).
-- Replies by Manu AI (by_manu) are added by the editor who mentioned it.

alter table public.comments add column parent_id uuid references public.comments (id) on delete cascade;
create index comments_parent on public.comments (parent_id);

create or replace function public.comment_json(c public.comments) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'blockId', c.block_id, 'branchId', c.branch_id, 'parentId', c.parent_id, 'quote', c.quote, 'line', c.line, 'body', c.body,
    'prefix', c.quote_prefix, 'suffix', c.quote_suffix,
    'resolved', c.resolved, 'created', c.created, 'mine', c.author = auth.uid(), 'manu', c.by_manu,
    'authorName', case when c.by_manu then 'Manu AI'
      else coalesce((select p.username from public.profiles p where p.id = c.author), 'Someone') end
  )
$$;

create function public.add_reply(p_parent uuid, p_body text, p_manu boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_parent public.comments;
  v_row public.comments;
begin
  if auth.uid() is null then raise exception 'Sign in to reply'; end if;
  select * into v_parent from public.comments where id = p_parent;
  if not found then raise exception 'Comment not found'; end if;
  if v_parent.parent_id is not null then raise exception 'Reply to the first comment in the thread'; end if;
  perform public.require_role(v_parent.project_id, case when coalesce(p_manu, false) then 'editor' else 'viewer' end);
  if coalesce(trim(p_body), '') = '' then raise exception 'Write a reply first'; end if;
  insert into public.comments (project_id, block_id, branch_id, parent_id, author, body, by_manu)
  values (v_parent.project_id, v_parent.block_id, v_parent.branch_id, v_parent.id, auth.uid(), left(trim(p_body), 5000), coalesce(p_manu, false))
  returning * into v_row;
  return public.comment_json(v_row);
end
$$;

revoke execute on function public.add_reply(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.add_reply(uuid, text, boolean) to anon, authenticated;
