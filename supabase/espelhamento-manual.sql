begin;

-- O cliente HTTP fica em um schema acessível apenas ao backend.
create schema if not exists espelho_http;
create extension if not exists http with schema espelho_http;
revoke all on schema espelho_http from public, anon, authenticated;

create or replace view public.espelhamento_alvos_manuais
with (security_invoker = true)
as
select a.codigo, a.administradora, c.nome as condominio, d.nome_operacional as administradora_nome
from public.espelhamento_alvos a
join public.condominios c on c.id = a.condominio_id and c.administradora_chave = a.administradora
join public.administradoras d on d.chave = a.administradora
where c.status = 'ativo'
  and a.administradora in ('lello','hflex','bbz','manager','graiche','habitacional','oma','atipass','villagua');

revoke all on public.espelhamento_alvos_manuais from public, anon, authenticated;
grant select on public.espelhamento_alvos_manuais to authenticated;

create or replace function espelho_privado.disparar_espelhamento_manual(administradora text, codigo text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $func$
declare
  credencial text;
  resposta espelho_http.http_response;
  execucao text;
begin
  if (select auth.uid()) is distinct from '99b65524-1b1d-4f47-b6b9-09d59dca009a'::uuid
     or not coalesce((select espelho_privado.admin()), false) then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;

  if $1 = 'todas' then
    if $2 is distinct from '' then
      return jsonb_build_object('estado', 'alvo_indisponivel');
    end if;
  elsif $1 is null or $2 is null or $2 !~ '^[a-z0-9-]{1,60}$'
     or not exists (
       select 1 from public.espelhamento_alvos_manuais a
       where a.administradora = $1 and a.codigo = $2
     ) then
    return jsonb_build_object('estado', 'alvo_indisponivel');
  end if;

  if not pg_try_advisory_xact_lock(hashtextextended('espelhamento_manual:' || $1 || ':' || $2, 0)) then
    return jsonb_build_object('estado', 'envio_em_andamento');
  end if;

  select s.decrypted_secret into credencial
  from vault.decrypted_secrets s
  where s.name = 'espelhar_github_actions_token';

  if nullif(btrim(credencial), '') is null then
    return jsonb_build_object('estado', 'configuracao_pendente');
  end if;

  begin
    select * into resposta
    from espelho_http.http((
      'POST',
      'https://api.github.com/repos/gekaliacordos/gkli-espelho/actions/workflows/captar-administradoras.yml/dispatches',
      array[
        espelho_http.http_header('Authorization', 'Bearer ' || btrim(credencial)),
        espelho_http.http_header('Accept', 'application/vnd.github+json'),
        espelho_http.http_header('X-GitHub-Api-Version', '2026-03-10'),
        espelho_http.http_header('User-Agent', 'GKLI-Espelhar')
      ],
      'application/json',
      jsonb_build_object('ref', 'main', 'inputs', jsonb_build_object(
        'administradora', $1, 'condominio', $2, 'prever_agenda', false
      ))::text
    )::espelho_http.http_request);
  exception when others then
    return jsonb_build_object('estado', 'envio_nao_confirmado');
  end;

  if resposta.status = 204 then
    return jsonb_build_object('estado', 'enviado');
  end if;
  if resposta.status <> 200 then
    raise log 'Espelhamento manual recusado pelo GitHub, HTTP %', resposta.status;
    return jsonb_build_object('estado', 'github_indisponivel');
  end if;

  execucao := resposta.content::jsonb->>'workflow_run_id';
  if execucao ~ '^[0-9]{1,20}$' then
    return jsonb_build_object('estado', 'enviado', 'execucao', execucao);
  end if;
  return jsonb_build_object('estado', 'enviado');
exception when invalid_text_representation then
  return jsonb_build_object('estado', 'envio_nao_confirmado');
end
$func$;

revoke all on function espelho_privado.disparar_espelhamento_manual(text,text) from public, anon, authenticated;
grant execute on function espelho_privado.disparar_espelhamento_manual(text,text) to authenticated;

create or replace function public.espelhar_agora(administradora text, codigo text)
returns jsonb language sql security invoker set search_path = ''
as $func$
  select espelho_privado.disparar_espelhamento_manual($1, $2)
$func$;

revoke all on function public.espelhar_agora(text,text) from public, anon, authenticated;
grant execute on function public.espelhar_agora(text,text) to authenticated;

create or replace function espelho_privado.consultar_execucao_espelhamento(execucao text)
returns jsonb
language plpgsql security definer set search_path = ''
as $func$
declare
  credencial text;
  resposta espelho_http.http_response;
  dados jsonb;
  estado text;
begin
  if (select auth.uid()) is distinct from '99b65524-1b1d-4f47-b6b9-09d59dca009a'::uuid
     or not coalesce((select espelho_privado.admin()), false) then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;

  if $1 is null or $1 !~ '^[0-9]{1,20}$' then
    return jsonb_build_object('estado', 'execucao_indisponivel');
  end if;

  select s.decrypted_secret into credencial from vault.decrypted_secrets s
  where s.name = 'espelhar_github_actions_token';
  if nullif(btrim(credencial), '') is null then
    return jsonb_build_object('estado', 'execucao_indisponivel');
  end if;

  begin
    select * into resposta
    from espelho_http.http((
      'GET',
      'https://api.github.com/repos/gekaliacordos/gkli-espelho/actions/runs/' || $1,
      array[
        espelho_http.http_header('Authorization', 'Bearer ' || btrim(credencial)),
        espelho_http.http_header('Accept', 'application/vnd.github+json'),
        espelho_http.http_header('X-GitHub-Api-Version', '2026-03-10'),
        espelho_http.http_header('User-Agent', 'GKLI-Espelhar')
      ],
      null,
      null
    )::espelho_http.http_request);
    if resposta.status = 404 then
      return jsonb_build_object('estado', 'execucao_indisponivel');
    end if;
    if resposta.status <> 200 then
      return jsonb_build_object('estado', 'consulta_pendente');
    end if;
    dados := resposta.content::jsonb;
  exception when others then
    return jsonb_build_object('estado', 'consulta_pendente');
  end;

  if dados->>'path' is distinct from '.github/workflows/captar-administradoras.yml'
     or dados->>'event' is distinct from 'workflow_dispatch'
     or dados->>'head_branch' is distinct from 'main' then
    return jsonb_build_object('estado', 'execucao_indisponivel');
  end if;

  estado := case dados->>'status'
    when 'in_progress' then 'captando'
    when 'completed' then case dados->>'conclusion'
      when 'success' then 'concluido'
      when 'cancelled' then 'cancelado'
      else 'falhou'
    end
    else 'na_fila'
  end;
  return jsonb_build_object('estado', estado);
end;
$func$;

revoke all on function espelho_privado.consultar_execucao_espelhamento(text) from public, anon, authenticated;
grant execute on function espelho_privado.consultar_execucao_espelhamento(text) to authenticated;

create or replace function public.consultar_espelhamento_manual(execucao text)
returns jsonb language sql security invoker set search_path = ''
as $func$
  select espelho_privado.consultar_execucao_espelhamento($1);
$func$;

revoke all on function public.consultar_espelhamento_manual(text) from public, anon, authenticated;
grant execute on function public.consultar_espelhamento_manual(text) to authenticated;

notify pgrst, 'reload schema';
commit;
