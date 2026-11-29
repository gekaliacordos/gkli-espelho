create table public.atendimentos_conclusoes (
 atendimento_id text primary key,
 desfecho text not null check(desfecho in ('com_acordo','sem_acordo')),
 concluido_em timestamptz not null default now(),
 concluido_por uuid not null
);
alter table public.atendimentos_conclusoes enable row level security;
revoke all on public.atendimentos_conclusoes from public,anon,authenticated;
grant select on public.atendimentos_conclusoes to authenticated;
create policy ler_atendimentos_conclusoes on public.atendimentos_conclusoes
 for select to authenticated using ((select espelho_privado.admin()));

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

create function public.concluir_atendimento(p_atendimento_id text,p_desfecho text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if not coalesce(espelho_privado.admin(),false) or auth.uid() is null then
  raise exception 'Acesso restrito' using errcode='42501';
 end if;
 if p_desfecho is null or p_desfecho not in ('com_acordo','sem_acordo') then
  raise exception 'Desfecho inválido' using errcode='22023';
 end if;
 insert into public.atendimentos_conclusoes(atendimento_id,desfecho,concluido_por)
 select id,p_desfecho,auth.uid() from public.atendimentos_espelho
 where id=p_atendimento_id and situacao='andamento'
 on conflict(atendimento_id) do nothing;
 return found;
end;
$$;
revoke all on function public.concluir_atendimento(text,text) from public,anon,authenticated;
grant execute on function public.concluir_atendimento(text,text) to authenticated;
notify pgrst,'reload schema';
