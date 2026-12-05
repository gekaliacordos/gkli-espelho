import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { dataIso } from './condopro.mjs'
import { filtrarWebware, lerCotasWebware } from './webware-nuvem.mjs'

import { centavos, expandirLinha, interpretarTabela } from './manager-grade.mjs'

const portal = 'https://www.manageradm.com.br/atentum/'
const origem = 'https://atentum-s9.webware.com.br'
export const alvosManager = JSON.parse(await readFile(new URL('./alvos-manager.json', import.meta.url)))
const codigo = texto => String(texto).replace(/^0+(?=\d)/, '')

function diagnosticarGrade(leitura, totalPaginas, paginaAtual) {
  const linhas = leitura.linhas.map(expandirLinha)
  const normalizar = texto => (texto ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
  const categoria = linha => {
    const nome = normalizar(linha[0])
    if (nome === 'bloco' && normalizar(linha[2]) === 'processo') return 'cabeçalho'
    if (!linha.some(Boolean)) return 'vazia'
    if (nome.includes('total')) {
      if (/^(?:\(=\)\s*)?total$/.test(nome)) return 'total simples'
      const termos = (nome.match(/\b(?:sub|geral|unidade|bloco|processo|acordo|condominio|pagina|parcial|grupo|honorarios|resumo|saldo|periodo|parcelas|recebido|selecao|filtro|pendente|exibido|consolidado|recebimento|cancelado|registro|registros|negociado|relatorio|empreendimento|cliente|subcondominio|contrato|principal|quitado|cotas)\b/g) ?? [])
      return termos.length ? 'total ' + [...new Set(termos)].join(' ') : 'total outro'
    }
    return linha[2] ? 'processo' : 'parcela ou separador'
  }
  const tipos = linhas.map(categoria)
  let aberto = false, orfao = -1, anterior = -1, fechados = 0
  for (const [i, tipo] of tipos.entries()) {
    if (tipo === 'processo') aberto = true
    if (!tipo.startsWith('total') || normalizar(linhas[i][0]).includes('total geral')) continue
    if (!aberto) { orfao = i; break }
    aberto = false
    anterior = i
    fechados++
  }
  const moeda = celula => {
    try { return centavos(celula, 0) } catch { return null }
  }
  const quantidadeCols = [7, 9, 10]
  const subtotais = linhas.slice(0, Math.max(orfao, 0)).filter((_, i) => tipos[i].startsWith('total') && !normalizar(linhas[i][0]).includes('total geral'))
  const deAte = orfao < 0 ? [0, 8] : [Math.max(0, orfao - 5), orfao + 6]
  const vizinhos = linhas.slice(...deAte).map((linha, j) => {
    const i = deAte[0] + j
    const mascara = celula => !celula ? '-' : /^\d{2}\/\d{2}\/\d{4}$/.test(celula) ? 'd'
      : /^\d+$/.test(celula) ? 'n' : /^-?(?:\d+|\d{1,3}(?:\.\d{3})+),\d{2}$/.test(celula) ? (moeda(celula) === 0 ? 'z' : 'm') : 't'
    return [i, tipos[i], linha.map(mascara).join(''), leitura.linhas[i].map(c => c.colspan)]
  })
  console.info('Estrutura da grade do Palácio:', JSON.stringify({
    totalPaginas, paginaAtual, vazio: leitura.vazio, linhas: linhas.length, fechados, orfao,
    tipos: Object.fromEntries([...new Set(tipos)].map(tipo => [tipo, tipos.filter(t => t === tipo).length])),
    vizinhos,
    igualUltimo: orfao >= 0 && anterior >= 0 && quantidadeCols.every(col => moeda(linhas[orfao][col]) === moeda(linhas[anterior][col])),
    igualAcumulado: orfao >= 0 && subtotais.length > 0 && quantidadeCols.every(col =>
      moeda(linhas[orfao][col]) === subtotais.reduce((soma, linha) => soma + moeda(linha[col]), 0)),
    igualGeral: orfao >= 0 && linhas.some((linha, i) => tipos[i] === 'total geral' &&
      quantidadeCols.every(col => moeda(linha[col]) === moeda(linhas[orfao][col]))),
  }))
}

async function encontrarFrame(pagina, condicao) {
  const prazo = Date.now() + 45_000
  do {
    for (const frame of pagina.frames()) {
      if (frame.url().startsWith(origem + '/') && await condicao(frame).catch(() => false)) return frame
    }
    await new Promise(resolve => setTimeout(resolve, 300))
  } while (Date.now() < prazo)
  throw Error('Tela esperada da Manager não apareceu.')
}

export async function coletarManager(credenciais, visitar) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const pagina = await browser.newPage({ acceptDownloads: true })
  pagina.setDefaultTimeout(30_000)
  try {
    await pagina.goto(portal, { waitUntil: 'domcontentloaded' })
    if (new URL(pagina.url()).origin !== new URL(portal).origin) throw Error('Origem do login divergente.')
    await pagina.locator('input[type=text]:visible').first().fill(credenciais.usuario)
    await pagina.locator('input[type=password]:visible').first().fill(credenciais.senha)
    await pagina.getByRole('button', { name: /^Entrar$/i }).click()
    await pagina.waitForURL(url => url.origin === origem)
    for (const alvo of alvosManager) {
      await visitar('manager-' + alvo.codigo, alvo.nome, async etapa => {
        const cliente = await encontrarFrame(pagina, f => f.locator('input[name=c]').first().isVisible())
        await cliente.locator('input[name=c]').first().fill(alvo.codigo)
        await cliente.locator('input[name=acao][type=submit]').first().click()
        const menu = await encontrarFrame(pagina, async f => {
          if (!await f.locator('select[name=Conteudo]').isVisible()) return false
          return codigo((await f.locator('body').innerText()).match(/Ocorrências\s*\|\s*Usuários\s*\|\s*(\d+)\s*-/i)?.[1]) === alvo.codigo
        })
        const cotas = alvo.codigo === '2283' ? undefined : await etapa('cotas', async () => {
          const frame = pagina.frame({ name: 'conteudo' })
          await frame.goto(origem + '/bin/rt/rtPendentes.asp?u=', { waitUntil: 'domcontentloaded' })
          await filtrarWebware(frame)
          const titulo = await frame.getByText(new RegExp('Condom[ií]nio:\\s*0*' + alvo.codigo + '\\s*-', 'i')).first()
            .innerText({ timeout: alvo.prazoCotasMs })
          return lerCotasWebware(frame, titulo.replace(/^.*?Condom[ií]nio:\s*\d+\s*-\s*/i, '').trim(), alvo.prazoCotasMs)
        })
        const acordos = await etapa('acordos', async () => {
          const mudou = pagina.waitForEvent('framenavigated', {
            predicate: f => f.name() === 'conteudo' && f.url().startsWith(origem + '/bin/rt/gAcordo.asp'),
          })
          mudou.catch(() => {})
          await menu.locator('select[name=Conteudo]').selectOption({ label: 'Acordos Online' })
          const frame = await mudou
          await filtrarWebware(frame)
          await frame.getByText(/Total Geral|Não há acordos registrados/i).first().waitFor({ timeout: 75_000 })
          const paginador = frame.locator('select[name=page]')
          const numeros = await paginador.locator('option').evaluateAll(es => es.map(e => e.value))
          if (numeros.length > 200 || new Set(numeros).size !== numeros.length) throw Error('Paginação da Manager inválida.')
          const acordos = []
          const processos = new Set()
          for (const numero of numeros.length ? numeros : [null]) {
            if (numero !== null && await paginador.inputValue() !== numero) {
              const anterior = await frame.locator('#tableAcordo').innerText()
              await paginador.selectOption(numero)
              await frame.waitForFunction(anterior => {
                const tabela = document.querySelector('#tableAcordo')?.innerText
                return tabela && tabela !== anterior && tabela.includes('Total Geral')
              }, anterior, { timeout: 45_000 })
            }
            const leitura = await frame.evaluate(() => {
              const texto = document.body.innerText
              const tabela = [...document.querySelectorAll('table')].find(t => /Bloco[\s\S]*Unidade[\s\S]*Processo[\s\S]*Parcela/.test(t.innerText))
              return {
                valido: texto.includes('Acompanhamento de Acordo: Somente em Aberto'),
                vazio: /nenhum acordo|não (?:há|existem) acordos|sem acordos/i.test(texto),
                linhas: tabela ? [...tabela.rows].map(r => [...r.cells].map(c => ({ texto: c.innerText.trim(), colspan: c.colSpan }))) : null,
              }
            })
            if (!leitura.valido || (!leitura.linhas && !leitura.vazio)) {
              console.info('manager-' + alvo.codigo, 'grade de acordos', leitura.valido ? 'tabela ausente' : 'recorte divergente')
              throw Error('Recorte da grade não confirmado.')
            }
            if (!leitura.linhas) continue
            if (alvo.codigo === '2283') diagnosticarGrade(leitura, numeros.length, numeros.indexOf(numero) + 1)
            let resultados
            try {
              resultados = interpretarTabela(leitura.linhas, { vazioConfirmado: leitura.vazio }).acordos
            } catch (erro) {
              const motivo = [
                [/^Cabeçalho/, 'cabeçalho divergente'],
                [/^Linha inesperada/, 'linha divergente'],
                [/^Valor monetário/, 'valor monetário inválido'],
                [/^Valores das parcelas|^Soma dos acordos/, 'total divergente'],
                [/^Relatório sem total/, 'total geral ausente'],
                [/^Subtotal sem acordo/, 'subtotal sem acordo'],
                [/^Acordo anterior sem subtotal/, 'acordo anterior sem subtotal'],
                [/^Acordo sem subtotal final/, 'acordo sem subtotal final'],
                [/^Parcela sem identificação/, 'parcela sem identificação do acordo'],
              ].find(([padrao]) => padrao.test(erro.message))?.[1] ?? 'erro de leitura'
              console.info('manager-' + alvo.codigo, 'grade de acordos', motivo)
              throw erro
            }
            for (const acordo of resultados) {
              const id = [acordo.bloco, acordo.unidade, acordo.processo].join(':')
              if (processos.has(id)) throw Error('Processo repetido na grade da Manager.')
              processos.add(id)
              acordos.push(acordo)
            }
          }
          return acordos.map(a => {
            const periodo = a.periodo.split(/\s+a\s+/i)
            return {
              unidade: a.bloco + '/' + a.unidade, numero: a.processo, principal: a.valor_principal_centavos,
              total: a.total.valor_centavos, recebido: a.total.recebido_centavos, saldo: a.total.saldo_centavos,
              situacao: a.total.saldo_centavos > 0 ? 'Com saldo em aberto'
                  : a.total.saldo_centavos < 0 ? 'Saldo credor' : 'Saldo zerado',
              periodoNegociado: periodo.length === 2 ? { inicio: dataIso(periodo[0]), fim: dataIso(periodo[1]) } : null,
              parcelas: a.parcelas.map(p => ({
                numero: p.parcela, vencimento: dataIso(p.vencimento), valor: p.valor_centavos,
                pagamento: p.data_recebimento ? dataIso(p.data_recebimento) : null, recebido: p.recebido_centavos,
              })),
            }
          })
        })
        return { cotas, acordos }
      })
    }
  } finally {
    await browser.close()
  }
}
