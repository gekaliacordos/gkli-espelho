create function espelho_privado.keila_safira_base(unidade text)
returns jsonb language sql stable security definer set search_path = '' as $$
  with espelho as (
    select captado_em, dados from public.captacoes_com_conferencias
    where codigo_condominio = '63004' and administradora_chave = 'lello'
    order by captado_em desc, id desc limit 1
  )
  select jsonb_build_object(
    'captadoEm', e.captado_em,
    'cotas', coalesce((select jsonb_agg(c) from jsonb_array_elements(e.dados->'cotas') c where c->>'unidade' = $1), '[]'::jsonb),
    'revisao', exists (
      select 1 from jsonb_array_elements(coalesce(e.dados->'acordos', '[]'::jsonb)) a
      where a->>'unidade' = $1
    ) or exists (
      select 1 from jsonb_array_elements(coalesce(e.dados->'cotasConciliacaoPendente', '[]'::jsonb) ||
        coalesce(e.dados->'cotasEmAcordoNoRelatorio', '[]'::jsonb)) p where p->>'unidade' = $1
    )
  )
  from espelho e
  where (e.dados->'unidades') ? $1
    and exists (select 1 from espelho_privado.keila_safira_contatos c where c.unidade = $1)
$$;
revoke all on function espelho_privado.keila_safira_base(text) from public, anon, authenticated;
grant execute on function espelho_privado.keila_safira_base(text) to keila_safira_worker;
