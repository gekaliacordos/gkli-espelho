begin;

create table public.mensageria_flows_safira (
  id uuid primary key default gen_random_uuid(),
  carteira_id uuid not null references public.espelho_carteiras(id),
  condominio_id uuid not null references public.condominios(id),
  captacao_id bigint not null,
  captado_em timestamptz not null,
  canal text not null check (canal in ('email', 'whatsapp')),
  estado text not null default 'revisao' check (estado in ('revisao', 'agendado', 'pausado', 'simulado', 'impedido', 'cancelado')),
  regua_inicio integer not null,
  regua_duracao integer not null,
  regua_id uuid,
  modelo_id uuid,
  mensagens jsonb not null check (jsonb_typeof(mensagens) = 'array'),
  criado_por uuid not null references public.espelho_usuarios(id),
  criado_em timestamptz not null default now(),
  aprovado_por uuid references public.espelho_usuarios(id),
  aprovado_em timestamptz,
  agendado_em timestamptz,
  simulado_em timestamptz,
  motivo text,
  eventos jsonb not null default '[]'
);
alter table public.mensageria_flows_safira enable row level security;
revoke all on public.mensageria_flows_safira from public, anon, authenticated;
grant select on public.mensageria_flows_safira to authenticated;
create index on public.mensageria_flows_safira (carteira_id, criado_em desc);
create policy mensageria_flows_safira_escopo on public.mensageria_flows_safira for select to authenticated
  using (exists (select 1 from public.mensageria_carteiras() v
    where v.carteira_id=mensageria_flows_safira.carteira_id and v.condominio_id=mensageria_flows_safira.condominio_id));

