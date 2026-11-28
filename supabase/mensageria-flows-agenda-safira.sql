begin;

create function espelho_privado.mensageria_operar_safira(flow uuid, acao text, horario timestamptz, automatico boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare
  lote public.mensageria_flows_safira%rowtype;
  proximo text;
  motivo_transicao text;
  selecionadas jsonb;
  atualizadas jsonb;
begin
  if automatico then
    if acao is distinct from 'simular' then raise exception 'operacao_restrita'; end if;
  elsif not espelho_privado.admin() then
    raise exception 'operacao_restrita';
  end if;
  select * into lote from public.mensageria_flows_safira f where f.id=flow and
    ((automatico and f.aprovado_por is not null and f.aprovado_em is not null)
      or (not automatico and exists (select 1 from public.mensageria_carteiras() v
        where v.carteira_id=f.carteira_id and v.condominio_id=f.condominio_id)))
    for update;
  if not found then raise exception 'escopo_safira_indisponivel'; end if;
  if acao='agendar' and lote.estado in ('revisao','pausado') then
    if horario is null or horario < now()-interval '2 minutes' or horario > now()+interval '7 days'
      then raise exception 'horario_invalido'; end if;
    proximo := 'agendado';
  elsif acao='simular' and lote.estado='agendado' then
    if lote.agendado_em > now() then raise exception 'horario_ainda_nao_chegou'; end if;
    proximo := 'simulado';
  elsif acao='simular' and lote.estado='simulado' then
    return lote.estado;
  elsif acao='pausar' and lote.estado='agendado' then proximo := 'pausado';
  elsif acao='cancelar' and lote.estado in ('revisao','agendado','pausado','impedido') then proximo := 'cancelado';
  else raise exception 'transicao_invalida';
  end if;

  if proximo in ('agendado','simulado') then
    if automatico and (
      not exists (select 1 from public.espelho_usuarios u where u.id=lote.aprovado_por and u.administrador)
      or not exists (select 1 from public.espelho_carteiras_condominios cc
        where cc.carteira_id=lote.carteira_id and cc.condominio_id=lote.condominio_id)
    ) then
      proximo := 'impedido'; motivo_transicao := 'escopo_safira_indisponivel';
    elsif not exists (select 1 from public.espelhamento_alvos a join public.condominios c on c.id=a.condominio_id
      where a.condominio_id=lote.condominio_id and a.codigo='63004' and a.administradora='lello' and lower(c.status)='ativo')
      then proximo := 'impedido'; motivo_transicao := 'escopo_safira_indisponivel';
    else
      select jsonb_agg(c order by c->>'unidade',c->>'vencimento',c->>'recibo') into selecionadas
      from jsonb_array_elements(lote.mensagens) m cross join lateral jsonb_array_elements(m->'cotas') c;
      begin
        atualizadas := espelho_privado.mensageria_safira_cotas(lote.captacao_id,selecionadas,lote.canal,lote.regua_inicio,lote.regua_duracao);
        if atualizadas is distinct from selecionadas then raise exception 'cotas_ou_contatos_impedidos'; end if;
        if lote.regua_id is null and not exists (
          select 1 from public.condominios c where c.id=lote.condominio_id
            and coalesce(c.cadastro->>'dias_apos_vencimento_regua',c.cadastro->>'inicio_cobranca_dias')=lote.regua_inicio::text
            and c.cadastro->>'dias_cobranca_ativa'=lote.regua_duracao::text
        ) then raise exception 'configuracao_indisponivel'; end if;
        if lote.regua_id is not null and not exists (
          select 1 from public.mensageria_opcoes o where o.id=lote.regua_id and o.tipo='regua'
            and o.dados->>'inicio'=lote.regua_inicio::text and o.dados->>'duracao'=lote.regua_duracao::text
        ) then raise exception 'configuracao_indisponivel'; end if;
        if exists (select 1 from (values (lote.regua_id,'regua'),(lote.modelo_id,'modelo')) ref(id,tipo)
          where ref.id is not null and not exists (select 1 from public.mensageria_opcoes o
            where o.id=ref.id and o.tipo=ref.tipo and o.dados->'ativo' is distinct from 'false'::jsonb))
          then raise exception 'configuracao_indisponivel'; end if;
      exception when raise_exception then
        proximo := 'impedido'; motivo_transicao := sqlerrm;
      end;
    end if;
  end if;

  update public.mensageria_flows_safira f set
    estado=proximo, motivo=motivo_transicao,
    aprovado_por=case when proximo='agendado' then auth.uid() else f.aprovado_por end,
    aprovado_em=case when proximo='agendado' then now() else f.aprovado_em end,
    agendado_em=case when proximo='agendado' then greatest(horario,now()) else f.agendado_em end,
    simulado_em=case when proximo='simulado' then now() else f.simulado_em end,
    mensagens=case when proximo='simulado' then (select jsonb_agg(m || jsonb_build_object(
      'recibo_simulado','sim-'||f.canal||'-'||(m->>'id')) order by m->>'unidade') from jsonb_array_elements(f.mensagens) m)
      else f.mensagens end,
    eventos=f.eventos||jsonb_build_array(jsonb_build_object('acao',acao,'estado',proximo,'ator',case when automatico then null else auth.uid() end,'origem',case when automatico then 'agenda' else 'manual' end,'em',now(),'motivo',motivo_transicao))
  where f.id=flow;
  return proximo;
end
$$;

revoke all on function espelho_privado.mensageria_operar_safira(uuid,text,timestamptz,boolean)
  from public, anon, authenticated;

create or replace function public.mensageria_operar_safira(flow uuid, acao text, horario timestamptz default null)
returns text language sql security definer set search_path = '' as $$
  select espelho_privado.mensageria_operar_safira(flow, acao, horario, false);
$$;
revoke all on function public.mensageria_operar_safira(uuid,text,timestamptz) from public, anon, authenticated;
grant execute on function public.mensageria_operar_safira(uuid,text,timestamptz) to authenticated;

create index mensageria_flows_safira_agenda on public.mensageria_flows_safira (agendado_em,id)
  where estado='agendado' and aprovado_por is not null and aprovado_em is not null;

create function espelho_privado.mensageria_agenda_safira()
returns integer language plpgsql set search_path = '' as $$
declare
  pendente uuid;
  concluidos integer := 0;
begin
  for pendente in
    select f.id from public.mensageria_flows_safira f
    where f.estado='agendado' and f.agendado_em<=now()
      and f.aprovado_por is not null and f.aprovado_em is not null
    order by f.agendado_em,f.id limit 20 for update skip locked
  loop
    begin
      if espelho_privado.mensageria_operar_safira(pendente,'simular',null,true)='simulado' then
        concluidos := concluidos + 1;
      end if;
    exception when others then
      update public.mensageria_flows_safira
      set estado='impedido', motivo='falha_simulacao',
          eventos=eventos||jsonb_build_array(jsonb_build_object(
            'acao','simular','estado','impedido','origem','agenda','em',now(),'motivo','falha_simulacao'))
      where id=pendente and estado='agendado';
    end;
  end loop;
  return concluidos;
end
$$;
revoke all on function espelho_privado.mensageria_agenda_safira() from public, anon, authenticated;

create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('mensageria-safira-simulacao', '* * * * *',
  'select espelho_privado.mensageria_agenda_safira();');

commit;
