create table espelho_privado.execucoes_ativas (
administradora_chave text not null,codigo_condominio text not null,unidade text not null,processo text not null,
inicio text not null,fim text not null,primary key(administradora_chave,codigo_condominio,unidade,processo));
alter table espelho_privado.execucoes_ativas enable row level security;
revoke all on espelho_privado.execucoes_ativas from public,anon,authenticated;
grant select on espelho_privado.execucoes_ativas to authenticated;
create policy ler_execucoes_ativas on espelho_privado.execucoes_ativas for select to authenticated using (
exists(select 1 from public.captacoes c where c.administradora_chave=execucoes_ativas.administradora_chave and c.codigo_condominio=execucoes_ativas.codigo_condominio));
create function espelho_privado.aplicar_execucoes_ativas(text,text,jsonb) returns jsonb language sql stable security invoker set search_path='' as $$
with e as materialized (select unidade,processo,inicio,fim from espelho_privado.execucoes_ativas where administradora_chave=$1 and codigo_condominio=$2),
itens as (
select x.ord,case when j.processos is null then x.item else x.item||jsonb_build_object('judicial',true,'processosJudiciais',j.processos) end item
from jsonb_array_elements($3->'cotas') with ordinality x(item,ord)
left join lateral (select jsonb_agg(e.processo order by e.processo) processos from e where e.unidade=x.item->>'unidade'
and coalesce(case when x.item->>'competencia' ~ '^[0-9]{4}-[0-9]{2}' then left(x.item->>'competencia',7) when x.item->>'competencia' ~ '^[0-9]{2}/[0-9]{4}$' then right(x.item->>'competencia',4)||'-'||left(x.item->>'competencia',2) end,left(x.item->>'vencimento',7)) between e.inicio and e.fim) j on true)
select case when not exists(select 1 from e) then $3 else $3||jsonb_build_object('execucoesAtivas',(select jsonb_agg(to_jsonb(e) order by unidade,processo) from e),'cotas',coalesce((select jsonb_agg(item order by ord) from itens),'[]'::jsonb)) end
$$;
revoke all on function espelho_privado.aplicar_execucoes_ativas(text,text,jsonb) from public,anon,authenticated;
grant execute on function espelho_privado.aplicar_execucoes_ativas(text,text,jsonb) to authenticated;
create or replace view public.captacoes_com_conferencias with(security_invoker=true) as  SELECT id,
    codigo_condominio,
    condominio,
    administradora,
    administradora_chave,
    captado_em,
    espelho_privado.aplicar_execucoes_ativas(administradora_chave,codigo_condominio,
    espelho_privado.aplicar_conciliacao_safira(administradora_chave, codigo_condominio, captado_em, espelho_privado.aplicar_bloqueios_por_rubrica(administradora_chave, codigo_condominio,
        CASE
            WHEN ((administradora_chave = 'manager'::text) AND (jsonb_typeof((dados -> 'acordos'::text)) = 'array'::text)) THEN espelho_privado.aplicar_conferencia_manager(codigo_condominio, captado_em, dados)
            WHEN ((administradora_chave = 'habitacional'::text) AND (jsonb_typeof((dados -> 'acordos'::text)) = 'array'::text)) THEN espelho_privado.aplicar_conferencia_habitacional(codigo_condominio, captado_em, dados)
            WHEN ((administradora_chave = ANY (ARRAY['atipass'::text, 'villagua'::text])) AND (jsonb_typeof((dados -> 'acordos'::text)) = 'array'::text)) THEN espelho_privado.aplicar_conferencia_webware(codigo_condominio, captado_em, dados)
            ELSE dados
        END))) AS dados
   FROM captacoes_com_acordos c;
notify pgrst,'reload schema';
