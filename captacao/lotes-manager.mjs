import { appendFile, readFile } from 'node:fs/promises'

const alvos = JSON.parse(await readFile(new URL('./alvos-manager.json', import.meta.url), 'utf8'))
const disponiveis = alvos.map(({ codigo }) => 'manager-' + codigo)
const selecao = process.env.CONDOMINIOS ?? ''
const solicitados = new Set(selecao === '' ? disponiveis : selecao.split(',').map(codigo => codigo.trim()))

if ([...solicitados].some(codigo => !disponiveis.includes(codigo))) {
  throw Error('A seleção contém códigos que não pertencem ao coletor da Manager.')
}

const codigos = disponiveis.filter(codigo => solicitados.has(codigo))
const lotes = []
for (let inicio = 0; inicio < codigos.length; inicio += 3) {
  lotes.push({ numero: lotes.length + 1, codigos: codigos.slice(inicio, inicio + 3).join(',') })
}
if (!lotes.length) throw Error('Nenhum condomínio da Manager disponível para captação.')

console.info(`${codigos.length} condomínio(s) da Manager em ${lotes.length} lote(s).`)
await appendFile(process.env.GITHUB_OUTPUT, 'lotes=' + JSON.stringify(lotes) + '\n')
