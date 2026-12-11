import { chromium } from 'playwright'
import parsePdf from 'pdf-parse/lib/pdf-parse.js'
import { centavos } from './condopro.mjs'

const origem = 'https://apps.habita.com.br'
const servidoresOutlook = new Set([
  'https://outlook.office.com',
  'https://outlook.office365.com',
  'https://outlook.cloud.microsoft',
])
const origemMicrosoft = 'https://login.microsoftonline.com'
export const alvosHabitacional = [
  ['3118', 'MAIS ESTILO & DESIGN MORUMBI', 'Residencial Mais Estilo & Design Morumbi'],
  ['3145', 'METROCASA MORUMBI', 'Residencial Metrocasa Morumbi'],
  ['3132', 'IL FARO', 'Il Faro'],
]
const moeda = /(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2}/g
const valores = texto => [...texto.matchAll(moeda)].map(m => centavos(m[0]))
const unidade = (bloco, numero) => bloco === '0' ? numero : bloco + ' / ' + numero
const chave = cota => cota.unidade + ':' + cota.recibo
const data = texto => '20' + texto.slice(6) + '-' + texto.slice(3, 5) + '-' + texto.slice(0, 2)

function conferirIdentidade(texto, [codigo, nome]) {
  const ids = [...texto.matchAll(/(?:^|Condomínio:\s*)(\d{4}) - (.*?)CNPJ:/gm)]
  const normalizarNome = valor => valor.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().replace(/\s+/g, ' ').toUpperCase()
  if (!ids.length || ids.some(m => m[1] !== codigo || normalizarNome(m[2]) !== normalizarNome(nome))) {
    throw Error('Identidade do PDF divergente.')
  }
}

function lerCotas(texto, alvo) {
  conferirIdentidade(texto, alvo)
  const recibos = []
  let atual, id
  for (const linha of texto.split('\n')) {
    const un = linha.match(/^Bloco:\s*(\S+).*?Unidade:\s*(\S+)/i)
    const boleto = linha.match(/^(\d{8})([\d.]+,\d{2})(\d{2}\/\d{2}\/\d{2})(.*)$/)
    if ((un || boleto || /Total da Unidade:|Total Geral:/.test(linha)) && atual) {
      recibos.push(atual)
      atual = null
    }
    if (un) id = unidade(un[1], un[2])
    if (boleto) {
      const m = [...boleto[4].matchAll(moeda)]
      if (!id || m.length < 4) throw Error('Colunas de inadimplência incompletas.')
      const marca = boleto[4].slice(m[3].index + m[3][0].length).match(/^(AE|AJ|A|J|P)/)?.[1]
      atual = {
        unidade: id, recibo: boleto[1], vencimento: data(boleto[3]), marcacaoOrigem: marca,
        garantidora: /cedido GARANTIDORA/i.test(linha), subtotal: false,
        valores: [m[3][0], m[2][0], m[1][0], m[0][0], boleto[2]].map(centavos),
      }
    } else if (/Total do boleto:/i.test(linha)) {
      if (!atual) throw Error('Subtotal sem recibo.')
      recibos.push({ ...atual, subtotal: true, valores: valores(linha) })
      atual = null
    }
  }
  if (atual) throw Error('Recibo sem fechamento.')
  const idRecibo = cota => chave(cota) + ':' + cota.vencimento
  const subtotais = new Set(recibos.filter(c => c.subtotal).map(idRecibo))
  const limpos = recibos.filter(c => c.subtotal || !subtotais.has(idRecibo(c)))
  const unidades = [...new Set(limpos.map(c => c.unidade))]
  const total = texto.match(/Quantidade de Unidades inadimplentes do Condomínio:\s*(\d+)Total Geral:(.+)/)
  const esperado = valores(total?.[2] ?? '')
  const soma = limpos.reduce((s, c) => s.map((v, i) => v + c.valores[i]), [0, 0, 0, 0, 0])
  if (unidades.length !== Number(total?.[1]) || new Set(limpos.map(idRecibo)).size !== limpos.length
      || esperado.length !== 5 || limpos.some(c => c.valores.length !== 5)
      || esperado.some((v, i) => v !== soma[i])) throw Error('Totais da inadimplência divergentes.')
  return { unidades, contatos: [], cotas: limpos.map(({ subtotal, ...cota }) => cota) }
}

