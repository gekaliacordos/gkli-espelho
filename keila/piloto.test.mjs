import test from 'node:test'
import assert from 'node:assert/strict'
import { inicioGraph, cursorRetornado, validarCursor, triar, paginaGraph } from './graph.mjs'
import { prepararSaldo, prepararPendencia, precisaPortal } from './rascunho.mjs'

const mensagem = {
  id: 'IdImutavel', subject: 'Safira - consulta de saldo', hasAttachments: false,
  from: { emailAddress: { address: ' TESTE@EXAMPLE.COM ' } }, receivedDateTime: '2026-11-28T15:00:00Z',
}
test('triagem limita Safira e encaminha anexos e parcelamento para revisão', () => {
  assert.equal(triar(mensagem, '2026-11-28').email, 'teste@example.com')
  assert.equal(triar(mensagem, '2026-11-28').simples, true)
  assert.equal(triar({ ...mensagem, hasAttachments: true }, '2026-11-28').simples, false)
  assert.equal(triar({ ...mensagem, bodyPreview: 'Gostaria de parcelar.' }, '2026-11-28').simples, false)
  assert.equal(triar({ ...mensagem, subject: 'Saldo outro condomínio' }, '2026-11-28'), null)
  assert.equal(triar(mensagem, '2026-11-29'), null)
})
test('acompanhamento do piloto exige assunto administrativo e exclui conteúdo judicial ou anexos', () => {
  const pedido = { ...mensagem, subject: 'Safira - boleto' }
  assert.equal(triar(pedido, '2026-11-28').acompanhamento, true)
  assert.equal(triar({ ...pedido, bodyPreview: 'O processo judicial segue em andamento.' }, '2026-11-28').acompanhamento, false)
  assert.equal(triar({ ...pedido, hasAttachments: true }, '2026-11-28').acompanhamento, false)
})
test('cursor preserva token opaco e recusa outros recursos', () => {
  const pagina = inicioGraph + '&$skiptoken=abc%2B12'
  assert.equal(validarCursor(pagina), pagina)
  assert.throws(() => validarCursor(pagina.replace('graph.microsoft.com', 'example.com')))
  assert.throws(() => validarCursor(pagina.replace('keila@', 'financeiro@')))
  assert.equal(cursorRetornado("https://graph.microsoft.com/v1.0/users('keila%40gekali.com.br')/mailFolders('inbox')/messages/delta?$deltatoken=a%2Bb"),
    'https://graph.microsoft.com/v1.0/users/keila@gekali.com.br/mailFolders/inbox/messages/delta?$deltatoken=a%2Bb')
  assert.throws(() => cursorRetornado(pagina.replace('graph.microsoft.com', 'example.com')))
})
test('Graph usa leitura com IDs imutáveis e aceita página vazia', async t => {
  const cursor = inicioGraph + '&$deltatoken=abc'
  const mock = t.mock.method(globalThis, 'fetch', async (url, opcoes) => {
    if (url.startsWith('https://login.microsoftonline.com/')) return Response.json({ access_token: 'teste' })
    assert.equal(url, inicioGraph)
    assert.match(opcoes.headers.Prefer, /ImmutableId/)
    assert.equal(opcoes.redirect, 'error')
    return Response.json({ value: [], '@odata.deltaLink': cursor })
  })
  assert.deepEqual(await paginaGraph({ KEILA_GRAPH_TENANT_ID:'example.com',
    KEILA_GRAPH_CLIENT_ID:'teste', KEILA_GRAPH_CLIENT_SECRET:'teste' }, inicioGraph), { itens: [], cursor })
  assert.equal(mock.mock.callCount(), 2)
})
test('consulta portal só após sete dias completos', () => {
  const base = { captadoEm: '2026-11-21T12:00:00Z' }
  assert.equal(precisaPortal(base, '2026-11-28T12:00:00Z'), false)
  assert.equal(precisaPortal(base, '2026-11-28T12:00:01Z'), true)
  assert.equal(precisaPortal({ ...base, revisao: true }, '2026-11-29T12:00:00Z'), true)
})
test('concilia recibos, vencimentos e valores e sinaliza divergência', () => {
  const agora = '2026-11-28T12:00:00Z'
  const cota = { recibo:'90000001', vencimento:'2026-10-10', valores:[10300] }
  const base = { captadoEm: '2026-11-21T12:00:00Z', cotas: [cota] }
  assert.match(prepararSaldo(base, null, agora).rascunho, /103,00/)
  assert.match(prepararSaldo(base, { cotas: [cota] }, agora).motivo, /conciliadas/)
  assert.equal(prepararSaldo(base, { cotas: [] }, agora).rascunho, undefined)
  assert.equal(prepararSaldo({ ...base, revisao: true }, null, agora).rascunho, undefined)
})

