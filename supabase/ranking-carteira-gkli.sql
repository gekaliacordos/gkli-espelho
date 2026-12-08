update public.espelho_carteiras set nome='GKLI'
where id='e1f6e3ac-1098-4b30-9e0f-af4c47b351a3' and nome='GEKALI';

create function public.ranking_gkli(public.condominios)
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null
    and (espelho_privado.admin() or ($1).id in (
      select espelho_privado.condominios_permitidos(array['relatorios'])
    ))
    and exists (
      select 1 from public.espelho_carteiras_condominios cc
      join public.espelho_carteiras c on c.id=cc.carteira_id
      where cc.condominio_id=($1).id and c.nome='GKLI'
    );
$$;
revoke all on function public.ranking_gkli(public.condominios) from public,anon,authenticated;
grant execute on function public.ranking_gkli(public.condominios) to authenticated;
notify pgrst,'reload schema';
