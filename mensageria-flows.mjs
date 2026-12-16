const estados = {
  revisao: "Em revisão", agendado: "Agendado", pausado: "Pausado",
  simulado: "Simulação concluída", impedido: "Impedido", cancelado: "Cancelado",
};
const motivos = {
  escopo_safira_indisponivel: "Selecione o Safira e uma carteira com acesso.",
  captacao_desatualizada: "A posição mudou ou tem mais de sete dias. Recarregue a captação e revise a seleção.",
  cotas_ou_contatos_impedidos: "Alguma cota ou contato deixou de atender às regras do canal. Confira a seleção e os acordos vigentes.",
  flow_duplicado: "Já existe um Flow pendente para esta seleção no canal.",
  regua_indisponivel: "Confira a régua selecionada.",
  modelo_indisponivel: "Confira o modelo selecionado.",
  configuracao_indisponivel: "A régua ou o modelo está indisponível.",
  horario_invalido: "Escolha um horário dentro dos próximos sete dias.",
  horario_ainda_nao_chegou: "O horário agendado ainda não chegou.",
  operacao_restrita: "Esta ação exige um administrador.",
  teste_real_indisponivel: "Este teste já foi aprovado ou expirou.",
  falha_simulacao: "A agenda encontrou uma falha na simulação. Confira o Flow.",
  transicao_invalida: "O Flow mudou de estado. Atualize a lista e tente novamente.",
};

function criar(tag, texto, pai) {
  const no = document.createElement(tag);
  if (texto) no.textContent = texto;
  if (pai) pai.append(no);
  return no;
}

const dataHora = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
});

