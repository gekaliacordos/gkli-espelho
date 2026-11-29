begin;

create table espelho_privado.safira_acordos_conciliacao (
  legado_id uuid primary key,
  unidade text not null check (unidade ~ '^[0-9]{6}$'),
  numero text unique check (numero ~ '^[0-9]+$'),
  conferido_em timestamptz not null,
  evidencia jsonb,
  pendencia jsonb,
  check ((numero is not null and evidencia is not null and pendencia is null)
     or (numero is null and evidencia is null and pendencia is not null))
);
alter table espelho_privado.safira_acordos_conciliacao enable row level security;
revoke all on espelho_privado.safira_acordos_conciliacao from public, anon, authenticated;
grant select on espelho_privado.safira_acordos_conciliacao to authenticated;
create policy ler_conciliacao_safira on espelho_privado.safira_acordos_conciliacao for select to authenticated
  using ((select espelho_privado.admin()) or espelho_privado.condominio_da_captacao('Lello','63004')
    in (select espelho_privado.condominios_permitidos(array['captacao','acordo','relatorios'])));

create function espelho_privado.aplicar_conciliacao_safira(adm text, codigo text, captado timestamptz, dados jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  acordos jsonb;
  revisao jsonb;
begin
  if adm is distinct from 'lello' or codigo is distinct from '63004' or jsonb_typeof(dados->'acordos') is distinct from 'array'
    then return dados; end if;
  select coalesce(jsonb_agg(
    case when v.numero is null then a.item else a.item || jsonb_build_object(
      'vinculoLegado', jsonb_build_object('id',v.legado_id,'recibos',v.evidencia->'recibos','conferidoEm',v.conferido_em)
    ) || case when captado <= v.conferido_em then v.evidencia - 'recibos' else '{}'::jsonb end end
    order by a.ordem), '[]'::jsonb) into acordos
  from jsonb_array_elements(dados->'acordos') with ordinality a(item,ordem)
  left join espelho_privado.safira_acordos_conciliacao v on v.unidade=a.item->>'unidade' and v.numero=a.item->>'numero';
  select coalesce(jsonb_agg(pendencia || jsonb_build_object('id',legado_id,'unidade',unidade)
      order by pendencia->>'data' desc,legado_id),'[]'::jsonb) into revisao
    from espelho_privado.safira_acordos_conciliacao where numero is null;
  return dados || jsonb_build_object('acordos',acordos,'revisaoAcordosSafira',revisao);
end
$$;
revoke all on function espelho_privado.aplicar_conciliacao_safira(text,text,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function espelho_privado.aplicar_conciliacao_safira(text,text,timestamptz,jsonb) to authenticated;

create or replace view public.captacoes_com_conferencias with (security_invoker=true) as
SELECT id,
    codigo_condominio,
    condominio,
    administradora,
    administradora_chave,
    captado_em,
    espelho_privado.aplicar_conciliacao_safira(administradora_chave,codigo_condominio,captado_em,
    espelho_privado.aplicar_bloqueios_por_rubrica(administradora_chave, codigo_condominio,
        CASE
            WHEN administradora_chave = 'manager'::text AND jsonb_typeof(dados -> 'acordos'::text) = 'array'::text THEN espelho_privado.aplicar_conferencia_manager(codigo_condominio, captado_em, dados)
            WHEN administradora_chave = 'habitacional'::text AND jsonb_typeof(dados -> 'acordos'::text) = 'array'::text THEN espelho_privado.aplicar_conferencia_habitacional(codigo_condominio, captado_em, dados)
            WHEN (administradora_chave = ANY (ARRAY['atipass'::text, 'villagua'::text])) AND jsonb_typeof(dados -> 'acordos'::text) = 'array'::text THEN espelho_privado.aplicar_conferencia_webware(codigo_condominio, captado_em, dados)
            ELSE dados
        END)) AS dados
   FROM captacoes_com_acordos c;

notify pgrst, 'reload schema';
commit;
