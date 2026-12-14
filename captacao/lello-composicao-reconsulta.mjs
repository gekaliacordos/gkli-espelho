import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { coletarEspelhoLello } from './lello.mjs';
import { alvosLello } from './alvos-lello.mjs';

const origem = 'https://portal.lellocondominios.com.br';
const buscaPath = '/acob/buscaAcordo.jsp';
const acao = '/acob/servlet/BuscaAcordo';
const alvo = alvosLello.find(item => item.codigo === process.argv[2]);
const alvoFechamento = '100016:1417750 100018:1414830 100066:1412898 200003:1414871 200042:1410246 200042:1420646 200044:1412548 200064:1410943 300002:1416410 400004:1417531 400006:1411636 400042:1387455 400046:1411538 400073:1418111 500012:1419952 500016:1410258 500036:1415922 500044:1415814 500057:1412155 500096:1417784 600037:1415932 600042:1412100 600052:1411859 600068:1416751 600071:1411550'.split(' ').map(par => {
  const [unidade, numero] = par.split(':');
  return { unidade, numero };
});
const grupo = process.argv[3];
const acordos = grupo === '0,26,27,35,36' ? alvoFechamento.slice(0, 13)
  : grupo === '48,49,50,53,54' ? alvoFechamento.slice(13) : [];