function lerAcordos(texto, alvo) {
  conferirIdentidade(texto, alvo)
  const acordos = new Map()
  let id, atual, composicao
  for (const linha of texto.split('\n').map(s => s.trim())) {
    const un = linha.match(/^Bloco:\s*(\S+).*?Unidade:\s*(\S+)/i)
    if (un) id = unidade(un[1], un[2])
    const proc = linha.match(/^Processo:\s*(\d+)\s*•\s*Gerado em:\s*(\d{2}\/\d{2}\/\d{2})\s*•\s*Tipo:\s*([A-Z]+)\s*-\s*(.*?)Período de:\s*(\d{2}\/\d{2}\/\d{2})\s+até\s+(\d{2}\/\d{2}\/\d{2})/i)
    if (proc) {
      atual = acordos.get(proc[1]) ?? {
        numero: proc[1], unidade: id, dataPosicao: data(proc[2]), tipoOrigem: proc[3] + ' - ' + proc[4].trim(),
        situacao: 'Em andamento', periodoNegociado: { inicio: data(proc[5]), fim: data(proc[6]) }, cotas: [],
      }
      if (!id || atual.unidade !== id) throw Error('Unidade do acordo divergente.')
      acordos.set(proc[1], atual)
      continue
    }
    if (/^BoletoTotalJuros/i.test(linha)) composicao = true
    if (/^Parcelamento|^Total geral do processo:/i.test(linha)) composicao = false
    const total = linha.match(/^Total geral do processo:([\d.,]+)$/i)
    if (total) {
      if (!atual || atual.total !== undefined) throw Error('Subtotal de acordo inválido.')
      atual.total = centavos(total[1])
    }
    const boleto = linha.match(/^(\d{8})(?=\d)/)
    if (composicao && boleto && atual && !atual.cotas.some(c => c.recibo === boleto[1])) atual.cotas.push({ recibo: boleto[1] })
  }
  if (acordos.size !== (texto.match(/Total geral do processo:/g) ?? []).length
      || [...acordos.values()].some(a => !Number.isInteger(a.total) || !a.cotas.length)) throw Error('Grade de acordos incompleta.')
  if (!acordos.size && !/nenhum acordo|não (?:há|existem) acordos/i.test(texto)) throw Error('Ausência de acordos não confirmada.')
  return [...acordos.values()]
}

function conciliar(cotas, acordos) {
  const indice = new Map()
  for (const acordo of acordos) {
    for (const recibo of acordo.cotas) {
      const k = chave({ unidade: acordo.unidade, ...recibo })
      indice.set(k, [...(indice.get(k) ?? []), acordo.numero])
    }
  }
  const abertas = [], vinculadas = [], pendentes = [], garantidora = []
  for (const cota of cotas.cotas) {
    const nomes = indice.get(chave(cota)) ?? []
    if (nomes.length === 1) vinculadas.push({ ...cota, acordoOrigem: nomes[0], fonteVinculo: 'Unidade e recibo na composição do acordo' })
    else if (nomes.length > 1 || cota.marcacaoOrigem?.startsWith('A')) pendentes.push(cota)
    else if (cota.garantidora && cota.valores.at(-1) === 1) garantidora.push(cota)
    else abertas.push(cota)
  }
  return { ...cotas, cotas: abertas, cotasEmAcordoNoRelatorio: vinculadas, cotasConciliacaoPendente: pendentes, referenciasGarantidora: garantidora,
    totalInadimplencia: cotas.cotas.reduce((s, c) => s + c.valores.at(-1), 0) }
}

const assuntoHabita = /\bEnvio de Token\b/i
const remetenteHabita = 'paravoce@habita.com.br'
const trechoToken = /concluir o login:\s*\d{4,8}\b/i
const naListaHabitacional = url => url.origin === origem && /\/CondominioLista\/?$/i.test(url.pathname)

async function abrirCaixaOutlook(caixa) {
  const url = new URL(caixa.url())
  if (!servidoresOutlook.has(url.origin)) throw Error('Origem da caixa de entrada divergente.')
  await caixa.goto(new URL('/mail/0/inbox/', url).href, { waitUntil: 'domcontentloaded' })
  const busca = caixa.getByRole('searchbox')
    .or(caixa.getByPlaceholder(/Pesquisar|Pesquisa|Search/i))
    .or(caixa.locator('input#searchBoxId, [role=search] input')).filter({ visible: true }).first()
  await busca.waitFor({ timeout: 45_000 })
  if (!servidoresOutlook.has(new URL(caixa.url()).origin)) throw Error('Origem da caixa de entrada divergente.')
  return busca
}

