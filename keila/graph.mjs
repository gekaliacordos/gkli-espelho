import { assuntoAutonomo } from './autonomia.mjs'

const caixa = 'keila@gekali.com.br'
const pasta = '/v1.0/users/' + caixa + '/mailFolders/inbox/messages'
const prefixo = pasta + '/delta'
const campos = 'id,conversationId,subject,from,receivedDateTime,isDraft,hasAttachments,bodyPreview'
const origem = 'https://graph.microsoft.com'
export const inicioGraph = origem + prefixo + '?' + new URLSearchParams({
  '$select': campos,
})

export function iniciarDelta(desde) {
  const url = new URL(inicioGraph)
  url.searchParams.set('$filter', 'receivedDateTime ge ' + new Date(desde).toISOString())
  return url.href
}

export function validarCursor(endereco, caminho = prefixo) {
  const url = new URL(endereco)
  if (url.origin !== origem || decodeURIComponent(url.pathname).toLowerCase() !== caminho.toLowerCase()
      || url.username || url.password || url.hash) throw Error('cursor_fora_do_escopo')
  return url.href
}

export function cursorRetornado(endereco) {
  const url = new URL(endereco)
  const tokens = [...url.searchParams.keys()].filter(k => /^\$(?:skip|delta)token$/i.test(k))
  if (url.origin !== origem || url.username || url.password || url.hash || tokens.length !== 1 ||
      !url.searchParams.get(tokens[0])) throw Error('cursor_fora_do_escopo')
  // O Graph pode devolver a pasta em sintaxe OData. O único alvo permitido é a Caixa de Entrada da Keila.
  return validarCursor(origem + prefixo + url.search)
}

export function triar(item, desde) {
  const email = item.from?.emailAddress?.address?.trim().toLowerCase()
  const assunto = item.subject?.trim()
  if (/^\s*(?:n[aã]o [eé] poss[ií]vel entregar|undeliverable|delivery status notification):/i.test(assunto ?? '') || item['@removed'] || item.isDraft || !email || email === caixa || !assunto || !/\bsafira\b/i.test(assunto)
      || !item.id || !Number.isFinite(Date.parse(item.receivedDateTime))
      || Date.parse(item.receivedDateTime) < Date.parse(desde)) return null
  const texto = [assunto, item.bodyPreview].join(' ').normalize('NFD').replace(/\p{Diacritic}/gu, '')
  const assuntoNormalizado = assunto.normalize('NFD').replace(/\p{Diacritic}/gu, '')
  const judicial = /\bjudici|processo|cojur|citacao|execucao|ajuiz|peticao|oficial de justica|pre.distribuicao/i.test(texto)
  const pendencia = /\b(?:pendencias?|regularizacao)\b/i.test(assuntoNormalizado)
  const simples = item.hasAttachments === false && !judicial && (pendencia || (assuntoAutonomo(assunto) && /parcelas do acordo/i.test(assunto) && !/proposta|renegoci|parcelar|aceito/i.test(texto)) ||
    (/\b(saldo|cotas?|debitos?)\b/i.test(assuntoNormalizado) &&
    !/acordo|boleto|pagamento|comprovante|parcel|anexo|renegoci|multa|proposta|aceito/i.test(texto)))
  const acompanhamento = item.hasAttachments === false &&
    /\b(saldo|cotas?|debitos?|boletos?|pagamento|negociacao|acordo|parcelas?|quitacao)\b/i.test(assuntoNormalizado) &&
    !judicial
  return { id: item.id, email, assunto, recebido: item.receivedDateTime, simples, acompanhamento,
    conversa: item.conversationId ?? null, texto: item.bodyPreview?.trim().slice(0, 12000) || null }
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
  const proxima = cursorRetornado(pagina['@odata.nextLink'] ?? pagina['@odata.deltaLink'])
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
    if (!mensagem) continue
    const conferirCorpo = mensagem.simples || (incluirAcompanhamento && mensagem.acompanhamento)
    if (item.conversationId && !conferirCorpo) continue
    try {
      const individual = await json(origem + '/v1.0/users/' + caixa + '/messages/' +
        encodeURIComponent(item.id) + (conferirCorpo ? '?$select=uniqueBody,conversationId' : '?$select=conversationId'), {
        headers: { ...headers, Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' },
      })
      item.conversationId ||= individual.conversationId
      if (!conferirCorpo) continue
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

export async function lerRespostaTesteSafira(env) {
  const headers = { Authorization: 'Bearer ' + await tokenGraph(env), Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }
  const url = new URL(origem + pasta)
  url.searchParams.set('$filter', "receivedDateTime ge 2026-11-29T13:13:43Z and from/emailAddress/address eq 'julio.baia@gekali.com.br'")
  url.searchParams.set('$select', 'id,subject,from,receivedDateTime,isDraft')
  url.searchParams.set('$top', '50')
  const lista = await json(url, { headers })
  const respostas = []
  for (const item of lista.value) {
    if (item.isDraft || item.from?.emailAddress?.address?.toLowerCase() !== 'julio.baia@gekali.com.br' ||
        !/^(?:(?:re|res):\s*)+\[TESTE KEILA\] Safira · opções para a cota em aberto$/iu.test(item.subject?.trim() ?? '')) continue
    const mensagem = await json(origem + pasta + '/' + encodeURIComponent(item.id) + '?$select=uniqueBody,internetMessageHeaders', { headers })
    const original = '<safira-teste-6168f3b9bf6446d5ae7d17ab6183b249@gekali.com.br>'
    if (!mensagem.internetMessageHeaders?.some(h => /^(in-reply-to|references)$/i.test(h.name) && h.value?.includes(original))) continue
    if (mensagem.uniqueBody?.contentType?.toLowerCase() !== 'text' || !mensagem.uniqueBody.content?.trim()) continue
    respostas.push({ id: item.id, recebido: item.receivedDateTime, corpo: mensagem.uniqueBody.content.trim().slice(0, 8000) })
  }
  return respostas
}

// O envio parte da caixa da Keila e usa exclusivamente o remetente conferido.
export async function abrirEnvioKeila(env) {
  const token = await tokenGraph(env)
  let roles
  try {
    roles = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).roles
  } catch {
    return null
  }
  // A função Application Mail.Send do Exchange RBAC é aplicada à caixa e
  // não consta no token. Uma permissão Entra de envio no token seria aditiva.
  if (Array.isArray(roles) && roles.includes('Mail.Send')) return null
  const headers = { Authorization: 'Bearer ' + token, Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }
  const mensagens = origem + '/v1.0/users/' + caixa + '/messages/'
  async function enviar(destino, assunto, texto) {
    const resposta = await fetch(origem + '/v1.0/users/' + caixa + '/sendMail', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25_000),
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { subject: assunto,
        body: { contentType: 'Text', content: texto },
        toRecipients: [{ emailAddress: { address: destino } }] } }),
    })
    return resposta.status === 202
  }

  return {
    ler: id => json(mensagens + encodeURIComponent(id) +
      '?$select=id,from,sender,replyTo,subject,receivedDateTime,uniqueBody,hasAttachments,isDraft,internetMessageHeaders', { headers }),
    enviar: (destino, assunto, texto) => enviar(destino, 'Re: ' + assunto, texto),
    enviarAviso: enviar,
  }
}