const pausa = ms => new Promise(resolve => setTimeout(resolve, ms));
const normalizar = valor => String(valor ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
const campos = {
  original: 'valor original', juros: 'valor juros', multa: 'valor multa', custas: 'valor custas',
  despesas: 'valor despesas', jurosParcelas: 'valor juros parcelas', desconto: 'valor desconto',
  total: 'valor total do acordo', pago: 'valor parcelas pagas', correcao: 'valor correcao monetaria',
  honorarios: 'valor honorarios',
};
const dinheiro = valor => /^-?(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2}$/.test(valor ?? '') ? Number(valor.replace(/[.,]/g, '')) : null;

function lerFicha(payload, acordo) {
  const { linhas, texto } = payload;
  const camposFicha = new Map(linhas.flatMap(row => row.flatMap((x, i) => {
    const campo = normalizar(x).replace(/\s*\([+−-]\)$/, '').trim();
    return i % 2 === 0 && row[i + 1] ? [[campo, row[i + 1]]] : [];
  })));
  if (/login expirou|sess[aã]o expirad/i.test(texto)) return { erro: 'Sessão Acob expirada', transitorio: true };
  if (/nenhum resultado encontrado/i.test(texto)) return { erro: 'Acordo não encontrado no Acob' };
  const referencia = camposFicha.get('referencia');
  const codigo = referencia?.match(/^\s*0*(\d+)\b/)?.[1];
  const unidade = camposFicha.get('codigo unidade')?.split(/\s+-\s+/)[0].trim();
  const numeroConfere = camposFicha.get('codigo acordo') === acordo.numero;
  const unidadeConfere = unidade === acordo.unidade;
  if (codigo !== alvo.codigo || !unidadeConfere || !numeroConfere) {
    return { erro: 'Identidade do acordo não confirmada', ...(numeroConfere && unidadeConfere ? { referencia } : {}) };
  }
  const valores = Object.fromEntries(Object.entries(campos).map(([chave, rotulo]) => [chave, dinheiro(camposFicha.get(rotulo))]));
  if (valores.original === null || valores.total === null) return { erro: 'Campos financeiros incompletos' };
  return { ...valores, status: camposFicha.get('status') ?? null, data: camposFicha.get('data criacao') ?? null,
    diferenca: valores.total - ((valores.original ?? 0) + (valores.juros ?? 0) + (valores.multa ?? 0) +
      (valores.custas ?? 0) + (valores.despesas ?? 0) + (valores.jurosParcelas ?? 0) +
      (valores.correcao ?? 0) + (valores.honorarios ?? 0) - (valores.desconto ?? 0)) };
}

function extrair(body) {
  return { texto: body.innerText?.trim().slice(0, 1000) ?? body.textContent?.trim().slice(0, 1000) ?? '',
    linhas: [...body.querySelectorAll('table')].filter(t => !t.querySelector('table'))
      .flatMap(t => [...t.rows].map(r => [...r.cells].map(c => c.textContent.trim()))) };
}

async function coletar(pagina, contexto, acordos) {
  const popup = contexto.waitForEvent('page', { timeout: 15000 }).catch(() => null);
  let abriu = false;
  for (let i = 0; i < 25 && !abriu; i++) {
    abriu = await pagina.locator('a[href]').evaluateAll((ancoras, portal) => {
      const a = ancoras.find(el => el.origin === portal && /^\/acob\/?$/i.test(el.pathname));
      if (!a) return false;
      a.click();
      return true;
    }, origem).catch(() => false);
    if (!abriu) await pausa(300);
  }
  if (!abriu) throw Error('Menu Acob indisponível');
  const acob = await popup ?? pagina;
  await acob.waitForLoadState('domcontentloaded', { timeout: 18000 }).catch(() => {});
  let perfil = false;
  for (let i = 0; i < 30 && !perfil; i++) {
    for (const frame of acob.frames()) {
      if (!frame.url().startsWith(origem + '/acob')) continue;
      const acesso = frame.getByText(/^Acesso\s+COJUR$/i, { exact: true });
      if (await acesso.count() !== 1) continue;
      await acesso.evaluate(el => el.click());
      perfil = true;
      break;
    }
    if (!perfil) await pausa(300);
  }
  async function abrirBusca() {
    for (let i = 0; i < 40; i++) {
      if (acob.isClosed()) throw Error('Busca do Acob indisponível');
      const nav = acob.frames().find(frame => frame.url().startsWith(origem + '/acob/NAV.jsp'));
      const busca = nav?.getByText(/^Busca Acordos$/i, { exact: true });
      if (await busca?.count() === 1) {
        await busca.evaluate(el => el.click());
        for (let j = 0; j < 40; j++) {
          const frame = acob.frames().find(f => f.url().startsWith(origem + buscaPath));
          if (frame) return frame;
          await pausa(250);
        }
      }
      await pausa(300);
    }
    throw Error('Busca do Acob indisponível');
  }


  async function buscaTela(acordo, { condominio, unidade, empresa }) {

    const frame = await abrirBusca();
    const form = frame.locator('form[action$="/BuscaAcordo"]');
    const empresas = form.locator('select[name=esc_empresa]');
    await empresas.getByText(/lello/i).first().waitFor({ state: 'attached', timeout: 20000 });
    const opcoes = await empresas.evaluate(el => [...el.options].filter(o => o.value && o.textContent.trim()).map(o =>
      ({ valor: o.value, nome: o.textContent.trim() })));
    const escolhida = opcoes.find(o => o.nome === empresa);
    if (!escolhida) return { erro: 'Empresa não disponível no Acob', empresas: opcoes.map(o => o.nome) };
    await empresas.selectOption(escolhida.valor);
    await form.locator('input[name=pre_codigo]').evaluate((input, referencia) => {
      input.value = referencia;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, condominio ? alvo.codigo : '');
    await form.locator('input[name=aco_recNum]').fill(acordo.numero);
    await form.locator('input[name=dev_codigo]').fill(unidade ? acordo.unidade : '');
    await form.locator('input[name=aco_dt_cria1]').fill('');
    await form.locator('input[name=aco_dt_cria2]').fill('');
    await Promise.all([
      frame.waitForURL(url => url.origin === origem && url.pathname === acao, { waitUntil: 'domcontentloaded', timeout: 22000 }),
      form.getByRole('button', { name: 'Buscar', exact: true }).click(),
    ]);
    return lerFicha(await frame.locator('body').evaluate(extrair), acordo);
  }

  const fichas = [];
  const historico = 'HUBERT IMOVEIS E ADM LTDA';
  let metodos = [{ condominio: true, unidade: true, empresa: historico },
    { condominio: false, unidade: false, empresa: historico }];
  for (const [indice, acordo] of acordos.entries()) {
    let ficha = { erro: 'Acordo não localizado nas buscas do Acob' };
    let resultado;
    for (const metodo of metodos) {
      resultado = await buscaTela(acordo, metodo).catch(() => ({ erro: 'Ficha do Acob indisponível' }));
      if (!resultado.erro) {
        ficha = resultado;
        metodos = [metodo, ...metodos.filter(m => m !== metodo)];
        break;
      }
      if (resultado.erro === 'Identidade do acordo não confirmada') ficha = resultado;
      if (resultado.transitorio) ficha = { erro: resultado.erro };
      if (resultado.empresas) {
        const erro = 'Empresa histórica indisponível no Acob';
        fichas.push(...acordos.slice(indice).map(pendente => ({ ...pendente, erro })));
        return fichas;
      }
      await pausa(250);
    }
    fichas.push({ ...acordo, ...ficha });
    if ((indice + 1) % 5 === 0) console.log('Consultas concluídas:', indice + 1);
    await pausa(250);
  }
  return fichas;
}

function publicar(payload) {
  const chave = randomBytes(32), iv = randomBytes(12);
  const cifra = createCipheriv('aes-256-gcm', chave, iv);
  const dados = Buffer.concat([cifra.update(gzipSync(JSON.stringify(payload))), cifra.final()]);
  const envelope = Buffer.concat([publicEncrypt({ key: Buffer.from('LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUlJQm9qQU5CZ2txaGtpRzl3MEJBUUVGQUFPQ0FZOEFNSUlCaWdLQ0FZRUFyaHREa2YrMU95MXM3TmZYTVExeAoyTjYzVzBuTjU1SkJwN2NhbGpMZnpyN1JaVWQzUk8wNVBlSVdCUG9ycFF2cTZBUlZkSHhMcmFzRGJ5T3hzMWJmCmo3eEFablZmTmNuZnJPWU5PbklBU2hPOWpVZm8yNjF6NlVQSWdNbHZNYTgwYVJ3d1N2MG8zR2dqbUtpTDVadkgKb0hoZU5pQjJjQVVNTUdKMUdDWUtITjRvY1Zvb09EYnAxaVdiUTNPbHNURE1HZnVqZmU2Zmk5Z2plSkp1ZTloUwp2eUF1cytGQXZnc1J4K0hzRDNBaEtpcjFIU1BaY2d5QnRxd2RNS0JEdjJDK05nZjBTVXZhQ1lJVWE1cVVmZG1jClNQRHBvS3MyMjRySmhxeEtMWW1kOHZCMDlqanpBbERDekowTnFuZ1pVQXJldE0xNHpyT1BGNHM0bnoxOG55UlkKRVdsbW4zYmNOZmNWanBKVkRPM1hwNU1OcmZSMTNkakdJRnFtZW52cDVDKzFsM3dWek04Y0dYQjhkd3d2ZzdTMQp5UGhObVlueEE5cEtySjBuaU9DSFVjanVZTGxDN3I0RlJZNWx4N3ZLTEw2S291MFRaWk9hRWxQTFg4NjJpckxCCkhnQW5UWkxJcjBkL3lOamxuakc1S0dGd084Q2pwU0d6MDBmUElGMzN4L2VYQWdNQkFBRT0KLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0tCg==', 'base64'),
    padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, chave), iv, cifra.getAuthTag(), dados]).toString('base64');
  for (let i = 0; i < envelope.length; i += 2000) console.log('LELLO_FIN_' + (i / 2000) + '=' + envelope.slice(i, i + 2000));
}

try {
  if (alvo?.codigo !== '63004' || !acordos.length) throw Error('Seleção de reconsulta indisponível');
  console.log('Acordos selecionados:', acordos.length);
  const perfis = JSON.parse(Buffer.from(process.env.ESPELHO_PORTAIS_B64, 'base64')).lello;
  const perfil = perfis[alvo.perfil];
  const mesmaConta = (a, b) => a?.usuario?.trim().toLowerCase() === b?.usuario?.trim().toLowerCase();
  if (!perfil?.usuario || !perfil?.senha) throw Error('Perfil de acesso incompleto');
  if (alvo.perfil === 'SAFIRA' && mesmaConta(perfil, perfis.PADRAO)) {
    publicar({ codigo: alvo.codigo, condominio: alvo.nome, fichas: acordos.map(acordo => ({
      ...acordo, erro: 'O perfil Safira está com o mesmo login do perfil padrão',
    })) });
    console.log('Perfil Safira requer conferência: login coincide com o perfil padrão.');
    process.exit(0);
  }
  if (alvo.perfil === 'SAFIRA') console.log('Perfil Safira tem login distinto do perfil padrão.');
  let fichas;
  try {
    fichas = acordos.length ? await coletarEspelhoLello({ ...alvo, ...perfil }, AbortSignal.timeout(19 * 60000),
      () => {}, undefined, (pagina, contexto) => coletar(pagina, contexto, acordos)) : [];
  } catch (error) {
    fichas = acordos.map(acordo => ({ ...acordo, erro: /^(?:Menu Acob indisponível|Busca do Acob indisponível|SCANNER_AUTH_RECUSADA|SCANNER_AUTH_TRANSITORIA)$/.test(error?.code ?? error?.message)
      ? error.code ?? error.message : 'Acesso ao Acob indisponível' }));
  }
  publicar({ codigo: alvo.codigo, condominio: alvo.nome, fichas });
  console.log('Fichas confirmadas:', fichas.filter(f => !f.erro).length, 'de', acordos.length);
} catch {
  console.error('Não foi possível concluir a consulta pontual.');
  process.exitCode = 1;
}
