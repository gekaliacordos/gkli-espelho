alter table public.atendimentos_simulados add column concluido_na_origem boolean not null default true;
alter table public.atendimentos_simulados alter column concluido_na_origem set default false;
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
 select id,condominio,unidade,assunto,case when concluido_na_origem then 'Concluído em simulação' else 'Em andamento' end,atualizado_em,historico from public.atendimentos_simulados
)
select t.id,t.condominio,t.unidade,t.assunto,
  case c.desfecho when 'com_acordo' then 'Concluído com acordo' when 'sem_acordo' then 'Concluído sem acordo' else t.estado end estado,
  greatest(t.atualizado_em,c.concluido_em) atualizado_em,
  case when c.atendimento_id is null then t.historico else (
    select jsonb_agg(x.evento order by (x.evento->>'data')::timestamptz,x.posicao)
    from jsonb_array_elements(t.historico || jsonb_build_array(jsonb_build_object(
      'tipo','Encerramento','data',c.concluido_em,
      'texto',case c.desfecho when 'com_acordo' then 'Negociação concluída com acordo.' else 'Negociação concluída sem acordo.' end
    ))) with ordinality x(evento,posicao)
  ) end historico,
  count(*) over() total_atendimentos,
  case when t.id like 'keila:%' then 'real' else 'teste' end tipo,
  case when c.atendimento_id is not null or t.estado like 'Concluído%' then 'concluido' else 'andamento' end situacao
from todos t left join public.atendimentos_conclusoes c on c.atendimento_id=t.id;
revoke all on public.atendimentos_espelho from public,anon,authenticated;
grant select on public.atendimentos_espelho to authenticated;
notify pgrst,'reload schema';


