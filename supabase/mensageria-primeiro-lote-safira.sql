begin;

create table espelho_privado.mensageria_primeiro_lote_safira (
  captacao_id bigint primary key check (captacao_id = 660),
  captado_em timestamptz not null,
  agendado_em timestamptz not null,
  expira_em timestamptz not null check (expira_em > agendado_em),
  check (expira_em <= agendado_em + interval '3 hours')
);

create table espelho_privado.mensageria_primeiro_lote_safira_itens (
  unidade text primary key check (unidade ~ '^[0-9]{6}$'),
  captacao_id bigint not null references espelho_privado.mensageria_primeiro_lote_safira,
  email text not null,
  cotas jsonb not null check (jsonb_array_length(cotas) > 0),
  estado text not null default 'agendado' check (estado in ('agendado','impedido','reservado','aceito','conferir')),
  motivo text,
  revalidado_em timestamptz,
  concluido_em timestamptz
);
alter table espelho_privado.mensageria_primeiro_lote_safira enable row level security;
alter table espelho_privado.mensageria_primeiro_lote_safira_itens enable row level security;
revoke all on espelho_privado.mensageria_primeiro_lote_safira,
  espelho_privado.mensageria_primeiro_lote_safira_itens from public, anon, authenticated, keila_safira_worker;

create function espelho_privado.primeiro_lote_safira_emails(dados jsonb)
returns table (unidade text, email text) language sql immutable set search_path = '' as $$
  select distinct c->>'unidade', lower(e)
  from jsonb_array_elements(dados->'contatos') c
  cross join lateral regexp_split_to_table(coalesce(c->>'email',''), '[;,[:space:]]+') e
  where e ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$';
$$;

-- Somente a operação de banco pode registrar a seleção exata já revisada.
create function espelho_privado.agendar_primeiro_lote_safira(selecao jsonb, horario timestamptz, limite timestamptz)
returns integer language plpgsql set search_path = '' as $$
declare
  posicao record;
  validacao jsonb;
  quantidade integer;
begin
  if horario <= now() or limite <= horario then raise exception 'horario_invalido'; end if;
  if (select encode(extensions.digest(jsonb_agg(jsonb_build_object('unidade', s->>'unidade',
      'recibo', s->>'recibo') order by s->>'unidade', s->>'recibo')::text, 'sha256'), 'hex')
      from jsonb_array_elements(selecao) s) is distinct from
      '45069eaf57db9c87cc355221f4cbd28de8ad2340bc6a734320f49165e08b962f'
    then raise exception 'lote_diferente_da_previa'; end if;

  select p.captado_em, p.dados into strict posicao from public.captacoes_com_conferencias p where p.id = 660;
  validacao := espelho_privado.mensageria_safira_cotas(660, selecao, 'email', 30, 60);
  if (select sum((c->>'saldo')::bigint) from jsonb_array_elements(validacao) c) is distinct from 4054389
    then raise exception 'saldo_diferente_da_previa'; end if;

  insert into espelho_privado.mensageria_primeiro_lote_safira values (660, posicao.captado_em, horario, limite);
  with emails as materialized (
    select * from espelho_privado.primeiro_lote_safira_emails(posicao.dados)
  ), cotas as (
    select c.item->>'unidade' unidade, jsonb_agg(v order by c.ordem) itens
    from jsonb_array_elements(posicao.dados->'cotas') with ordinality c(item, ordem)
    join jsonb_array_elements(validacao) v on v->>'unidade' = c.item->>'unidade' and v->>'recibo' = c.item->>'recibo'
    group by c.item->>'unidade'
  ), contatos as (
    select c.unidade, c.itens, min(e.email) email,
      count(e.email) <> 1 or bool_or(exists (
        select 1 from emails outro where outro.email = e.email and outro.unidade <> c.unidade
      ) or exists (
        select 1 from espelho_privado.keila_safira_contatos k where k.email = e.email and k.unidade <> c.unidade
      )) ambiguo
    from cotas c left join emails e on e.unidade = c.unidade
    group by c.unidade, c.itens
  )
  insert into espelho_privado.mensageria_primeiro_lote_safira_itens (unidade, captacao_id, email, cotas, estado, motivo)
  select unidade, 660, coalesce(email,''), itens,
    case when ambiguo then 'impedido' else 'agendado' end,
    case when ambiguo then 'contato_ambiguo' end
  from contatos;

  get diagnostics quantidade = row_count;
  if quantidade <> 53 then raise exception 'quantidade_diferente_da_previa'; end if;
  return quantidade;
end;
$$;

create function espelho_privado.primeiro_lote_safira_pendente() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from espelho_privado.mensageria_primeiro_lote_safira f
    join espelho_privado.mensageria_primeiro_lote_safira_itens i on i.captacao_id = f.captacao_id
    where i.estado = 'agendado' and now() between f.agendado_em and f.expira_em
  );
$$;

