begin;

create table if not exists espelho_privado.acordos_judiciais (
  administradora_chave text not null check (btrim(administradora_chave) <> ''),
  codigo_condominio text not null check (btrim(codigo_condominio) <> ''),
  unidade text not null check (btrim(unidade) <> ''),
  numero text not null check (btrim(numero) <> ''),
  marcado_em timestamptz not null default now(),
  primary key (administradora_chave, codigo_condominio, unidade, numero)
);

alter table espelho_privado.acordos_judiciais enable row level security;
revoke all on espelho_privado.acordos_judiciais from public, anon, authenticated;
grant select on espelho_privado.acordos_judiciais to authenticated;
drop policy if exists ler_acordos_judiciais on espelho_privado.acordos_judiciais;
create policy ler_acordos_judiciais on espelho_privado.acordos_judiciais
  for select to authenticated using (
    exists (
      select 1 from public.captacoes c
      where c.administradora_chave = acordos_judiciais.administradora_chave
        and c.codigo_condominio = acordos_judiciais.codigo_condominio
    )
  );

create or replace function espelho_privado.aplicar_marcacoes_judiciais(
  administradora text, codigo text, dados jsonb
) returns jsonb language sql stable security invoker set search_path = '' as $func$
  with marcas as materialized (
    select a.unidade, a.numero
    from espelho_privado.acordos_judiciais a
    where a.administradora_chave = $1 and a.codigo_condominio = $2
  ), acordos as (
    select case when jsonb_typeof($3->'acordos') = 'array' then jsonb_set($3, '{acordos}', (
      select coalesce(jsonb_agg(
        case when m.numero is not null then a.item || '{"judicial":true}'::jsonb else a.item end
        order by a.ordem
      ), '[]'::jsonb)
      from jsonb_array_elements($3->'acordos') with ordinality as a(item, ordem)
      left join marcas m on m.unidade = a.item->>'unidade' and m.numero = a.item->>'numero'
    ), false) else $3 end as dados
    where exists (select 1 from marcas)
  )
  select coalesce((
    select case when jsonb_typeof(a.dados#>'{conferenciaManager,fichas}') = 'array' then
      jsonb_set(a.dados, '{conferenciaManager,fichas}', (
        select coalesce(jsonb_agg(
          case when m.numero is not null then f.item || '{"judicial":true}'::jsonb else f.item end
          order by f.ordem
        ), '[]'::jsonb)
        from jsonb_array_elements(a.dados#>'{conferenciaManager,fichas}') with ordinality as f(item, ordem)
        left join marcas m on m.unidade = f.item->>'unidade' and m.numero = f.item->>'numero'
      ), false)
    else a.dados end
    from acordos a
  ), $3);
$func$;

revoke all on function espelho_privado.aplicar_marcacoes_judiciais(text,text,jsonb) from public, anon, authenticated;
grant execute on function espelho_privado.aplicar_marcacoes_judiciais(text,text,jsonb) to authenticated;

create or replace view public.captacoes_com_conferencias
  with (security_invoker = true) as
select c.id, c.codigo_condominio, c.condominio, c.administradora, c.administradora_chave, c.captado_em,
  espelho_privado.aplicar_marcacoes_judiciais(c.administradora_chave, c.codigo_condominio,
    case
      when c.administradora_chave = 'manager' and jsonb_typeof(c.dados->'acordos') = 'array'
        then espelho_privado.aplicar_conferencia_manager(c.codigo_condominio, c.captado_em, c.dados)
      when c.administradora_chave = 'habitacional' and jsonb_typeof(c.dados->'acordos') = 'array'
        then espelho_privado.aplicar_conferencia_habitacional(c.codigo_condominio, c.captado_em, c.dados)
      when c.administradora_chave in ('atipass', 'villagua') and jsonb_typeof(c.dados->'acordos') = 'array'
        then espelho_privado.aplicar_conferencia_webware(c.codigo_condominio, c.captado_em, c.dados)
      else c.dados
    end
  ) as dados
from public.captacoes_com_acordos c;

revoke all on public.captacoes_com_conferencias from public, anon, authenticated;
grant select on public.captacoes_com_conferencias to authenticated;
notify pgrst, 'reload schema';

commit;
