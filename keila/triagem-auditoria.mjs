import { createCipheriv, createPublicKey, publicEncrypt, randomBytes, constants } from 'node:crypto'
import pg from 'pg'
import { listarPiloto, triar } from './graph.mjs'

const inicio = '2026-11-01T00:00:00-03:00'
const fim = '2026-11-28T20:22:52Z'
const env = process.env
const publico = createPublicKey({key: Buffer.from(env.KEILA_AUDITORIA, 'base64'), format:'der', type:'spki'})
if (env.KEILA_AUDITORIA !== 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxma/AtNTX72N4vqTmfTRmp2p1mVZmCyVzMVxxzuXeGIsk6/+fVzXscUvs/4Kmef2AnME8O97OpjhBSJB4Wnt/QYEgIiqH0njVBXNamDGXqAV/YZ1bJO1Uxy7OHmztcsBKjvHEbAYxCmr4CNB3pr+R0KZEyZ3X/JvSF7h642xb8R/lbsB8uswCMqmkTZt8FlpKF0MTVHto3HV+UUTP2psHo4gXI+cFs/LayLeHb0/w1PnTxPjIS4rd3z+fW//vANMJ/EUPgpjBrELE1cNeMETtBI9/GJQrT87IHImODAYG7IT8yaVjkmafUxyG0x7/h7u1p9n59dGC9YAOthQUhm4HQIDAQAB') throw Error('chave_auditoria_invalida')
const banco = new pg.Client({connectionString:env.KEILA_DATABASE_URL, connectionTimeoutMillis:15000})
try {
  await banco.connect()
  const lista = []
  for await (const itens of listarPiloto(env, inicio)) {
    for (const item of itens) {
      if (Date.parse(item.receivedDateTime) > Date.parse(fim)) continue
      const m = triar(item, inicio)
      const assunto = m.assunto.normalize('NFD').replace(/\p{Diacritic}/gu, '')
      const texto = [m.assunto, item.bodyPreview].join(' ').normalize('NFD').replace(/\p{Diacritic}/gu, '')
      const simples = /\b(saldo|cotas?|debitos?)\b/i.test(assunto)
      const administrativo = /\b(saldo|cotas?|debitos?|boletos?|pagamento|negociacao|acordo|parcelas?|quitacao)\b/i.test(assunto)
      const termo = texto.match(/acordo|boleto|pagamento|comprovante|judicial|parcel|anexo|renegoci|multa|proposta|aceito/i)?.[0]
      const legal = texto.match(/judici|processo|cojur|citacao|execucao|ajuiz|peticao|oficial de justica|pre.distribuicao/i)?.[0]
      const {rows:[{total}]} = await banco.query('select count(*)::int as total from espelho_privado.keila_safira_contatos where email=$1',[m.email])
      lista.push({assunto:m.assunto,recebido:m.recebido,simples:m.simples,acompanhamento:m.acompanhamento,
        anexo:item.hasAttachments === true && !item.corpoIndisponivel, corpoIndisponivel:!!item.corpoIndisponivel,
        simplesAssunto:simples, administrativo, termo:termo?.toLowerCase(), legal:legal?.toLowerCase(), vinculos:total})
    }
  }
  const segredo = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', segredo, iv)
  const mensagem = Buffer.concat([cipher.update(JSON.stringify(lista)),cipher.final()])
  const chave = publicEncrypt({key:publico, padding:constants.RSA_PKCS1_OAEP_PADDING, oaepHash:'sha256'},segredo)
  console.log('KEILA_AUDITORIA_ENVELOPE ' + [chave,iv,cipher.getAuthTag(),mensagem].map(v=>v.toString('base64')).join('.'))
} catch (erro) {
  const codigo=erro.code ?? erro.message
  console.error(/^([A-Z0-9_]{5,40}|graph_http_[0-9]+|cursor_fora_do_escopo)$/.test(codigo) ? codigo : 'auditoria_interrompida')
  process.exitCode=1
} finally {
  await banco.end()
}
