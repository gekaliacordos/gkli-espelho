begin;

create table if not exists espelho_privado.unidades_judiciais (
  administradora_chave text not null,
  codigo_condominio text not null,
  unidade text not null,
  marcado_em timestamptz not null default now(),
  primary key (administradora_chave, codigo_condominio, unidade)
);

alter table espelho_privado.unidades_judiciais
  add column if not exists origem text check (origem in ('outro_escritorio'));
alter table espelho_privado.unidades_judiciais enable row level security;
revoke all on espelho_privado.unidades_judiciais from public, anon, authenticated;
grant select on espelho_privado.unidades_judiciais to authenticated;

do $politica$
begin
  if not exists (select 1 from pg_policies where schemaname = 'espelho_privado'
    and tablename = 'unidades_judiciais' and policyname = 'ler_unidades_judiciais') then
    create policy ler_unidades_judiciais on espelho_privado.unidades_judiciais
      for select to authenticated using (
        exists (
          select 1 from public.captacoes c
          where c.administradora_chave = unidades_judiciais.administradora_chave
            and c.codigo_condominio = unidades_judiciais.codigo_condominio
        )
      );
  end if;
end;
$politica$;

create or replace function espelho_privado.aplicar_marcacoes_judiciais_da_captacao(text, text, jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $func$
  with marcas as materialized (
    select u.unidade, u.origem
    from espelho_privado.unidades_judiciais u
    where u.administradora_chave = $1 and u.codigo_condominio = $2
  ), base as materialized (
    select espelho_privado.aplicar_marcacoes_judiciais($1, $2, $3) as dados
  )
  select base.dados || jsonb_build_object(
    'unidadesJudiciais', coalesce((select jsonb_agg(unidade order by unidade) from marcas), '[]'::jsonb),
    'unidadesJudiciaisOrigem', coalesce((select jsonb_object_agg(unidade, origem)
      from marcas where origem is not null), '{}'::jsonb)
  ) || case when exists (select 1 from marcas) then (
    select coalesce(jsonb_object_agg(campo, cotas), '{}'::jsonb)
    from (
      select campo, jsonb_agg(
        case when m.unidade is null then c.item else c.item || '{"judicial":true}'::jsonb end
        order by c.ordem
      ) as cotas
      from (values ('cotas'), ('cotasEmAcordoNoRelatorio')) v(campo)
      cross join lateral jsonb_array_elements(case when jsonb_typeof(base.dados->campo) = 'array'
        then base.dados->campo else '[]'::jsonb end) with ordinality c(item, ordem)
      left join marcas m on m.unidade = c.item->>'unidade'
      group by campo
    ) r
  ) else '{}'::jsonb end
  from base;
$func$;

revoke all on function espelho_privado.aplicar_marcacoes_judiciais_da_captacao(text,text,jsonb) from public, anon, authenticated;
grant execute on function espelho_privado.aplicar_marcacoes_judiciais_da_captacao(text,text,jsonb) to authenticated;

commit;