create function espelho_privado.reservar_primeiro_lote_safira(inicio_captacao timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  lote espelho_privado.mensageria_primeiro_lote_safira%rowtype;
  item espelho_privado.mensageria_primeiro_lote_safira_itens%rowtype;
  posicao record;
  atual jsonb;
  esperado jsonb;
  impedimento text;
begin
  select * into lote from espelho_privado.mensageria_primeiro_lote_safira f
  where now() between f.agendado_em and f.expira_em;
  if not found then return null; end if;

  select * into item from espelho_privado.mensageria_primeiro_lote_safira_itens i
  where i.estado = 'agendado' order by i.unidade limit 1 for update skip locked;
  if not found then return null; end if;

  select p.id, p.captado_em, p.dados into posicao
  from public.captacoes_com_conferencias p where p.administradora_chave = 'lello' and p.codigo_condominio = '63004'
  order by p.captado_em desc, p.id desc limit 1;
  if not found or inicio_captacao is null or posicao.id <= lote.captacao_id
    or posicao.captado_em not between greatest(inicio_captacao, lote.agendado_em, now() - interval '45 minutes') and now()
    then raise exception 'nova_captacao_nao_confirmada'; end if;

  if not exists (
    select 1 from public.espelhamento_alvos a join public.condominios c on c.id = a.condominio_id
    where a.codigo = '63004' and a.administradora = 'lello' and lower(c.status) = 'ativo'
      and coalesce(c.cadastro->>'dias_apos_vencimento_regua',c.cadastro->>'inicio_cobranca_dias') = '30'
      and c.cadastro->>'dias_cobranca_ativa' = '60'
  ) then raise exception 'regua_ou_condominio_alterado'; end if;

  with emails as materialized (
    select * from espelho_privado.primeiro_lote_safira_emails(posicao.dados)
  )
  select case when (select array_agg(email order by email) from emails e where e.unidade = item.unidade)
        is distinct from array[item.email]
      or exists (select 1 from emails e where e.email = item.email and e.unidade <> item.unidade)
      or exists (select 1 from espelho_privado.keila_safira_contatos e where e.email = item.email and e.unidade <> item.unidade)
    then 'contato_alterado' end
  into impedimento;

  if impedimento is null then
    begin
      atual := espelho_privado.mensageria_safira_cotas(posicao.id, item.cotas, 'email', 30, 60);
    exception when raise_exception then
      if sqlerrm <> 'cotas_ou_contatos_impedidos' then raise; end if;
      impedimento := 'cotas_ou_acordo_alterados';
    end;
    select jsonb_agg(c order by c->>'vencimento', c->>'recibo') into esperado from jsonb_array_elements(item.cotas) c;
    if impedimento is null and atual is distinct from esperado then impedimento := 'cotas_ou_acordo_alterados'; end if;
  end if;

  update espelho_privado.mensageria_primeiro_lote_safira_itens i
  set estado = case when impedimento is null then 'reservado' else 'impedido' end,
    motivo = impedimento, revalidado_em = now()
  where i.unidade = item.unidade;
  if impedimento is not null then return jsonb_build_object('impedido', true); end if;
  return jsonb_build_object('unidade', item.unidade, 'email', item.email, 'cotas', item.cotas, 'captado_em', lote.captado_em);
end;
$$;

create function espelho_privado.concluir_primeiro_lote_safira(unidade_enviada text, aceito boolean)
returns void language sql security definer set search_path = '' as $$
  update espelho_privado.mensageria_primeiro_lote_safira_itens i
  set estado = case when aceito then 'aceito' else 'conferir' end, concluido_em = now()
  where i.unidade = unidade_enviada and i.estado = 'reservado';
$$;

create function public.mensageria_status_primeiro_lote_safira() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('agenda', f.agendado_em, 'expira', f.expira_em,
    'unidades', count(*), 'cotas', sum(jsonb_array_length(i.cotas)),
    'agendados', count(*) filter (where i.estado = 'agendado' and now() <= f.expira_em),
    'expirados', count(*) filter (where i.estado = 'agendado' and now() > f.expira_em),
    'aceitos', count(*) filter (where i.estado = 'aceito'),
    'conferir', count(*) filter (where i.estado in ('reservado','conferir')),
    'impedidos', count(*) filter (where i.estado = 'impedido'))
  from espelho_privado.mensageria_primeiro_lote_safira f
  join espelho_privado.mensageria_primeiro_lote_safira_itens i on i.captacao_id = f.captacao_id
  where espelho_privado.admin()
  group by f.captacao_id;
$$;

revoke all on function espelho_privado.primeiro_lote_safira_emails(jsonb),
  espelho_privado.agendar_primeiro_lote_safira(jsonb,timestamptz,timestamptz),
  espelho_privado.primeiro_lote_safira_pendente(),
  espelho_privado.reservar_primeiro_lote_safira(timestamptz),
  espelho_privado.concluir_primeiro_lote_safira(text,boolean),
  public.mensageria_status_primeiro_lote_safira() from public, anon, authenticated;
grant execute on function espelho_privado.primeiro_lote_safira_pendente(),
  espelho_privado.reservar_primeiro_lote_safira(timestamptz),
  espelho_privado.concluir_primeiro_lote_safira(text,boolean) to keila_safira_worker;
grant execute on function public.mensageria_status_primeiro_lote_safira() to authenticated;

notify pgrst, 'reload schema';
commit;
