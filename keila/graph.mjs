const caixa = 'keila@gekali.com.br'
const prefixo = '/v1.0/users/' + caixa + '/mailFolders/inbox/messages/delta'
const origem = 'https://graph.microsoft.com'
export const inicioGraph = origem + prefixo + '?' + new URLSearchParams({
  '$select': 'id,subject,from,receivedDateTime,isDraft,hasAttachments,bodyPreview',
})

export function validarCursor(endereco) {
  const url = new URL(endereco)
  if (url.origin !== origem || decodeURIComponent(url.pathname).toLowerCase() !== prefixo.toLowerCase()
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
  return { id: item.id, email, assunto, recebido: item.receivedDateTime, simples }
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
  for (const item of pagina.value) {
    if (!triar(item, desde)?.simples) continue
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
  return { itens: pagina.value, cursor: proxima }
}