export function montarFlowsSafira({ destino, token, obterToken, consultar, rpc, administrador, selecionar }) {
  const secao = criar("section", "", destino);
  secao.className = "flows-safira";
  criar("h3", "Flows do Safira", secao);
  const agendaReal = administrador ? criar("p", "", secao) : null;
  if (agendaReal) agendaReal.setAttribute("role", "status");

  async function carregarAgendaReal() {
    if (!agendaReal) return;
    try {
      const lote = await rpc("mensageria_status_primeiro_lote_safira", {});
      if (!lote || token !== obterToken()) return;
      const contagens = [
        [lote.agendados, "na fila"], [lote.aceitos, "aceitos pelo servidor de e-mail"],
        [lote.impedidos, "retidos"], [lote.conferir, "a conferir"], [lote.expirados, "expirados"],
      ].filter(([total]) => total > 0).map(([total, estado]) => total + " " + estado);
      agendaReal.textContent = "Primeiro lote de e-mails da Keila · " +
        dataHora.format(new Date(lote.agenda)) + " (São Paulo) · " + contagens.join(" · ");
    } catch {
      if (token === obterToken()) agendaReal.textContent = "A agenda do primeiro lote está indisponível.";
    }
  }

  criar("p", "Piloto simulado · E-mail e WhatsApp usam destinos fictícios.", secao);

  const controles = criar("div", "", secao);
  controles.className = "flows-acoes";
  const rotuloCanal = criar("label", "Canal", controles);
  const canal = criar("select", "", rotuloCanal);
  canal.append(new Option("E-mail", "email"), new Option("WhatsApp", "whatsapp"));
  const preparar = criar("button", "Preparar Flow para revisão", controles);
  preparar.type = "button";
  const atualizar = criar("button", "Atualizar fila", controles);
  atualizar.type = "button";
  const aviso = criar("p", "", secao);
  aviso.setAttribute("role", "status");
  const lista = criar("div", "", secao);
  let requisicao = 0;

  function tentar(botao, acao) {
    botao.addEventListener("click", async () => {
      botao.disabled = true;
      aviso.textContent = "";
      try {
        await acao();
      } catch (erro) {
        aviso.textContent = motivos[erro.message] ?? "Não foi possível concluir. Atualize a fila antes de tentar novamente.";
      } finally {
        botao.disabled = false;
      }
    });
  }

  async function carregar() {
    const pedido = ++requisicao;
    const abertos = new Set([...lista.querySelectorAll("details[data-flow][open]")].map(no => no.dataset.flow));
    const flows = await consultar(token, "mensageria_flows_safira", {
      select: "id,canal,estado,captado_em,criado_em,agendado_em,simulado_em,motivo,mensagens,eventos",
      order: "criado_em.desc,id.desc", limit: "30",
    });
    if (pedido !== requisicao || token !== obterToken()) return;
    lista.replaceChildren();
    if (!flows.length) criar("p", "Nenhum Flow preparado.", lista);
    const emRevisao = flows.filter(flow => flow.estado === "revisao");
    if (emRevisao.length) {
      criar("p", emRevisao.length + (emRevisao.length === 1 ? " Flow em revisão" : " Flows em revisão"), lista)
        .className = "estado-destaque";
    }
    for (const flow of [...emRevisao, ...flows.filter(item => item.estado !== "revisao")]) {
      const painel = criar("details", "", lista);
      painel.dataset.flow = flow.id;
      painel.open = abertos.has(flow.id);
      const resumo = criar("summary", [flow.canal === "email" ? "E-mail" : "WhatsApp",
        flow.estado !== "revisao" && estados[flow.estado], `${flow.mensagens.length} mensagem(ns)`,
        dataHora.format(new Date(flow.criado_em))].filter(Boolean).join(" · "), painel);
      if (flow.estado === "revisao") {
        const estado = criar("span", estados.revisao);
        estado.className = "estado-destaque";
        resumo.prepend(estado, " ");
      }
      criar("p", "Captação de " + dataHora.format(new Date(flow.captado_em)), painel);
      if (flow.agendado_em) criar("p", "Agenda · " + dataHora.format(new Date(flow.agendado_em)) + " (São Paulo)", painel);
      if (flow.estado === "agendado") criar("p", "A simulação roda automaticamente a partir do horário agendado.", painel);
      if (flow.motivo) criar("p", motivos[flow.motivo] ?? "Caso impedido na revalidação.", painel);
      for (const item of flow.mensagens) {
        const mensagem = criar("details", "", painel);
        criar("summary", "Unidade " + item.unidade + " · " + item.cotas.length + " cota(s)", mensagem);
        criar("p", "Destino simulado · " + item.destino, mensagem);
        if (item.assunto) criar("p", "Assunto · " + item.assunto, mensagem);
        criar("p", item.texto, mensagem).className = "flows-texto";
        if (item.recibo_simulado) criar("p", "Recibo simulado · " + item.recibo_simulado, mensagem);
      }
      if (flow.eventos.length) {
        const historico = criar("details", "", painel);
        criar("summary", "Histórico", historico);
        for (const evento of flow.eventos) criar("p", dataHora.format(new Date(evento.em)) + " · " + estados[evento.estado] +
          (evento.origem === "agenda" ? " · Agenda automática" : ""), historico);
      }
      if (!administrador) continue;
      const acoes = criar("div", "", painel);
      acoes.className = "flows-acoes";
      const operar = async (acao, horario) => {
        const estado = await rpc("mensageria_operar_safira", { flow: flow.id, acao, horario });
        aviso.textContent = estados[estado] ?? "Flow atualizado.";
        await carregar();
      };
      if (["revisao", "pausado"].includes(flow.estado)) {
        const rotulo = criar("label", "Data e hora (São Paulo)", acoes);
        const horario = criar("input", "", rotulo);
        horario.type = "datetime-local";
        horario.value = new Date(Date.now() - 3 * 3600000 + 60000).toISOString().slice(0, 16);
        tentar(criar("button", flow.estado === "pausado" ? "Retomar e agendar" : "Aprovar e agendar", acoes), () =>
          operar("agendar", horario.value ? horario.value + ":00-03:00" : null));
        tentar(criar("button", "Aprovar para agora", acoes), () => operar("agendar", new Date().toISOString()));
      }
      if (flow.estado === "agendado") {
        tentar(criar("button", "Pausar", acoes), () => operar("pausar"));
      }
      if (["revisao", "agendado", "pausado", "impedido"].includes(flow.estado)) {
        const cancelar = criar("button", "Cancelar Flow", acoes);
        tentar(cancelar, () => operar("cancelar"));
      }
    }
  }

  const painelReal = administrador ? criar("div", "", secao) : null;
  const estadosReais = {
    revisao: "Em revisão", aprovado: "Aprovado manualmente", expirado: "Expirado",
    pendente: "Na fila do WhatsApp", reservado: "Reservado",
    aceito_smtp: "Aceito pelo servidor SMTP", recusado: "Recusado pelo SMTP",
    enviado: "Envio confirmado pelo WhatsApp", incerto: "Resultado a conferir",
    numero_nao_encontrado: "Número não encontrado",
  };

  async function carregarTestesReais() {
    if (!painelReal) return;
    const testes = await rpc("mensageria_teste_real_safira", {});
    if (token !== obterToken()) return;
    painelReal.replaceChildren();
    if (!testes.length) return;
    criar("h4", "Teste real supervisionado", painelReal);
    criar("p", "Confira o texto e aprove cada canal. Após o pareamento, o operador executa somente este teste.", painelReal);
    for (const teste of testes) {
      const ficha = criar("details", "", painelReal);
      criar("summary", (teste.canal === "email" ? "E-mail" : "WhatsApp") + " · " + estadosReais[teste.estado], ficha);
      criar("p", "Destino autorizado · " + (teste.canal === "whatsapp" ? "+" : "") + teste.destino, ficha);
      if (teste.canal === "email") criar("p", "Assunto · " + teste.assunto, ficha);
      criar("p", teste.mensagem, ficha).className = "flows-texto";
      if (teste.recibo) criar("p", "Recibo · " + teste.recibo, ficha);
      if (teste.estado === "revisao") {
        tentar(criar("button", "Aprovar este teste real", ficha), async () => {
          await rpc("mensageria_teste_real_safira", { aprovar: teste.canal });
          aviso.textContent = "Aprovação registrada. O envio de teste será executado em separado.";
          await carregarTestesReais();
        });
      }
    }
  }

  tentar(preparar, async () => {
    const selecao = selecionar();
    if (!selecao) throw new Error("escopo_safira_indisponivel");
    await rpc("mensageria_preparar_safira", { ...selecao, canal_piloto: canal.value });
    aviso.textContent = "Flow preparado. Abra o item na fila para revisar as mensagens.";
    await carregar();
  });
  tentar(atualizar, () => Promise.all([carregar(), carregarTestesReais(), carregarAgendaReal()]));
  void carregarAgendaReal();
  void carregar().catch(() => { aviso.textContent = "A fila do piloto está indisponível."; });
  void carregarTestesReais().catch(() => {
    if (painelReal && token === obterToken()) painelReal.textContent = "Não foi possível consultar o teste real.";
  });
}
