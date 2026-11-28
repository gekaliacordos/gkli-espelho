import pg from 'pg'
import { inicioGraph, lerMensagemEscolhida, listarPiloto, paginaGraph, triar } from './graph.mjs'
import { prepararSaldo, precisaPortal } from './rascunho.mjs'

async function importar(banco, env) {
  const desde = env.KEILA_GRAPH_DESDE
  if (!Number.isFinite(Date.parse(desde))) throw Error('marco_graph_invalido')
  const { rows: [estado] } = await banco.query('select desde,url from espelho_privado.keila_safira_cursor where piloto')
  if (estado && +new Date(estado.desde) !== Date.parse(desde)) throw Error('marco_graph_alterado')
  const pagina = await paginaGraph(env, estado?.url ?? inicioGraph, desde)
  await banco.query('begin')
  try {
    for (const item of pagina.itens) {
      const mensagem = triar(item, desde)
      if (!mensagem) continue
      await registrar(banco, mensagem)
    }
    await banco.query(`insert into espelho_privado.keila_safira_cursor values (true,$1,$2)
      on conflict (piloto) do update set url=excluded.url`, [desde,pagina.cursor])
    await banco.query('commit')
  } catch (erro) {
    await banco.query('rollback')
    throw erro
  }
}

async function registrar(banco, mensagem, modo = null) {
  const { rows: unidades } = await banco.query(
    'select unidade from espelho_privado.keila_safira_contatos where email=$1 limit 2', [mensagem.email])
  const unidade = unidades.length === 1 ? unidades[0].unidade : null
  const coletar = unidade && mensagem.simples
  if (modo === 'saldo' && !coletar) return false
  if (modo === 'acompanhamento' && (!unidade || !mensagem.acompanhamento)) return false
  const rascunho = modo === 'acompanhamento'
    ? 'Olá! Recebemos sua solicitação sobre o Safira. Vamos conferir as informações e retornar com a orientação pelo atendimento.' : null
  const motivo = !unidade ? 'Conferir vínculo com a unidade.' :
    coletar ? 'Consulta de saldo ou cotas.' : 'Conferir a solicitação original no Outlook.'
  const resultado = await banco.query(`insert into public.keila_safira_atendimentos
    (mensagem_id, recebido_em, remetente, assunto, unidade, estado, solicitado, rascunho)
    values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (mensagem_id) do nothing`,
  [mensagem.id, mensagem.recebido, mensagem.email, mensagem.assunto, unidade, coletar ? 'coleta' : 'revisao',
    rascunho ? 'Conferir a solicitação administrativa antes de responder.' : motivo, rascunho])
  return resultado.rowCount === 1
}

async function homologar(banco, env) {
  const desde = env.KEILA_GRAPH_DESDE
  if (!Number.isFinite(Date.parse(desde))) throw Error('marco_graph_invalido')
  let elegiveis = 0
  let safira = 0
  const acompanhamentos = []
  for await (const itens of listarPiloto(env, desde)) {
    safira += itens.length
    for (const item of itens) {
      const mensagem = triar(item, desde)
      if (!mensagem?.simples) {
        if (mensagem?.acompanhamento) acompanhamentos.push(mensagem)
        continue
      }
      elegiveis++
      const { rows: [anterior] } = await banco.query(
        'select estado, rascunho is not null as pronto from public.keila_safira_atendimentos where mensagem_id=$1',
        [mensagem.id])
      if (anterior?.pronto ||
          ((anterior?.estado === 'coleta' || await registrar(banco, mensagem, 'saldo')) &&
          await coletar(banco, env, mensagem.id))) {
        console.log('Rascunho do Safira gravado para revisão.')
        return
      }
    }
  }
  for (const mensagem of acompanhamentos) {
    const { rows: [anterior] } = await banco.query(
      'select rascunho is not null as pronto from public.keila_safira_atendimentos where mensagem_id=$1',
      [mensagem.id])
    if (anterior?.pronto || await registrar(banco, mensagem, 'acompanhamento')) {
      console.log('Rascunho administrativo de acompanhamento gravado para revisão.')
      return
    }
  }
  console.log(`Mensagens do Safira no recorte: ${safira}. Consultas simples: ${elegiveis}. Nenhum rascunho gerado.`)
}

