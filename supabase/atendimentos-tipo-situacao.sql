create or replace view public.atendimentos_espelho with (security_invoker=true) as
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
select *,count(*) over() total_atendimentos,
  case when id like 'keila:%' then 'real' else 'teste' end tipo,
  case when estado like 'Concluído%' then 'concluido' else 'andamento' end situacao
from todos;
revoke all on public.atendimentos_espelho from public,anon,authenticated;
grant select on public.atendimentos_espelho to authenticated;
notify pgrst,'reload schema';