async function listarMensagensHabita(caixa, busca) {
  if (!servidoresOutlook.has(new URL(caixa.url()).origin)) throw Error('Origem da caixa de entrada divergente.')
  await busca.fill('from:' + remetenteHabita + ' subject:"Envio de Token"')
  await busca.press('Enter')
  const linhas = caixa.locator('[role=option], [role=listitem], [role=row], [data-convid]')
    .filter({ hasText: assuntoHabita }).filter({ visible: true })
  const semResultados = caixa.getByText(/^(?:Nenhum resultado|Não (?:encontramos|foram encontrados) resultados|No results|We couldn.t find anything)/i)
  await linhas.or(semResultados).filter({ visible: true }).first().waitFor({ timeout: 12_000 }).catch(() => {})
  const chaves = await linhas.evaluateAll(itens => itens.map(item => [
    item.getAttribute('data-convid'),
    item.querySelector('time')?.getAttribute('datetime'),
    item.innerText.replace(/\s+/g, ' ').trim(),
  ].filter(Boolean).join('\n')))
  return { linhas, chaves }
}

async function lerCodigoDaMensagem(caixa, linha, codigoAnterior) {
  await linha.click()
  const conteudo = caixa.getByText(trechoToken).filter({ visible: true })
  for (let tentativa = 0; tentativa < 8; tentativa++) {
    if (!servidoresOutlook.has(new URL(caixa.url()).origin)) throw Error('Origem da mensagem divergente.')
    const codigos = await conteudo.evaluateAll(elementos => elementos
      .filter(elemento => !elemento.closest('[role=option], [role=listitem], [role=row], [data-convid]'))
      .map(elemento => elemento.innerText.match(/concluir o login:\s*(\d{4,8})\b/i)?.[1])
      .filter(Boolean))
    const unicos = new Set(codigos)
    if (unicos.size === 1 && codigos[0] !== codigoAnterior) return codigos[0]
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}

export async function coletarHabitacional(credenciais, visitar) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const caixa = await browser.newPage(), pagina = await browser.newPage()
  let etapa = 'abertura do Outlook'
  try {
    await caixa.goto('https://outlook.office.com/mail/', { waitUntil: 'domcontentloaded' })
    const microsoft = () => new URL(caixa.url()).origin === origemMicrosoft
    if (!microsoft()) await caixa.waitForURL(u => u.origin === origemMicrosoft, { timeout: 25_000 })
    etapa = 'login do Outlook'
    if (!microsoft()) throw Error('Origem do login da caixa divergente.')
    await caixa.locator('input[type=email]').fill(credenciais.usuario)
    await caixa.getByRole('button', { name: /Next|Avançar/i }).click()
    const senha = caixa.locator('input[type=password]')
    await senha.waitFor()
    if (!microsoft()) throw Error('Origem da senha da caixa divergente.')
    await senha.fill(credenciais.senha)
    await caixa.getByRole('button', { name: /Sign in|Entrar/i }).click()
    const nao = caixa.getByRole('button', { name: /^(Não|No)$/ })
    await Promise.race([
      nao.waitFor({ timeout: 15_000 }),
      caixa.waitForURL(u => servidoresOutlook.has(u.origin), { timeout: 15_000 }),
    ]).catch(() => {})
    if (microsoft() && await nao.isVisible()) await nao.click()
    etapa = 'redirecionamento ao Outlook'
    await caixa.waitForURL(u => servidoresOutlook.has(u.origin), { timeout: 30_000 })
    etapa = 'caixa de entrada'
    const busca = await abrirCaixaOutlook(caixa)
    const mensagensAnteriores = await listarMensagensHabita(caixa, busca)
    const anteriores = new Set(mensagensAnteriores.chaves)
    const codigoAnterior = mensagensAnteriores.chaves.length
      ? await lerCodigoDaMensagem(caixa, mensagensAnteriores.linhas.first()) : undefined
    etapa = 'solicitação do código'
    await pagina.goto(origem + '/parceiro/Login', { waitUntil: 'domcontentloaded' })
    if (new URL(pagina.url()).origin !== origem) throw Error('Origem do portal Habitacional divergente.')
    const avancar = pagina.getByRole('button', { name: 'Avançar', exact: true }).filter({ visible: true }).first()
    await pagina.locator('#email').fill(credenciais.usuario)
    await avancar.click()
    await pagina.locator('#token').waitFor()
    etapa = 'recebimento do código'
    let token
    for (let i = 0; i < 12; i++) {
      const { linhas, chaves } = await listarMensagensHabita(caixa, busca)
      const nova = chaves.findIndex(chave => chave && !anteriores.has(chave))
      if (nova >= 0) {
        token = await lerCodigoDaMensagem(caixa, linhas.nth(nova), codigoAnterior)
        if (token) break
      }
      await new Promise(resolve => setTimeout(resolve, 5000))
    }
    if (!token || new URL(pagina.url()).origin !== origem) throw Error('Token novo da Habitacional não confirmado.')
    etapa = 'preenchimento do código no portal'
    const campoToken = pagina.locator('#token')
    const formularioToken = pagina.locator('form').filter({ has: campoToken })
    const rotaToken = await formularioToken.getAttribute('action')
    const destinoToken = new URL(rotaToken || pagina.url(), pagina.url())
    if (destinoToken.origin !== origem || !/^\/parceiro\/Login(?:\/|$)/i.test(destinoToken.pathname)) {
      throw Error('Origem do formulário do código divergente.')
    }
    await campoToken.fill(token)
    etapa = 'envio do código ao portal'
    await formularioToken.locator('button[type=submit], button:not([type]), input[type=submit]').filter({ visible: true }).click()
    etapa = 'validação do código no portal'
    await pagina.waitForURL(naListaHabitacional)
    etapa = 'relatórios por condomínio'
    for (const alvo of alvosHabitacional) {
      await visitar('habitacional-' + alvo[0], alvo[2], async etapa => {
        const selecionado = await etapa('seleção do condomínio', async () => {
          if (!naListaHabitacional(new URL(pagina.url()))) {
            await pagina.goto(origem + '/parceiro/Home/CondominioLista', { waitUntil: 'domcontentloaded' })
          }
          if (!naListaHabitacional(new URL(pagina.url()))) throw Error('Lista da Habitacional indisponível.')
          const nome = alvo[1].split(/\s+/).map(parte => RegExp.escape(parte)).join('\\s+')
          const perfil = pagina.getByText(new RegExp(nome + '.*Advogado', 'i')).filter({ visible: true })
          await perfil.click()
          if (naListaHabitacional(new URL(pagina.url()))) {
            const confirmar = pagina.getByRole('button', { name: /^(?:avançar|acessar|entrar|continuar|confirmar)$/i })
              .filter({ visible: true })
            await confirmar.click()
          }
          await pagina.getByText(new RegExp(nome, 'i')).filter({ visible: true }).first().waitFor()
          return true
        })
        if (!selecionado) return {}
        const relatorio = async rota => {
          await pagina.goto(origem + '/parceiro/' + rota + '/index', { waitUntil: 'domcontentloaded' })
          await pagina.getByText('Todas as unidades', { exact: true }).click()
          const recebimento = pagina.context().waitForEvent('response', {
            predicate: r => new URL(r.url()).origin === origem && /application\/pdf/i.test(r.headers()['content-type'] ?? ''),
            timeout: 120_000,
          })
          recebimento.catch(() => {})
          await pagina.getByText('Processar', { exact: true }).click()
          const bytes = await (await recebimento).body()
          if (bytes.subarray(0, 5).toString() !== '%PDF-') throw Error('Exportação não é PDF.')
          return (await parsePdf(bytes)).text
        }
        const cotas = await etapa('cotas', async () => lerCotas(await relatorio('InadimplenciaAtualizada'), alvo))
        const acordos = await etapa('acordos', async () => lerAcordos(await relatorio('AcordosAndamento'), alvo))
        // A conciliação depende das duas fontes da mesma coleta.
        return cotas && acordos ? { cotas: conciliar(cotas, acordos), acordos } : { acordos }
      })
    }
  } catch (erro) {
    console.error('Habitacional:', etapa, erro.name === 'TimeoutError' ? 'tempo esgotado' : 'falhou')
    throw erro
  } finally {
    await browser.close()
  }
}
