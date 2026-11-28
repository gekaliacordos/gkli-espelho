begin;

create table espelho_privado.mensageria_teste_real_safira (
  canal text primary key check (canal in ('email','whatsapp')),
  flow uuid not null unique references public.mensageria_flows_safira(id),
  destino text not null,
  assunto text not null,
  mensagem text not null check (length(mensagem) between 1 and 280),
  expira_em timestamptz not null,
  aprovado_por uuid references public.espelho_usuarios(id),
  aprovado_em timestamptz,
  reservado_em timestamptz,
  whatsapp_tarefa uuid unique references espelho_privado.whatsapp_piloto_teste(id),
  smtp_resultado text check (smtp_resultado in ('aceito_smtp','recusado','incerto')),
  smtp_recibo text,
  concluido_em timestamptz
);
revoke all on espelho_privado.mensageria_teste_real_safira from public, anon, authenticated;

create function public.mensageria_teste_real_safira(aprovar text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not espelho_privado.admin() then raise insufficient_privilege; end if;
  if aprovar is not null then
    update espelho_privado.mensageria_teste_real_safira t
    set aprovado_por=auth.uid(), aprovado_em=now()
    where t.canal=aprovar and t.aprovado_em is null and t.expira_em>now() and t.reservado_em is null
      and exists (select 1 from public.mensageria_flows_safira f where f.id=t.flow and f.canal=t.canal
        and f.estado='simulado' and exists (select 1 from public.mensageria_carteiras() c
          where c.carteira_id=f.carteira_id and c.condominio_id=f.condominio_id));
    if not found then raise exception 'teste_real_indisponivel'; end if;
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'flow',t.flow,'canal',t.canal,'destino',t.destino,'assunto',t.assunto,'mensagem',t.mensagem,
    'aprovado_em',t.aprovado_em,'expira_em',t.expira_em,
    'estado',coalesce(t.smtp_resultado,w.estado,case when t.reservado_em is not null then 'reservado'
      when t.expira_em<=now() then 'expirado' when t.aprovado_em is not null then 'aprovado' else 'revisao' end),
    'recibo',coalesce(t.smtp_recibo,w.recibo)
  ) order by t.canal)
  from espelho_privado.mensageria_teste_real_safira t
  left join espelho_privado.whatsapp_piloto_teste w on w.id=t.whatsapp_tarefa
  join public.mensageria_flows_safira f on f.id=t.flow
  where exists (select 1 from public.mensageria_carteiras() c
    where c.carteira_id=f.carteira_id and c.condominio_id=f.condominio_id)), '[]'::jsonb);
end
$$;
revoke all on function public.mensageria_teste_real_safira(text) from public, anon, authenticated;
grant execute on function public.mensageria_teste_real_safira(text) to authenticated;

-- Invocada apenas pela operação supervisionada. A agenda de simulação não chama esta rotina.
create function espelho_privado.mensageria_reservar_teste_real_safira(email text, telefone text)
returns jsonb language plpgsql set search_path = '' as $$
declare
  teste_email espelho_privado.mensageria_teste_real_safira%rowtype;
  teste_whatsapp espelho_privado.mensageria_teste_real_safira%rowtype;
  smtp jsonb;
  tarefa uuid;
begin
  if email is null or telefone is null then raise exception 'destinos_incorretos'; end if;
  select * into strict teste_email from espelho_privado.mensageria_teste_real_safira t where t.canal='email' for update;
  select * into strict teste_whatsapp from espelho_privado.mensageria_teste_real_safira t where t.canal='whatsapp' for update;
  if teste_email.destino<>email or teste_whatsapp.destino<>telefone then raise exception 'destinos_incorretos'; end if;
  if teste_email.reservado_em is not null or teste_whatsapp.reservado_em is not null then raise exception 'teste_ja_reservado'; end if;
  if teste_email.aprovado_em is null or teste_whatsapp.aprovado_em is null
    or not exists (select 1 from public.espelho_usuarios u where u.id=teste_email.aprovado_por and u.administrador)
    or not exists (select 1 from public.espelho_usuarios u where u.id=teste_whatsapp.aprovado_por and u.administrador)
    or least(teste_email.expira_em,teste_whatsapp.expira_em)<=now() then raise exception 'aguarda_aprovacoes'; end if;
  if not exists (select 1 from espelho_privado.whatsapp_piloto p
    where p.estado='conectado' and p.atualizado_em>now()-interval '45 seconds')
    then raise exception 'whatsapp_aguarda_pareamento'; end if;
  select v.decrypted_secret::jsonb into smtp from vault.decrypted_secrets v where v.name='mensageria_safira_smtp_gekali';
  if smtp->>'host' is distinct from 'smtp.office365.com' or smtp->>'porta' is distinct from '587'
    or nullif(smtp->>'usuario','') is null or nullif(smtp->>'senha','') is null
    or smtp->>'remetente' is distinct from 'keila@gekali.com.br'
    then raise exception 'smtp_indisponivel'; end if;
  insert into espelho_privado.whatsapp_piloto_teste(numero,mensagem,expira_em)
    values (teste_whatsapp.destino,teste_whatsapp.mensagem,least(teste_whatsapp.expira_em,now()+interval '5 minutes'))
  returning id into tarefa;
  update espelho_privado.mensageria_teste_real_safira t
  set reservado_em=now(), whatsapp_tarefa=case when t.canal='whatsapp' then tarefa end;
  return jsonb_build_object('smtp',smtp,'destino',teste_email.destino,'assunto',teste_email.assunto,
    'mensagem',teste_email.mensagem,'flow',teste_email.flow);
end
$$;
revoke all on function espelho_privado.mensageria_reservar_teste_real_safira(text,text) from public, anon, authenticated;
notify pgrst, 'reload schema';
commit;