-- Valida a posição vigente e retorna apenas as cotas solicitadas, para uso interno.
create function espelho_privado.mensageria_safira_cotas(
  captura bigint, selecao jsonb, canal text, inicio integer, duracao integer
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  posicao record;
  itens jsonb;
begin
  if jsonb_typeof(selecao) is distinct from 'array' then raise exception 'selecao_invalida'; end if;
  if jsonb_array_length(selecao) not between 1 and 100 or canal not in ('email','whatsapp')
    or inicio not between 0 and 3650 or duracao not between 1 and 3650 then raise exception 'selecao_invalida'; end if;
  select p.id,p.captado_em,p.dados into posicao from public.captacoes_com_conferencias p
  where p.codigo_condominio='63004' and p.administradora_chave='lello'
  order by p.captado_em desc,p.id desc limit 1;
  if not found or posicao.id <> captura or posicao.captado_em < now()-interval '168 hours'
    then raise exception 'captacao_desatualizada'; end if;

  with solicitadas as (
    select s->>'unidade' unidade,s->>'recibo' recibo from jsonb_array_elements(selecao) s
  ), elegiveis as (
    select distinct on (s.unidade,s.recibo) s.unidade,s.recibo,c->>'vencimento' vencimento,
      (c->'valores'->>-1)::bigint saldo
    from solicitadas s join lateral (
      select min(e::text)::jsonb c from jsonb_array_elements(posicao.dados->'cotas') e
      where e->>'unidade'=s.unidade and e->>'recibo'=s.recibo having count(*)=1
    ) unica on true
    where s.unidade ~ '^[0-9]{6}$' and s.recibo ~ '^[0-9]{1,24}$'
      and coalesce(c->>'acordoOrigem','')='' and coalesce(c->>'marcacaoOrigem','')=''
      and coalesce(c->>'judicial','false')='false'
      and not (coalesce(posicao.dados->'unidadesJudiciais','[]') ? s.unidade)
      and c->>'vencimento' ~ '^\d{4}-\d{2}-\d{2}$' and c->'valores'->>-1 ~ '^[0-9]{1,14}$'
      and (c->'valores'->>-1)::bigint > 0
      and (now() at time zone 'America/Sao_Paulo')::date - (c->>'vencimento')::date >= greatest(1,inicio)
      and (now() at time zone 'America/Sao_Paulo')::date - (c->>'vencimento')::date < inicio+duracao
      and not exists (
        select 1 from jsonb_array_elements(coalesce(posicao.dados->'acordos','[]')) a
        where a->>'unidade'=s.unidade
          and (coalesce(a->>'situacao',a->>'status','') !~* 'quitad|cancelad|encerrad|liquidad|rescindid|renegociad|inativ|acordo pago'
            or (coalesce(a->>'situacao',a->>'status','') ~* 'quitad|liquidad|acordo pago' and exists (
              select 1 from jsonb_array_elements(case when jsonb_typeof(a->'cotas')='array' then a->'cotas' else '[]'::jsonb end) paga
              where paga->>'recibo'=s.recibo
            ))
            or coalesce(a->>'judicial','false')='true' or coalesce(a->>'tipo',a->>'classificacao','') ~* '^judicial$')
      )
      and not exists (
        select 1 from jsonb_array_elements(coalesce(posicao.dados->'cotasConciliacaoPendente','[]') ||
          coalesce(posicao.dados->'cotasEmAcordoNoRelatorio','[]')) pendente
        where pendente->>'unidade'=s.unidade and pendente->>'recibo'=s.recibo
      )
      and exists (
        select 1 from jsonb_array_elements(coalesce(posicao.dados->'contatos','[]')) contato
        where contato->>'unidade'=s.unidade and (
          (canal='email' and exists (select 1 from regexp_split_to_table(coalesce(contato->>'email',''),'[;,[:space:]]+') e
            where e ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')) or
          (canal='whatsapp' and exists (select 1 from jsonb_array_elements_text(coalesce(contato->'telefones','[]')) t
            where regexp_replace(t,'[^0-9]','','g') ~ '^(55)?[1-9][0-9]9[0-9]{8}$'))
        )
      )
  )
  select jsonb_agg(to_jsonb(e) order by e.unidade,e.vencimento,e.recibo) into itens from elegiveis e;
  if coalesce(jsonb_array_length(itens),0) <> jsonb_array_length(selecao) then raise exception 'cotas_ou_contatos_impedidos'; end if;
  return itens;
end
$$;
revoke all on function espelho_privado.mensageria_safira_cotas(bigint,jsonb,text,integer,integer) from public, anon, authenticated;

create function public.mensageria_preparar_safira(
  carteira uuid, captura bigint, canal_piloto text, selecao jsonb, regua uuid default null, modelo uuid default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  alvo record;
  data_captacao timestamptz;
  inicio integer;
  duracao integer;
  dados_regua jsonb;
  dados_modelo jsonb;
  cotas jsonb;
  mensagens jsonb;
  novo uuid;
begin
  select a.condominio_id,c.cadastro into alvo
  from public.espelhamento_alvos a join public.condominios c on c.id=a.condominio_id
  where a.codigo='63004' and a.administradora='lello' and lower(c.status)='ativo'
    and exists (select 1 from public.mensageria_carteiras() v where v.carteira_id=carteira and v.condominio_id=a.condominio_id);
  if not found then raise exception 'escopo_safira_indisponivel'; end if;
  if canal_piloto is null or canal_piloto not in ('email','whatsapp') then raise exception 'selecao_invalida'; end if;
  if regua is not null then
    select dados into dados_regua from public.mensageria_opcoes where id=regua and tipo='regua';
    if not found or dados_regua->'ativo'='false'::jsonb then raise exception 'regua_indisponivel'; end if;
  else
    dados_regua := jsonb_build_object('inicio',coalesce(alvo.cadastro->>'dias_apos_vencimento_regua',alvo.cadastro->>'inicio_cobranca_dias'),
      'duracao',alvo.cadastro->>'dias_cobranca_ativa');
  end if;
  if not coalesce(dados_regua->>'inicio' ~ '^[0-9]{1,4}$' and dados_regua->>'duracao' ~ '^[0-9]{1,4}$',false)
    then raise exception 'regua_indisponivel'; end if;
  inicio := (dados_regua->>'inicio')::integer;
  duracao := (dados_regua->>'duracao')::integer;
  if modelo is not null then
    select dados into dados_modelo from public.mensageria_opcoes where id=modelo and tipo='modelo';
    if not found or dados_modelo->'ativo'='false'::jsonb or coalesce(length(trim(dados_modelo->>'corpo')),0) not between 1 and 4000
      or coalesce(length(trim(dados_modelo->>'assunto')),0) not between 1 and 200 then raise exception 'modelo_indisponivel'; end if;
  end if;
  perform pg_advisory_xact_lock(hashtext(carteira::text),hashtext('safira:'||canal_piloto));
  cotas := espelho_privado.mensageria_safira_cotas(captura,selecao,canal_piloto,inicio,duracao);
  select p.captado_em into data_captacao from public.captacoes_com_conferencias p where p.id=captura;
  if exists (
    select 1 from public.mensageria_flows_safira f cross join lateral jsonb_array_elements(f.mensagens) m
    cross join lateral jsonb_array_elements(m->'cotas') anterior
    join jsonb_array_elements(cotas) atual on atual->>'unidade'=anterior->>'unidade' and
      (atual->>'recibo'=anterior->>'recibo' or (canal_piloto='email' and f.regua_inicio=inicio and f.regua_duracao=duracao))
    where f.carteira_id=carteira and f.canal=canal_piloto and f.estado in ('revisao','agendado','pausado')
  ) then raise exception 'flow_duplicado'; end if;

  with por_unidade as (
    select item->>'unidade' unidade,jsonb_agg(item order by item->>'vencimento',item->>'recibo') cotas,
      string_agg('Recibo '||(item->>'recibo')||' · vencimento '||to_char((item->>'vencimento')::date,'DD/MM/YYYY')||
        ' · R$ '||replace(to_char((item->>'saldo')::numeric/100,'FM999999999999990.00'),'.',','), E'\n' order by item->>'vencimento',item->>'recibo') linhas,
      'R$ '||replace(to_char(sum((item->>'saldo')::numeric)/100,'FM999999999999990.00'),'.',',') total
    from jsonb_array_elements(cotas) item group by item->>'unidade'
  ), textos as (
    select u.*, to_char(data_captacao at time zone 'America/Sao_Paulo','DD/MM/YYYY') data,
      coalesce(dados_modelo->>'assunto','Cotas em aberto · {{condominio}} · Unidade {{unidade}}') assunto,
      coalesce(dados_modelo->>'corpo',E'Olá! Na posição de {{data}}, constavam cotas em aberto na unidade {{unidade}} do condomínio {{condominio}}.\n\n{{cotas}}\n\nTotal na captação: {{total}}. Se já houve pagamento, desconsidere este aviso.') corpo
    from por_unidade u
  )
  select jsonb_agg(jsonb_build_object('id',gen_random_uuid(),'unidade',unidade,'cotas',t.cotas,
    'destino',case when canal_piloto='email' then 'safira@simulacao.invalid' else 'WhatsApp de teste · '||unidade end,
    'assunto',case when canal_piloto='email' then replace(replace(replace(replace(replace(assunto,
      '{{condominio}}','Safira'),'{{unidade}}',unidade),'{{data}}',data),'{{total}}',total),'{{cotas}}',linhas) end,
    'texto',replace(replace(replace(replace(replace(corpo,
      '{{condominio}}','Safira'),'{{unidade}}',unidade),'{{data}}',data),'{{total}}',total),'{{cotas}}',linhas)
  ) order by unidade) into mensagens from textos t;

  insert into public.mensageria_flows_safira
    (carteira_id,condominio_id,captacao_id,captado_em,canal,regua_inicio,regua_duracao,regua_id,modelo_id,mensagens,criado_por)
  values (carteira,alvo.condominio_id,captura,data_captacao,canal_piloto,inicio,duracao,regua,modelo,mensagens,auth.uid())
  returning id into novo;
  return novo;
end
$$;
revoke all on function public.mensageria_preparar_safira(uuid,bigint,text,jsonb,uuid,uuid) from public, anon, authenticated;
grant execute on function public.mensageria_preparar_safira(uuid,bigint,text,jsonb,uuid,uuid) to authenticated;

create function public.mensageria_operar_safira(flow uuid, acao text, horario timestamptz default null)
returns text language plpgsql security definer set search_path = '' as $$
declare
  lote public.mensageria_flows_safira%rowtype;
  proximo text;
  motivo_transicao text;
  selecionadas jsonb;
  atualizadas jsonb;
begin
  if not espelho_privado.admin() then raise exception 'operacao_restrita'; end if;
  select * into lote from public.mensageria_flows_safira f where f.id=flow and
    exists (select 1 from public.mensageria_carteiras() v where v.carteira_id=f.carteira_id and v.condominio_id=f.condominio_id)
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
    if not exists (select 1 from public.espelhamento_alvos a join public.condominios c on c.id=a.condominio_id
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
    eventos=f.eventos||jsonb_build_array(jsonb_build_object('acao',acao,'estado',proximo,'ator',auth.uid(),'em',now(),'motivo',motivo_transicao))
  where f.id=flow;
  return proximo;
end
$$;
revoke all on function public.mensageria_operar_safira(uuid,text,timestamptz) from public, anon, authenticated;
grant execute on function public.mensageria_operar_safira(uuid,text,timestamptz) to authenticated;
notify pgrst, 'reload schema';
commit;
