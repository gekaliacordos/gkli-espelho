const caixa = 'keila@gekali.com.br'
const pasta = '/v1.0/users/' + caixa + '/mailFolders/inbox/messages'
const prefixo = pasta + '/delta'
const campos = 'id,subject,from,receivedDateTime,isDraft,hasAttachments,bodyPreview'
const origem = 'https://graph.microsoft.com'
export const inicioGraph = origem + prefixo + '?' + new URLSearchParams({
  '$select': campos,
})

export function validarCursor(endereco, caminho = prefixo) {
  const url = new URL(endereco)
  if (url.origin !== origem || decodeURIComponent(url.pathname).toLowerCase() !== caminho.toLowerCase()
      || url.username || url.password || url.hash) throw Error('cursor_fora_do_escopo')
  return url.href
}

export function triar(item, desde) {
  const email = item.from?.emailAddress?.address?.trim().toLowerCase()
  const assunto = item.subject?.trim()
  if (item['@removed'] || item.isDraft || !email || email === caixa || !assunto || !/\bsafira\b/i.test(assunto)
      || !item.id || !Number.isFinite(Date.parse(item.receivedDateTime))
      || Date.parse(item.receivedDateTime) < Date.parse(desde)) return null
  const texto = [assunto, item.bodyPreview].join(' ').normalize('NFD').replace(/\p{Diacritic}/gu, '')
  const simples = item.hasAttachments === false && /\b(saldo|cotas?|debitos?)\b/i.test(assunto.normalize('NFD').replace(/\p{Diacritic}/gu, ''))
    && !/acordo|boleto|pagamento|comprovante|judicial|parcel|anexo|renegoci|multa|proposta|aceito/i.test(texto)
  const assuntoNormalizado = assunto.normalize('NFD').replace(/\p{Diacritic}/gu, '')
  const acompanhamento = item.hasAttachments === false &&
    /\b(saldo|cotas?|debitos?|boletos?|pagamento|negociacao|acordo|parcelas?|quitacao)\b/i.test(assuntoNormalizado) &&
    !/judici|processo|cojur|citacao|execucao|ajuiz|peticao|oficial de justica|pre.distribuicao/i.test(texto)
  return { id: item.id, email, assunto, recebido: item.receivedDateTime, simples, acompanhamento }
}

async function json(url, options) {
  const resposta = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(25000) })
  if (!resposta.ok) throw Error('graph_http_' + resposta.status)
  return resposta.json()
}

async function tokenGraph(env) {
  if (!/^[a-z\d.-]+$/i.test(env.KEILA_GRAPH_TENANT_ID ?? '') ||
    !env.KEILA_GRAPH_CLIENT_ID || !env.KEILA_GRAPH_CLIENT_SECRET) throw Error('graph_configuracao_incompleta')
  const token = await json('https://login.microsoftonline.com/' + env.KEILA_GRAPH_TENANT_ID + '/oauth2/v2.0/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.KEILA_GRAPH_CLIENT_ID,
      client_secret: env.KEILA_GRAPH_CLIENT_SECRET, scope: origem + '/.default' }),
  })
  if (!token.access_token) throw Error('graph_token_ausente')
  return token.access_token
}

export async function verificarGraph(env) {
  await json(origem + '/v1.0/users/' + caixa + '/mailFolders/inbox/messages?$top=1&$select=id', {
    headers: { Authorization: 'Bearer ' + await tokenGraph(env) },
  })
}

export async function paginaGraph(env, cursor, desde) {
  const headers = {
    Authorization: 'Bearer ' + await tokenGraph(env), Prefer: 'IdType="ImmutableId", odata.maxpagesize=50',
  }
  const pagina = await json(validarCursor(cursor), { headers })
  if (!Array.isArray(pagina.value)) throw Error('graph_pagina_invalida')
  const proxima = validarCursor(pagina['@odata.nextLink'] ?? pagina['@odata.deltaLink'])
  await conferirCorpos(pagina.value, desde, headers)
  return { itens: pagina.value, cursor: proxima }
}

export async function* listarPiloto(env, desde) {
  const headers = { Authorization: 'Bearer ' + await tokenGraph(env), Prefer: 'IdType="ImmutableId"' }
  const parametros = new URLSearchParams({
    '$select': campos, '$top': '75', '$filter': 'receivedDateTime ge ' + new Date(desde).toISOString(),
    '$orderby': 'receivedDateTime desc',
  })
  let endereco = origem + pasta + '?' + parametros
  for (let i = 0; endereco && i < 8; i++) {
    const pagina = await json(validarCursor(endereco, pasta), { headers })
    if (!Array.isArray(pagina.value)) throw Error('graph_pagina_invalida')
    const itens = pagina.value.filter(item => triar(item, desde))
    await conferirCorpos(itens, desde, headers, true)
    yield itens
    endereco = pagina['@odata.nextLink']
  }
}

async function conferirCorpos(itens, desde, headers, incluirAcompanhamento = false) {
  for (const item of itens) {
    const mensagem = triar(item, desde)
    if (!mensagem?.simples && !(incluirAcompanhamento && mensagem?.acompanhamento)) continue
    try {
      const individual = await json(origem + '/v1.0/users/' + caixa + '/messages/' +
        encodeURIComponent(item.id) + '?$select=uniqueBody', {
        headers: { ...headers, Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' },
      })
      const corpo = individual.uniqueBody
      if (corpo?.contentType?.toLowerCase() !== 'text' || !corpo?.content?.trim() ||
          corpo.content.length > 12000) item.hasAttachments = true
      else item.bodyPreview = corpo.content
    } catch (erro) {
      if (erro.message !== 'graph_http_404') throw erro
      item.hasAttachments = true
    }
  }
}

export async function lerMensagemEscolhida(env, assunto, recebido) {
  const instante = Date.parse(recebido)
  const headers = { Authorization: 'Bearer ' + await tokenGraph(env),
    Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }
  const filtro = new URLSearchParams({ '$select': campos,
    '$filter': 'receivedDateTime ge ' + new Date(instante).toISOString() +
      ' and receivedDateTime lt ' + new Date(instante + 1000).toISOString() })
  const pagina = await json(origem + pasta + '?' + filtro, { headers })
  if (!Array.isArray(pagina.value) || pagina['@odata.nextLink']) throw Error('graph_resultado_ambiguo')
  const itens = pagina.value.filter(item => item.subject === assunto && Date.parse(item.receivedDateTime) === instante)
  if (itens.length !== 1 || !triar(itens[0], recebido)) throw Error('graph_mensagem_escolhida_indisponivel')
  const [item] = itens
  if (item.hasAttachments !== false) throw Error('graph_mensagem_escolhida_com_anexo')
  const individual = await json(origem + '/v1.0/users/' + caixa + '/messages/' +
    encodeURIComponent(item.id) + '?$select=uniqueBody', { headers })
  const corpo = individual.uniqueBody
  if (corpo?.contentType?.toLowerCase() !== 'text' || !corpo.content?.trim() || corpo.content.length > 12000)
    throw Error('graph_corpo_indisponivel')
  return { ...triar(item, recebido), corpo: corpo.content }
}