test('pendência do Safira gera cotas, parcelas pagas e a pagar com posição recente', () => {
  const pendencia = { ...mensagem, subject: 'Pendência Condomínio Safira' }
  assert.equal(triar(pendencia, '2026-11-28').simples, true)
  assert.equal(triar({ ...pendencia, bodyPreview: 'Processo judicial.' }, '2026-11-28').simples, false)
  assert.equal(triar({ ...pendencia, subject: 'Não é possível entregar: ' + pendencia.subject }, '2026-11-28'), null)
  const agora = '2026-11-28T20:20:00Z'
  const acordo = { numero: '1414652', situacao: 'Em Andamento', tipo: 'Amigável', pago: 500, saldo: 87366, total: 87866,
    parcelas: [
      { numero: 1, valor: 500, situacao: 'Contabilizado', vencimento: '2026-10-30', pagamento: '2026-10-30' },
      { numero: 2, valor: 87366, situacao: 'Pendente', vencimento: '2026-11-30' },
    ] }
  const base = { captadoEm: '2026-11-24T22:17:52Z', cotas: [], acordos: [acordo] }
  const { rascunho } = prepararPendencia(base, null, agora)
  assert.match(rascunho, /Não constam cotas em aberto/)
  assert.match(rascunho, /Paga em 30\/10\/2026/)
  assert.match(rascunho, /873,66.*Pendente.*30\/11\/2026/)
  const antiga = { ...base, captadoEm: '2026-11-20T10:00:00Z' }
  assert.equal(prepararPendencia(antiga, null, agora).rascunho, undefined)
  assert.match(prepararPendencia(antiga, { ...base, consultadoEm: agora }, agora).motivo, /conciliadas/)
  assert.match(prepararPendencia(antiga, { ...base, acordos: [] }, agora).motivo, /Divergência/)
})

test('autonomia aceita só pedidos de posição e remetente autenticado da unidade', async () => {
  const { pedidoAutonomo } = await import('./autonomia.mjs')
  const pedido = { unidade: '200077', remetente: 'morador@example.com' }
  const from = { emailAddress: { address: pedido.remetente } }
  const item = { subject: 'Safira - parcelas do acordo', from, sender: from, isDraft: false, hasAttachments: false,
    uniqueBody: { contentType: 'text', content: 'Gostaria de consultar as parcelas do acordo da unidade 200077.' },
    internetMessageHeaders: [{ name: 'Authentication-Results', value: 'mx; dmarc=pass action=none header.from=example.com;' }] }
  assert.equal(pedidoAutonomo(item, pedido), true)
  assert.equal(pedidoAutonomo(item, { ...pedido, unidade: '200076' }), false)
  assert.equal(pedidoAutonomo({ ...item, internetMessageHeaders: [] }, pedido), false)
  assert.equal(pedidoAutonomo({ ...item, replyTo: [mensagem.from] }, pedido), false)
  assert.equal(pedidoAutonomo({ ...item, uniqueBody: { ...item.uniqueBody,
    content: item.uniqueBody.content + ' Quero uma proposta.' } }, pedido), false)
})
