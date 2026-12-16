import pg from 'pg'
import { abrirEnvioKeila, iniciarDelta, listarPiloto, paginaGraph, triar } from './graph.mjs'
import { prepararPendencia, precisaPortal } from './rascunho.mjs'
import { pedidoAutonomo } from './autonomia.mjs'

async function importar(banco, env) {
  const desde = env.KEILA_GRAPH_DESDE
  if (!Number.isFinite(Date.parse(desde))) throw Error('marco_graph_invalido')
  const { rows: [estado] } = await banco.query('select desde,url from espelho_privado.keila_safira_cursor where piloto')
  if (estado && +new Date(estado.desde) !== Date.parse(desde)) throw Error('marco_graph_alterado')
  const pagina = await paginaGraph(env, estado?.url ?? iniciarDelta(desde), desde)
  await banco.query('begin')
  try {
    for (const item of pagina.itens) {
      const mensagem = triar(item, desde)
      if (!mensagem) continue
      await registrar(banco, mensagem, null, true)
    }
    await banco.query(`insert into espelho_privado.keila_safira_cursor values (true,$1,$2)
      on conflict (piloto) do update set url=excluded.url`, [desde,pagina.cursor])
    await banco.query('commit')
  } catch (erro) {
    await banco.query('rollback')
    throw erro
  }
}

async function registrar(banco, mensagem, modo = null, nova = false) {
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
    (mensagem_id, recebido_em, remetente, assunto, unidade, estado, solicitado, rascunho, conversa_id, mensagem_texto, evidencia)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (mensagem_id) do nothing`,
  [mensagem.id, mensagem.recebido, mensagem.email, mensagem.assunto, unidade, coletar ? 'coleta' : 'revisao',
    rascunho ? 'Conferir a solicitação administrativa antes de responder.' : motivo, rascunho, mensagem.conversa, mensagem.texto, nova && coletar ? { candidataEnvio: true } : null])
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

async function coletar(banco, env, mensagemId = null, envio = null) {
  const { rows: pedidos } = await banco.query(`select mensagem_id,unidade,remetente,recebido_em,evidencia from public.keila_safira_atendimentos
    where estado='coleta' and ($1::text is null or mensagem_id=$1) order by recebido_em limit 10`, [mensagemId])
  if (!pedidos.length) return false
  let gerouRascunho = false
  const bases = []
  for (const pedido of pedidos) {
    const { rows: [registro] } = await banco.query(`select espelho_privado.keila_safira_base($1) as base
      where (select array_agg(unidade) from espelho_privado.keila_safira_contatos where email=$2)=array[$1::text]`,
    [pedido.unidade, pedido.remetente])
    bases.push(registro?.base ?? null)
  }
  const agora = new Date().toISOString()
  let portal
  const unidadesAntigas = [...new Set(pedidos.filter((_, i) => bases[i] && !bases[i].revisao &&
    precisaPortal(bases[i], agora)).map(p => p.unidade))]
  if (env.KEILA_PORTAL_ATIVO !== 'false' && unidadesAntigas.length) {
    try {
      const credenciais = env.LELLO_SAFIRA_USUARIO && env.LELLO_SAFIRA_SENHA
        ? { usuario: env.LELLO_SAFIRA_USUARIO, senha: env.LELLO_SAFIRA_SENHA }
        : JSON.parse(Buffer.from(env.ESPELHO_PORTAIS_B64 ?? '', 'base64').toString('utf8')).lello?.SAFIRA
      if (!credenciais?.usuario || !credenciais?.senha) throw Error('portal_sem_acesso')
      const { coletarEspelhoLello } = await import('../captacao/lello.mjs')
      portal = await coletarEspelhoLello({ codigo: '63004', nome: 'Safira', unidadesConsulta: unidadesAntigas,
        usuario: credenciais.usuario, senha: credenciais.senha }, AbortSignal.timeout(180000))
    } catch {
      console.log('Conciliação com a Lello indisponível. Casos encaminhados para revisão.')
    }
  }
  for (const [i, pedido] of pedidos.entries()) {
    const base = bases[i]
    const verificacao = unidadesAntigas.includes(pedido.unidade) && portal ? {
      consultadoEm: portal.consultadoEm, cotas: portal.cotas.filter(c => c.unidade === pedido.unidade),
      acordos: portal.acordos.filter(a => a.unidade === pedido.unidade),
    } : null
    const consultado = new Date().toISOString()
    const { motivo, rascunho } = prepararPendencia(base, verificacao, agora)
    let mensagem
    const idade = Date.now() - +new Date(pedido.recebido_em)
    if (envio && rascunho && pedido.evidencia?.candidataEnvio === true && idade >= 0 && idade <= 24 * 3600000) {
      const original = await envio.ler(pedido.mensagem_id).catch(() => null)
      const captado = Date.parse(base?.captadoEm)
      if (Number.isFinite(captado) && captado <= Date.parse(agora) && pedidoAutonomo(original, pedido)) mensagem = original
    }
    const atualizado = await banco.query(`update public.keila_safira_atendimentos
      set estado='revisao', consultado_em=$2, evidencia=$3, rascunho=$4, solicitado=$5
      where mensagem_id=$1 and estado='coleta'`, [pedido.mensagem_id, consultado,
      { referencia: '63004', unidade: pedido.unidade, base, portal: verificacao,
        ...(mensagem ? { envio: 'reservado' } : {}) }, rascunho ?? null,
      mensagem ? 'Envio automático reservado. Conferir antes de reenviar.' : motivo])
    if (mensagem && atualizado.rowCount) {
      const aceito = await envio.enviar(pedido.remetente, mensagem.subject, rascunho).catch(() => false)
      await banco.query(`update public.keila_safira_atendimentos set
        evidencia=jsonb_set(evidencia,'{envio}',to_jsonb($2::text)), solicitado=$3
        where mensagem_id=$1 and evidencia->>'envio'='reservado'`,
      [pedido.mensagem_id, aceito ? 'aceito_graph' : 'conferir',
        aceito ? 'Resposta automática aceita pelo Graph. ' + motivo : 'Resultado do envio a conferir. Reenvio automático bloqueado.'])
    }
    gerouRascunho ||= Boolean(rascunho && atualizado.rowCount)
  }
  return gerouRascunho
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
    if (env.KEILA_HOMOLOGACAO === 'true') return await homologar(banco, env)
    if (env.KEILA_GRAPH_ATIVO === 'true') {
      await importar(banco, env)
      console.log('Leitura da Keila e atualização do cursor concluídas.')
    }
    if (env.KEILA_PROCESSAMENTO_ATIVO === 'true') {
      const envio = env.KEILA_ENVIO_ATIVO !== 'false' && env.KEILA_GRAPH_ATIVO === 'true'
        ? await abrirEnvioKeila(env).catch(() => null) : null
      console.log(envio ? 'Transporte de resposta do Safira habilitado.' : 'Transporte de resposta indisponível. Atendimento em revisão.')
      await coletar(banco, env, null, envio)
    }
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
