alter table public.keila_safira_atendimentos add column conversa_id text, add column mensagem_texto text;
create table public.atendimentos_simulados (
 id text primary key, condominio text not null, unidade text not null, assunto text not null,
 atualizado_em timestamptz not null, historico jsonb not null check(jsonb_typeof(historico)='array')
);
alter table public.atendimentos_simulados enable row level security;
revoke all on public.atendimentos_simulados from public,anon,authenticated;
grant select on public.atendimentos_simulados to authenticated;
create policy ler_atendimentos_simulados on public.atendimentos_simulados for select to authenticated using ((select espelho_privado.admin()));

create view public.atendimentos_espelho with (security_invoker=true) as
with negociacoes as (
 select conversa_id from public.keila_safira_atendimentos
 where conversa_id is not null and assunto !~* '\[TESTE KEILA\]' 
   and (assunto||' '||coalesce(mensagem_texto,'')) ~* 'negocia|parcelamento|proposta|contraproposta|acordo'
 group by conversa_id
), agrupados as (
 select 'keila:'||a.conversa_id id,'Safira' condominio,
   case when count(distinct a.unidade)=1 then min(a.unidade) end unidade,
   (array_agg(a.assunto order by a.recebido_em,a.mensagem_id))[1] assunto,
   'Em acompanhamento'::text estado,max(a.recebido_em) atualizado_em,
   jsonb_agg(jsonb_build_object('tipo','Mensagem recebida','data',a.recebido_em,'texto',coalesce(nullif(a.mensagem_texto,''),a.assunto),
     'rascunho',a.rascunho) order by a.recebido_em,a.mensagem_id) historico
 from public.keila_safira_atendimentos a join negociacoes n using(conversa_id)
 group by a.conversa_id
), todos as (
 select * from agrupados
 union all
 select id,condominio,unidade,assunto,'Concluído em simulação',atualizado_em,historico from public.atendimentos_simulados
)
select *,count(*) over() total_atendimentos from todos;
revoke all on public.atendimentos_espelho from public,anon,authenticated;
grant select on public.atendimentos_espelho to authenticated;
notify pgrst,'reload schema';
