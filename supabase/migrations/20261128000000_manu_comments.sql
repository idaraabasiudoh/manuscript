-- Comments written by Manu AI. They're added by the writer who accepted them (so that writer can delete
-- them like their own), but are flagged and shown under the name "Manu AI".

alter table public.comments add column by_manu boolean not null default false;

create or replace function public.comment_json(c public.comments) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'blockId', c.block_id, 'branchId', c.branch_id, 'quote', c.quote, 'line', c.line, 'body', c.body,
    'resolved', c.resolved, 'created', c.created, 'mine', c.author = auth.uid(), 'manu', c.by_manu,
    'authorName', case when c.by_manu then 'Manu AI'
      else coalesce((select p.username from public.profiles p where p.id = c.author), 'Someone') end
  )
$$;

create function public.add_manu_comment(p_block uuid, p_branch uuid, p_body text, p_quote text, p_line integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_project text;
  v_comment jsonb;
begin
  select project_id into v_project from public.blocks where id = p_block;
  if v_project is null then raise exception 'Block not found'; end if;
  perform public.require_role(v_project, 'editor');
  v_comment := public.add_branch_comment(p_block, p_branch, p_body, p_quote, p_line);
  update public.comments set by_manu = true where id = (v_comment ->> 'id')::uuid;
  return v_comment || jsonb_build_object('manu', true, 'authorName', 'Manu AI');
end
$$;

revoke execute on function public.add_manu_comment(uuid, uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.add_manu_comment(uuid, uuid, text, text, integer) to authenticated;