async function coletar(banco, env, mensagemId = null) {
  const { rows: pedidos } = await banco.query(`select mensagem_id,unidade,remetente from public.keila_safira_atendimentos
    where estado='coleta' and ($1::text is null or mensagem_id=$1) order by recebido_em limit 10`, [mensagemId])
  if (!pedidos.length) return false
  let gerouRascunho = false
  const { LELLO_SAFIRA_USUARIO: usuario, LELLO_SAFIRA_SENHA: senha } = env
  const bases = []
  for (const pedido of pedidos) {
    const { rows: [registro] } = await banco.query(`select espelho_privado.keila_safira_base($1) as base
      where (select array_agg(unidade) from espelho_privado.keila_safira_contatos where email=$2)=array[$1::text]`,
    [pedido.unidade, pedido.remetente])
    bases.push(registro?.base ?? null)
  }
  const agora = new Date().toISOString()
  let portal
  let motivoPortal = 'Posição do Espelhar com mais de sete dias. Conferir acesso ao portal antes de responder.'
  if (env.KEILA_PORTAL_ATIVO !== 'false' && usuario && senha && bases.some(base => precisaPortal(base, agora))) {
    try {
      const { coletarEspelhoLello } = await import('../captacao/lello.mjs')
      portal = await coletarEspelhoLello({ codigo: '63004', nome: 'Safira', usuario, senha, apenasCotas: true },
        AbortSignal.timeout(180000))
    } catch {
      motivoPortal = 'Portal administrativo indisponível. Conferir a posição do Espelhar antes de responder.'
    }
  }
  for (const [i, pedido] of pedidos.entries()) {
    const base = bases[i]
    const vencida = precisaPortal(base, agora)
    const verificacao = vencida && portal ? {
      consultadoEm: portal.consultadoEm, cotas: portal.cotas.filter(c => c.unidade === pedido.unidade),
    } : null
    const consultado = new Date().toISOString()
    const { motivo, rascunho } = vencida && !verificacao ? { motivo: motivoPortal } :
      prepararSaldo(base, verificacao, consultado, 'Rascunho baseado na posição do Espelhar.')
    const atualizado = await banco.query(`update public.keila_safira_atendimentos
      set estado='revisao', consultado_em=$2, evidencia=$3, rascunho=$4, solicitado=$5
      where mensagem_id=$1 and estado='coleta'`, [pedido.mensagem_id, consultado,
      { referencia: '63004', unidade: pedido.unidade, base, portal: verificacao }, rascunho ?? null, motivo])
    gerouRascunho ||= Boolean(rascunho && atualizado.rowCount)
  }
  return gerouRascunho
}

async function testarMensagemEscolhida(banco, env) {
  const mensagem = await lerMensagemEscolhida(env, 'Pendência Condomínio Safira', '2026-11-11T11:46:43Z')
  const texto = mensagem.corpo.normalize('NFD').replace(/\p{Diacritic}/gu, '')
  if (/judici|cojur|citacao|ajuiz|peticao|oficial de justica|pre.distribuicao|processo.{0,40}\d{6,}/i.test(texto))
    throw Error('graph_mensagem_judicial')
  const { rows: [anterior] } = await banco.query(
    'select estado, rascunho is not null as pronto from public.keila_safira_atendimentos where mensagem_id=$1',
    [mensagem.id])
  if (anterior?.pronto) {
    console.log('Rascunho da mensagem selecionada disponível para revisão.')
    return
  }
  const saldo = /\b(saldo|cotas?|debitos?)\b/i.test(texto) &&
    !/acordo|boleto|pagamento|comprovante|parcel|anexo|renegoci|multa|proposta|aceito/i.test(texto)
  if (saldo) {
    if (anterior?.estado !== 'coleta' && !await registrar(banco, {...mensagem, simples: true}, 'saldo'))
      throw Error('banco_mensagem_sem_vinculo_unico')
    if (await coletar(banco, env, mensagem.id)) {
      console.log('Rascunho de saldo da mensagem selecionada gravado para revisão.')
      return
    }
  }
  const rascunho = 'Olá! Recebemos sua mensagem sobre a pendência do Condomínio Safira. Vamos conferir a situação da unidade e retornar com a orientação pelo atendimento.'
  const { rowCount } = await banco.query(`
    insert into public.keila_safira_atendimentos
      (mensagem_id, recebido_em, remetente, assunto, unidade, estado, solicitado, rascunho)
    select $1,$2,$3,$4,min(unidade),'revisao','Conferir a solicitação administrativa antes de responder.',$5
    from espelho_privado.keila_safira_contatos where email=$3 having count(*)=1
    on conflict (mensagem_id) do update set estado='revisao', rascunho=excluded.rascunho
    where keila_safira_atendimentos.rascunho is null
      and keila_safira_atendimentos.unidade=excluded.unidade
      and keila_safira_atendimentos.remetente=excluded.remetente`,
  [mensagem.id, mensagem.recebido, mensagem.email, mensagem.assunto, rascunho])
  if (!rowCount) throw Error('banco_mensagem_sem_vinculo_unico')
  console.log('Rascunho de acompanhamento da mensagem selecionada gravado para revisão.')
}

async function main(env) {
  if (env.KEILA_GRAPH_ATIVO !== 'true' && env.KEILA_PROCESSAMENTO_ATIVO !== 'true') return
  if (!env.KEILA_DATABASE_URL) throw Error('banco_configuracao_incompleta')
  const banco = new pg.Client({ connectionString: env.KEILA_DATABASE_URL, connectionTimeoutMillis: 15000 })
  await banco.connect()
  try {
    const { rows: [{ reservado }] } = await banco.query(
      "select pg_try_advisory_lock(hashtext('espelhar_keila_safira')) as reservado")
    if (!reservado) throw Error('banco_piloto_em_execucao')
    if (env.KEILA_HOMOLOGACAO === 'true' && env.KEILA_MENSAGEM_6 === 'true')
      return await testarMensagemEscolhida(banco, env)
    if (env.KEILA_HOMOLOGACAO === 'true') return await homologar(banco, env)
    if (env.KEILA_GRAPH_ATIVO === 'true') await importar(banco, env)
    if (env.KEILA_PROCESSAMENTO_ATIVO === 'true') await coletar(banco, env)
  } finally {
    await banco.end()
  }
}

main(process.env).catch(erro => {
  const codigo = erro.code ?? erro.cause?.code
  const diagnostico = /^(graph|banco|marco|cursor)_[a-z_0-9]+$/.test(erro.message) ? erro.message :
    /^[A-Z0-9_]{5,40}$/.test(codigo ?? '') ? 'keila_falha_' + codigo : 'keila_execucao_interrompida'
  console.error(diagnostico)
  process.exitCode = 1
})
