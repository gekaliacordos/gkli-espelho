create or replace function public.ranking_genske(public.condominios)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and (espelho_privado.admin() or ($1).id in (
      select espelho_privado.condominios_permitidos(array['relatorios'])
    ))
    and exists (
      select 1 from public.espelho_carteiras_condominios cc
      join public.espelho_carteiras c on c.id = cc.carteira_id
      where cc.condominio_id = ($1).id and c.nome in ('Genske Advogados', 'Escritório Genske Adv')
    );
$$;
revoke all on function public.ranking_genske(public.condominios) from public,anon,authenticated;
grant execute on function public.ranking_genske(public.condominios) to authenticated;
notify pgrst,'reload schema';
