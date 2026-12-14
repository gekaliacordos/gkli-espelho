import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calcularRanking } from './ranking.mjs'

const captura = dados => ({ captado_em: '2026-12-14T15:00:00Z', dados })
const regua = { inicio: 15, fim: 90 }
const cota = (unidade, recibo, valor) => ({ unidade, recibo, vencimento: '2026-11-10', valores: [valor] })
const acordo = (unidade, numero, saldo, cotas = []) => ({ unidade, numero, saldo, situacao: 'Em andamento', cotas })

test('exclui o saldo judicial da cobrança comum e mantém os vínculos de cotas', () => {
  const dados = {
    acordos: [
      acordo('A', '10', 40000, [{ recibo: '101' }]),
      { ...acordo('A', '20', 90000, [{ recibo: '102' }]), judicial: true },
      { ...acordo('B', '30', 190000), tipo: 'Judicial',
        parcelas: [{ numero: '1/3', recibo: '901' }] },
    ],
    cotas: [cota('A', '101', 10000), cota('A', '102', 20000), cota('B', '104', 40000)],
    cotasEmAcordoNoRelatorio: [{ ...cota('B', '103', 30000), acordoOrigem: '30' }],
  }
  const original = structuredClone(dados)
  const ranking = calcularRanking(captura(dados), regua, { incluirCotasParaPrevia: true })

  assert.deepEqual(ranking.acordos.map(item => item.numero), ['10'])
  assert.equal(ranking.saldoAcordos, 40000)
  assert.equal(ranking.acordos[0].recibos.size, 1)
  assert.equal(ranking.excluidas, 3)
  assert.equal(ranking.saldoExcluido, 60000)
  assert.equal(ranking.quantidade, 1)
  assert.equal(ranking.saldo, 40000)
  assert.deepEqual(ranking.cotasParaPrevia.map(item => item.recibo), ['104'])
  assert.deepEqual(dados, original)
})

test('deixa os totais de acordos comuns zerados quando há somente acordos judiciais', () => {
  const dados = {
    acordos: [{ ...acordo('A', '20', 30000), classificacao: ' JUDICIAL ' }],
    cotas: [{ ...cota('A', '102', 20000), acordoOrigem: '20' }],
  }
  const ranking = calcularRanking(captura(dados), regua, { incluirCotasParaPrevia: true })

  assert.deepEqual(ranking.acordos, [])
  assert.equal(ranking.saldoAcordos, 0)
  assert.equal(ranking.excluidas, 1)
  assert.equal(ranking.saldo, 0)
  assert.deepEqual(ranking.cotasParaPrevia, [])
})
