-- Who can be @-mentioned in a project's comments: the owner, members and anyone who has commented
-- (usernames only, never emails), minus the caller. Anyone who can view the project can ask.

create function public.project_people(p_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_role(p_id, 'viewer');
  return coalesce((
    select jsonb_agg(jsonb_build_object('username', u.username) order by lower(u.username))
    from (
      select distinct pr.username from public.profiles pr
      where pr.username is not null and pr.id is distinct from auth.uid() and (
        pr.id = (select owner from public.projects where id = p_id)
        or pr.id in (select user_id from public.project_members where project_id = p_id)
        or pr.id in (select author from public.comments where project_id = p_id and not by_manu)
      )
    ) u
  ), '[]'::jsonb);
end
$$;
revoke execute on function public.project_people(text) from public, anon, authenticated;
grant execute on function public.project_people(text) to anon, authenticated;
