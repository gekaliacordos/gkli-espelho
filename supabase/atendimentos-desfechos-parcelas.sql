alter table public.atendimentos_simulados add column acordo jsonb;
alter table public.atendimentos_conclusoes add column acordo jsonb;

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
   'Em acompanhamento'::text estado,max(a.recebido_em) atualizado_em, null::jsonb acordo_origem,
   jsonb_agg(jsonb_build_object('tipo','Mensagem recebida','data',a.recebido_em,'texto',coalesce(nullif(a.mensagem_texto,''),a.assunto),
     'rascunho',a.rascunho) order by a.recebido_em,a.mensagem_id) historico
 from public.keila_safira_atendimentos a join negociacoes n using(conversa_id)
 group by a.conversa_id
), todos as (
 select * from agrupados
 union all
 select id,condominio,unidade,assunto,case when concluido_na_origem then 'Concluído em simulação' else 'Em andamento' end,atualizado_em,acordo,historico from public.atendimentos_simulados
)
select t.id,t.condominio,t.unidade,t.assunto,
  case c.desfecho when 'com_acordo' then 'Concluído com acordo' when 'sem_acordo' then 'Concluído sem acordo' else t.estado end estado,
  greatest(t.atualizado_em,c.concluido_em) atualizado_em,
  case when c.atendimento_id is null and t.acordo_origem is null then t.historico else (
    select jsonb_agg(x.evento order by (x.evento->>'data')::timestamptz,x.posicao)
    from jsonb_array_elements(t.historico || jsonb_build_array(jsonb_build_object(
      'tipo',case when c.atendimento_id is null then 'Detalhes do acordo' else 'Encerramento' end,'data',coalesce(c.concluido_em,t.atualizado_em),
      'acordo',coalesce(c.acordo,t.acordo_origem),
      'texto',case c.desfecho when 'com_acordo' then 'Negociação concluída com acordo.' when 'sem_acordo' then 'Negociação concluída sem acordo.' else 'Acordo simulado registrado.' end
    ))) with ordinality x(evento,posicao)
  ) end historico,
  count(*) over() total_atendimentos,
  case when t.id like 'keila:%' then 'real' else 'teste' end tipo,
  case when c.atendimento_id is not null or t.estado like 'Concluído%' then 'concluido' else 'andamento' end situacao,
  coalesce(c.desfecho,case when t.acordo_origem is not null then 'com_acordo' end) desfecho
from todos t left join public.atendimentos_conclusoes c on c.atendimento_id=t.id;
revoke all on public.atendimentos_espelho from public,anon,authenticated;
grant select on public.atendimentos_espelho to authenticated;
notify pgrst,'reload schema';



create function public.concluir_atendimento_com_parcelas(p_atendimento_id text,p_desfecho text,p_parcelas jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare detalhes jsonb; total bigint;
begin
 if not coalesce(espelho_privado.admin(),false) or auth.uid() is null then
  raise exception 'Acesso restrito' using errcode='42501';
 end if;
 if p_desfecho is null or p_desfecho not in ('com_acordo','sem_acordo') then
  raise exception 'Desfecho inválido' using errcode='22023';
 end if;
 if p_desfecho='com_acordo' then
  if jsonb_typeof(p_parcelas) is distinct from 'array' then raise exception 'Informe as parcelas'; end if;
  if jsonb_array_length(p_parcelas) not between 1 and 120 then raise exception 'Quantidade de parcelas inválida'; end if;
  if exists(select 1 from jsonb_array_elements(p_parcelas) x
    where coalesce(x->>'valor_centavos','') !~ '^[1-9][0-9]{0,10}$'
      or (x->>'vencimento' is not null and x->>'vencimento' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'))
  then raise exception 'Parcela inválida'; end if;
  select sum((x->>'valor_centavos')::bigint),jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'valor_centavos',(x->>'valor_centavos')::bigint,'vencimento',(x->>'vencimento')::date)) order by pos)
  into total,detalhes from jsonb_array_elements(p_parcelas) with ordinality p(x,pos);
  detalhes := jsonb_build_object('total_centavos',total,'parcelas',detalhes);
 end if;
 insert into public.atendimentos_conclusoes(atendimento_id,desfecho,concluido_por,acordo)
 select id,p_desfecho,auth.uid(),detalhes from public.atendimentos_espelho
 where id=p_atendimento_id and situacao='andamento'
 on conflict(atendimento_id) do nothing;
 return found;
end;
$$;
revoke all on function public.concluir_atendimento_com_parcelas(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.concluir_atendimento_com_parcelas(text,text,jsonb) to authenticated;
notify pgrst,'reload schema';
