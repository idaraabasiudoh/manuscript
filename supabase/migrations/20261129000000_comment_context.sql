-- Where a commented passage is: the text just before and after it when it was selected, so a quote
-- that appears more than once in a block attaches to the right copy.

alter table public.comments
  add column quote_prefix text not null default '' check (length(quote_prefix) <= 200),
  add column quote_suffix text not null default '' check (length(quote_suffix) <= 200);

create or replace function public.comment_json(c public.comments) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'blockId', c.block_id, 'branchId', c.branch_id, 'quote', c.quote, 'line', c.line, 'body', c.body,
    'prefix', c.quote_prefix, 'suffix', c.quote_suffix,
    'resolved', c.resolved, 'created', c.created, 'mine', c.author = auth.uid(), 'manu', c.by_manu,
    'authorName', case when c.by_manu then 'Manu AI'
      else coalesce((select p.username from public.profiles p where p.id = c.author), 'Someone') end
  )
$$;

-- One entry point for new comments: Main or a branch, with the passage's context; p_manu marks a
-- comment written by Manu AI (editors only).
create function public.add_comment_at(
  p_block uuid, p_branch uuid, p_body text, p_quote text, p_line integer, p_prefix text, p_suffix text, p_manu boolean
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_project text;
  v_comment jsonb;
  v_row public.comments;
begin
  select project_id into v_project from public.blocks where id = p_block;
  if v_project is null then raise exception 'Block not found'; end if;
  if coalesce(p_manu, false) then perform public.require_role(v_project, 'editor'); end if;
  v_comment := public.add_branch_comment(p_block, p_branch, p_body, p_quote, p_line);
  update public.comments set
    quote_prefix = left(coalesce(p_prefix, ''), 200),
    quote_suffix = left(coalesce(p_suffix, ''), 200),
    by_manu = coalesce(p_manu, false)
  where id = (v_comment ->> 'id')::uuid
  returning * into v_row;
  return public.comment_json(v_row);
end
$$;

revoke execute on function public.add_comment_at(uuid, uuid, text, text, integer, text, text, boolean) from public, anon, authenticated;
grant execute on function public.add_comment_at(uuid, uuid, text, text, integer, text, text, boolean) to anon, authenticated;
