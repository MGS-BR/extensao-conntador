import * as pdfjs from './lib/pdf.min.mjs';
import {
  lerNomeArquivo, lerGuia, escolherEmpresa, conferirDocumento, avaliarItem, validarConfig,
  montarDescricao, formatarValorBR, valorParaDigitos, chaveArquivo, LIMITE_TAMANHO_BYTES,
  lerNumeroUsuario,
} from './src/core.js';
import { extrairTexto } from './src/pdf-texto.js';
import * as db from './src/armazenamento.js';

pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdf.worker.min.mjs');

const ORIGEM = 'https://app.contadoronline.contmatic.com.br';
const URL_NOVO = `${ORIGEM}/home/obrigacoes/new`;
const MAX_FALHAS_SEGUIDAS = 3;

const el = (id) => document.getElementById(id);
const estado = {
  pasta: null,
  itens: [],          // resultado da conferência
  ignorados: [],      // arquivos que não são PDF
  rodando: false,
  parar: false,
  decidir: null,      // resolve da aprovação manual em andamento
  ultimoRelatorio: null,
};

// ---------------------------------------------------------------- utilidades
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function bytesParaBase64(bytes) {
  let bin = '';
  const passo = 0x8000;
  for (let i = 0; i < bytes.length; i += passo) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + passo));
  return btoa(bin);
}

function definirStatus(id, texto, classe = '') {
  const p = el(id);
  p.textContent = texto;
  p.className = `status ${classe}`.trim();
}

function novoElemento(tag, props = {}, filhos = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const f of filhos) if (f) e.append(f);
  return e;
}

// ---------------------------------------------------------------- aba do site
async function abaDoSite() {
  const [ativa] = await chrome.tabs.query({ url: `${ORIGEM}/*`, active: true, lastFocusedWindow: true });
  if (ativa) return ativa;
  const abas = await chrome.tabs.query({ url: `${ORIGEM}/*` });
  return abas.find((a) => a.active) || abas[0] || null;
}

async function falarCom(tabId, tipo, dados = {}) {
  let resposta;
  // a página pode ainda estar carregando (o script da extensão entra no fim do carregamento)
  for (let tentativa = 1; ; tentativa++) {
    try {
      resposta = await chrome.tabs.sendMessage(tabId, { tipo, dados });
      break;
    } catch (_) {
      if (tentativa >= 10) throw new Error('A página do Contador Online não respondeu. Recarregue a aba (F5) e tente de novo.');
      await sleep(500);
    }
  }
  if (!resposta?.ok) throw new Error(resposta?.erro || 'Falha de comunicação com a página.');
  return resposta;
}

function esperarCarregar(tabId, timeout = 30000) {
  return new Promise((resolve) => {
    const fim = setTimeout(() => { chrome.tabs.onUpdated.removeListener(ouvir); resolve(false); }, timeout);
    function ouvir(id, info) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(fim);
        chrome.tabs.onUpdated.removeListener(ouvir);
        resolve(true);
      }
    }
    chrome.tabs.onUpdated.addListener(ouvir);
  });
}

/** Abre um formulário "Criar obrigação" limpo e espera ficar pronto. */
async function abrirFormularioNovo(tabId) {
  const carregou = esperarCarregar(tabId);
  await chrome.tabs.update(tabId, { url: URL_NOVO });
  await carregou;
  const fim = Date.now() + 30000;
  while (Date.now() < fim) {
    try {
      const r = await chrome.tabs.sendMessage(tabId, { tipo: 'co:ping' });
      if (r?.ok && r.pagina === 'login') throw new Error('Sessão do Contador Online encerrada: faça login e tente de novo.');
      if (r?.ok && r.pronto) return;
    } catch (e) {
      if (/login/.test(e.message)) throw e;
    }
    await sleep(400);
  }
  throw new Error('O formulário "Criar obrigação" não carregou em 30 s.');
}

async function exigirAba() {
  const aba = await abaDoSite();
  if (!aba) throw new Error('Abra o Contador Online e faça login (botão "Abrir Criar obrigação").');
  return aba;
}

async function verificarSite() {
  const aba = await abaDoSite();
  if (!aba) {
    definirStatus('site-status', 'Contador Online não está aberto. Clique em "Abrir Criar obrigação" e faça login.', 'aviso');
    return null;
  }
  try {
    const r = await falarCom(aba.id, 'co:ping');
    if (r.pagina === 'login') definirStatus('site-status', 'Faça login no Contador Online.', 'aviso');
    else if (r.pronto) definirStatus('site-status', 'Conectado ao formulário de cadastro.', 'ok');
    else definirStatus('site-status', 'Contador Online aberto. A extensão abre o formulário quando precisar.', 'ok');
  } catch (e) {
    definirStatus('site-status', e.message, 'aviso');
  }
  return aba;
}

// ---------------------------------------------------------------- listas e configuração
function preencherSelect(select, opcoes, escolhido) {
  select.replaceChildren(novoElemento('option', { value: '', text: 'Selecione…' }));
  for (const o of opcoes) select.append(novoElemento('option', { value: o, text: o }));
  if (escolhido && opcoes.includes(escolhido)) select.value = escolhido;
}

async function carregarListas(forcarSite = false) {
  let listas = await db.lerListasSite();
  if (forcarSite || !listas) {
    const aba = await exigirAba();
    const r = await falarCom(aba.id, 'co:ping');
    if (!r.pronto) await abrirFormularioNovo(aba.id);
    const op = await falarCom(aba.id, 'co:opcoes');
    listas = { departamentos: op.departamentos, tipos: op.tipos };
    await db.salvarListasSite(listas);
  }
  const cfg = lerFormulario();
  preencherSelect(el('cfg-departamento'), listas.departamentos, cfg.departamento || (await db.lerConfig())?.departamento);
  preencherSelect(el('cfg-tipo'), listas.tipos, cfg.tipo || (await db.lerConfig())?.tipo);
}

function lerFormulario() {
  const f = el('form-config');
  return {
    departamento: el('cfg-departamento').value,
    tipo: el('cfg-tipo').value,
    descricao: el('cfg-descricao').value.trim(),
    competencia: el('cfg-competencia').value.trim(),
    usuarioModo: f.querySelector('input[name=usuarioModo]:checked')?.value || '',
    aprovacao: f.querySelector('input[name=aprovacao]:checked')?.value || '',
  };
}

function aplicarFormulario(cfg) {
  if (!cfg) return;
  el('cfg-descricao').value = cfg.descricao || '';
  el('cfg-competencia').value = cfg.competencia || '';
  for (const nome of ['usuarioModo', 'aprovacao']) {
    const r = el('form-config').querySelector(`input[name=${nome}][value="${cfg[nome]}"]`);
    if (r) r.checked = true;
  }
}

function atualizarRegrasFormulario() {
  const cfg = lerFormulario();
  const auto = el('form-config').querySelector('input[name=aprovacao][value=automatica]');
  const bloquearAuto = cfg.usuarioModo === 'manual';
  auto.disabled = bloquearAuto;
  auto.closest('label').classList.toggle('desabilitada', bloquearAuto);
  auto.closest('label').title = bloquearAuto ? 'A aprovação automática exige o usuário preenchido pela extensão.' : '';
  if (bloquearAuto && auto.checked) el('form-config').querySelector('input[name=aprovacao][value=manual]').checked = true;
}

function mostrarErrosConfig(erros) {
  const p = el('cfg-erros');
  p.hidden = !erros.length;
  p.textContent = erros.join(' ');
  return !erros.length;
}

// ---------------------------------------------------------------- pasta
async function escolherPasta() {
  try {
    const handle = await window.showDirectoryPicker({ id: 'guias-co', mode: 'read' });
    await db.salvarPasta(handle);
    estado.pasta = handle;
    limparConferencia();
    await mostrarPasta();
  } catch (e) {
    if (e.name !== 'AbortError') definirStatus('pasta-nome', 'Não foi possível abrir a pasta escolhida.', 'erro');
  }
}

async function mostrarPasta() {
  const h = estado.pasta;
  el('btn-permitir').hidden = true;
  if (!h) { definirStatus('pasta-nome', 'Nenhuma pasta escolhida.'); return false; }
  const perm = await h.queryPermission({ mode: 'read' });
  if (perm === 'granted') { definirStatus('pasta-nome', `Pasta: ${h.name}`, 'ok'); return true; }
  definirStatus('pasta-nome', `Pasta: ${h.name} — o Chrome precisa da sua permissão para ler.`, 'aviso');
  el('btn-permitir').hidden = false;
  return false;
}

async function permitirPasta() {
  if (!estado.pasta) return;
  const perm = await estado.pasta.requestPermission({ mode: 'read' });
  if (perm === 'granted') await mostrarPasta();
}

async function listarArquivos() {
  const arquivos = [];
  for await (const entrada of estado.pasta.values()) {
    if (entrada.kind === 'file') arquivos.push(entrada);
  }
  arquivos.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
  return arquivos;
}

// ---------------------------------------------------------------- conferência
function limparConferencia() {
  estado.itens = [];
  estado.ignorados = [];
  el('lista-arquivos').replaceChildren();
  el('analise-resumo').textContent = '';
  el('btn-enviar').disabled = true;
}

function situacao(item) {
  if (item.resultado) return item.resultado.status;
  if (item.bloqueios.length) return 'bloqueado';
  if (item.pendencias.length) return 'pendente';
  return 'pronto';
}

const ROTULO = {
  pronto: ['Pronto', 'ok'], pendente: ['Revisar', 'aviso'], bloqueado: ['Não será enviado', 'erro'],
  enviado: ['Enviado', 'ok'], erro: ['Erro', 'erro'], indefinido: ['Verificar', 'aviso'],
  pulado: ['Pulado', 'neutro'], nao_enviado: ['Não enviado', 'aviso'], enviando: ['Enviando…', 'neutro'],
};

function renderItem(item, atual = false) {
  const s = situacao(item);
  const [rotulo, classe] = ROTULO[s] || [s, 'neutro'];
  const g = item.guia;
  const partes = [];
  if (item.empresaTexto) partes.push(item.empresaTexto);
  if (item.numeroUsuario) partes.push(item.usuarioEscolhido ? `${item.numeroUsuario}º usuário: ${item.usuarioEscolhido}` : `${item.numeroUsuario}º usuário da lista`);
  if (g) {
    partes.push(g.tipoDescricao);
    if (g.vencimento) partes.push(`venc. ${g.vencimento}`);
    if (g.valor != null) partes.push(`R$ ${formatarValorBR(g.valor)}`);
  }
  const ul = novoElemento('ul');
  for (const b of item.bloqueios) ul.append(novoElemento('li', { class: 'b', text: b }));
  for (const p of item.pendencias) ul.append(novoElemento('li', { class: 'p', text: p }));
  for (const a of item.avisos) ul.append(novoElemento('li', { class: 'a', text: a }));
  if (item.resultado?.mensagem && !item.bloqueios.includes(item.resultado.mensagem)) ul.append(novoElemento('li', { class: item.resultado.status === 'enviado' ? 'a' : 'b', text: item.resultado.mensagem }));

  const li = novoElemento('li', { class: `item ${classe === 'neutro' ? '' : classe} ${atual ? 'atual' : ''}`.trim() }, [
    novoElemento('div', { class: 'cab' }, [
      novoElemento('span', { class: 'nome', text: item.arquivo }),
      novoElemento('span', { class: `chip ${classe}`, text: rotulo }),
    ]),
    partes.length ? novoElemento('div', { class: 'det', text: partes.join(' · ') }) : null,
    ul.children.length ? ul : null,
  ]);
  return li;
}

function renderLista(indiceAtual = -1) {
  const lista = el('lista-arquivos');
  lista.replaceChildren(...estado.itens.map((it, i) => renderItem(it, i === indiceAtual)));
  if (estado.ignorados.length) {
    lista.append(novoElemento('li', { class: 'item' }, [
      novoElemento('div', { class: 'det', text: `Ignorados (não são PDF): ${estado.ignorados.join(', ')}` }),
    ]));
  }
  const atual = lista.querySelector('.atual');
  atual?.scrollIntoView({ block: 'nearest' });
}

function resumoConferencia() {
  const c = { pronto: 0, pendente: 0, bloqueado: 0 };
  for (const it of estado.itens) c[situacao(it)] = (c[situacao(it)] || 0) + 1;
  const total = estado.itens.reduce((s, it) => s + (!it.bloqueios.length && it.guia?.valor ? it.guia.valor : 0), 0);
  definirStatus('analise-resumo',
    `${estado.itens.length} PDF(s): ${c.pronto} pronto(s), ${c.pendente} para revisar, ${c.bloqueado} não serão enviados. ` +
    `Total das guias enviáveis: R$ ${formatarValorBR(total)}.`,
    c.bloqueado || c.pendente ? 'aviso' : 'ok');
}

async function analisar() {
  if (estado.rodando) return;
  definirStatus('analise-resumo', 'Conferindo…');
  const cfg = lerFormulario();
  // a conferência usa competência e tipo para comparar com a guia
  if (!mostrarErrosConfig(validarConfig(cfg))) { definirStatus('analise-resumo', 'Corrija os dados do envio.', 'erro'); return; }
  if (!estado.pasta || !(await mostrarPasta())) {
    definirStatus('analise-resumo', 'Escolha a pasta e permita o acesso antes de analisar.', 'erro');
    return;
  }
  travar(true, 'analisar');
  limparConferencia();
  try {
    const aba = await exigirAba();
    definirStatus('analise-resumo', 'Lendo a pasta…');
    const arquivos = await listarArquivos();
    const historico = await db.lerHistorico();
    const hoje = new Date();

    for (const [i, entrada] of arquivos.entries()) {
      definirStatus('analise-resumo', `Lendo ${i + 1} de ${arquivos.length}: ${entrada.name}`);
      const nome = lerNomeArquivo(entrada.name);
      if (nome.extensao !== 'pdf') { estado.ignorados.push(entrada.name); continue; }
      const file = await entrada.getFile();
      const item = {
        arquivo: entrada.name, entrada, tamanho: file.size, modificado: file.lastModified,
        nome, apelido: nome.apelido || '', guia: null, erroLeitura: null,
        numeroUsuario: cfg.usuarioModo === 'arquivo' ? (lerNumeroUsuario(entrada.name).numero || null) : null,
        chave: chaveArquivo(entrada.name, file.size, file.lastModified),
        bloqueios: [], pendencias: [], avisos: [],
      };
      const enviadoEm = historico[item.chave];
      if (enviadoEm) item.duplicado = new Date(enviadoEm).toLocaleString('pt-BR');
      if (nome.ok && file.size > 0 && file.size <= LIMITE_TAMANHO_BYTES) {
        try {
          const texto = await extrairTexto(pdfjs, new Uint8Array(await file.arrayBuffer()));
          item.guia = lerGuia(texto);
        } catch (_) {
          item.erroLeitura = 'Não foi possível ler o PDF (protegido por senha, corrompido ou digitalizado como imagem).';
        }
      }
      estado.itens.push(item);
    }

    // empresas: uma busca por apelido no próprio Contador Online
    const apelidos = [...new Set(estado.itens.filter((it) => it.nome.ok).map((it) => it.apelido))];
    const empresas = new Map();
    if (apelidos.length) {
      definirStatus('analise-resumo', 'Conferindo apelidos no Contador Online…');
      await abrirFormularioNovo(aba.id);
      for (const ap of apelidos) {
        const { textos } = await falarCom(aba.id, 'co:sugestoes', { termo: ap });
        empresas.set(ap, escolherEmpresa(ap, textos));
      }
    }

    for (const item of estado.itens) {
      const av = avaliarItem(item, cfg, hoje);
      item.bloqueios = av.bloqueios;
      item.pendencias = av.pendencias;
      item.avisos = av.avisos;
      const emp = empresas.get(item.apelido);
      if (item.nome.ok && emp) {
        if (!emp.ok) item.bloqueios.push(emp.erro);
        else {
          item.empresa = emp.empresa;
          item.empresaTexto = emp.empresa.texto;
          const doc = conferirDocumento(item.guia?.cnpj, emp.empresa.documento);
          item.conferenciaDocumento = doc.status;
          if (doc.status === 'divergente') item.bloqueios.push(`CNPJ/CPF da guia (${item.guia.cnpj}) não é da empresa ${emp.empresa.texto}.`);
        }
      }
    }
    estado.cfgAnalise = JSON.stringify(cfg);
    renderLista();
    resumoConferencia();
    el('btn-enviar').disabled = !estado.itens.some((it) => !it.bloqueios.length);
  } catch (e) {
    definirStatus('analise-resumo', e.message, 'erro');
  } finally {
    travar(false);
  }
}

// ---------------------------------------------------------------- envio
function travar(sim, modo = 'enviar') {
  estado.rodando = sim;
  for (const id of ['btn-pasta', 'btn-permitir', 'btn-analisar', 'btn-atualizar-listas', 'btn-abrir-site']) el(id).disabled = sim;
  for (const c of el('form-config').elements) c.disabled = sim;
  if (!sim) atualizarRegrasFormulario();
  el('btn-enviar').disabled = sim || !estado.itens.some((it) => !it.bloqueios.length);
  el('btn-parar').hidden = !(sim && modo === 'enviar');
}

function confirmarAutomatico(qtd, pendentes) {
  el('dlg-texto').textContent =
    `${qtd} guia(s) serão enviadas ao Contador Online sem revisão, e os clientes recebem o e-mail de inclusão.` +
    (pendentes ? ` ${pendentes} guia(s) com pendência não serão enviadas.` : '');
  const dlg = el('dlg-confirmar');
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    dlg.showModal();
  });
}

function aguardarDecisao(titulo, avisos) {
  el('aprovacao-titulo').textContent = titulo;
  el('aprovacao-avisos').replaceChildren(...avisos.map((a) => novoElemento('li', { text: a })));
  el('aprovacao').hidden = false;
  el('btn-ok').focus();
  return new Promise((resolve) => { estado.decidir = resolve; }).finally(() => {
    estado.decidir = null;
    el('aprovacao').hidden = true;
  });
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  // decisão tomada na barra exibida dentro do site
  if (sender.id !== chrome.runtime.id || msg?.tipo !== 'co:decisao') return;
  if (estado.decidir && ['enviar', 'pular', 'parar'].includes(msg.decisao)) estado.decidir(msg.decisao);
});

async function enviarTodos() {
  if (estado.rodando) return;
  const cfg = lerFormulario();
  if (!mostrarErrosConfig(validarConfig(cfg))) return;
  if (estado.cfgAnalise !== JSON.stringify(cfg)) {
    definirStatus('progresso-texto', 'Os dados do envio mudaram depois da conferência. Clique em "Analisar arquivos" de novo.', 'erro');
    el('progresso').hidden = false;
    return;
  }
  const automatica = cfg.aprovacao === 'automatica';
  const candidatos = estado.itens.filter((it) => !it.bloqueios.length && !it.resultado);
  const enviaveis = automatica ? candidatos.filter((it) => !it.pendencias.length) : candidatos;
  if (!enviaveis.length) {
    el('progresso').hidden = false;
    definirStatus('progresso-texto', automatica ? 'Nenhuma guia sem pendências para o envio automático.' : 'Nenhuma guia para enviar.', 'aviso');
    return;
  }
  if (automatica && !(await confirmarAutomatico(enviaveis.length, candidatos.length - enviaveis.length))) return;

  let aba;
  try { aba = await exigirAba(); } catch (e) { definirStatus('site-status', e.message, 'erro'); return; }

  const relatorio = {
    id: `r${Date.now()}`, inicio: new Date().toISOString(), fim: null, pasta: estado.pasta?.name || '',
    config: { ...cfg }, interrompido: false, itens: [], ignorados: [...estado.ignorados],
  };
  estado.parar = false;
  travar(true);
  el('progresso').hidden = false;
  el('btn-relatorio').hidden = true;
  const barra = el('barra');
  barra.max = enviaveis.length;
  barra.value = 0;
  let falhasSeguidas = 0;

  // pendentes no automático e bloqueados entram no relatório como não enviados
  for (const it of estado.itens) {
    if (it.bloqueios.length) it.resultado = { status: 'nao_enviado', mensagem: it.bloqueios[0] };
    else if (automatica && it.pendencias.length) it.resultado = { status: 'nao_enviado', mensagem: 'Pendência impede o envio automático.' };
  }

  for (const [n, item] of enviaveis.entries()) {
    if (estado.parar) break;
    const idx = estado.itens.indexOf(item);
    const inicio = Date.now();
    item.resultado = { status: 'enviando' };
    renderLista(idx);
    definirStatus('progresso-texto', `Guia ${n + 1} de ${enviaveis.length}: ${item.arquivo}`);
    try {
      const file = await item.entrada.getFile();
      if (file.size !== item.tamanho || file.lastModified !== item.modificado) {
        throw new Error('O arquivo mudou depois da conferência. Analise de novo.');
      }
      await abrirFormularioNovo(aba.id);
      const dados = {
        apelido: item.apelido,
        textoEmpresa: item.empresa.texto,
        departamento: cfg.departamento,
        usuarioModo: cfg.usuarioModo,
        numeroUsuario: item.numeroUsuario,
        tipo: cfg.tipo,
        descricao: montarDescricao(cfg.descricao, {
          arquivo: item.arquivo.replace(/\.pdf$/i, ''), apelido: item.apelido, competencia: cfg.competencia,
          tipo: cfg.tipo, vencimento: item.guia?.vencimento,
        }),
        competencia: cfg.competencia,
        vencimento: item.guia?.vencimento || '',
        valorDigitos: item.guia?.valor != null ? valorParaDigitos(item.guia.valor) : '',
        valorTexto: item.guia?.valor != null ? formatarValorBR(item.guia.valor) : '',
        arquivo: { nome: item.arquivo, mime: 'application/pdf', base64: bytesParaBase64(new Uint8Array(await file.arrayBuffer())) },
      };
      // Sem vencimento/valor no PDF o item tem pendência: só chega aqui no modo manual,
      // e o campo fica vazio para o usuário completar antes do OK.
      await falarComPreenchimento(aba.id, dados, item);

      let decisao = 'enviar';
      if (!automatica) {
        const titulo = `Guia ${n + 1} de ${enviaveis.length}: ${item.arquivo}`;
        const avisos = [...item.pendencias, ...item.avisos];
        await falarCom(aba.id, 'co:aprovar', { titulo, avisos, exigeUsuario: !item.usuarioEscolhido }).catch(() => {});
        estado.exigeUsuario = !item.usuarioEscolhido;
        await chrome.tabs.update(aba.id, { active: true });
        decisao = await aguardarDecisao(titulo, avisos);
        await falarCom(aba.id, 'co:fecharBarra').catch(() => {});
      }
      if (decisao === 'parar') { estado.parar = true; item.resultado = { status: 'pulado', mensagem: 'Envio interrompido pelo usuário.' }; }
      else if (decisao === 'pular') item.resultado = { status: 'pulado', mensagem: 'Pulado na revisão.' };
      else {
        const r = await falarCom(aba.id, 'co:enviar');
        item.resultado = { status: r.status, mensagem: r.mensagem, campos: r.campos, emailsCopia: r.emailsCopia };
        if (r.status === 'enviado') await db.registrarEnvio(item.chave);
      }
    } catch (e) {
      item.resultado = { status: 'erro', mensagem: e.message };
    }
    item.resultado.duracaoMs = Date.now() - inicio;
    item.resultado.horario = new Date().toISOString();
    falhasSeguidas = ['erro', 'indefinido'].includes(item.resultado.status) ? falhasSeguidas + 1 : 0;
    barra.value = n + 1;
    renderLista(idx);
    if (falhasSeguidas >= MAX_FALHAS_SEGUIDAS) {
      estado.parar = true;
      relatorio.motivoInterrupcao = `${MAX_FALHAS_SEGUIDAS} falhas seguidas: envio interrompido por segurança.`;
    }
  }

  for (const it of enviaveis) if (!it.resultado || it.resultado.status === 'enviando') it.resultado = { status: 'pulado', mensagem: 'Não processado (envio interrompido).' };
  relatorio.interrompido = estado.parar;
  relatorio.fim = new Date().toISOString();
  relatorio.itens = estado.itens.map(paraRelatorio);
  await db.salvarRelatorio(relatorio);
  estado.ultimoRelatorio = relatorio.id;
  travar(false);
  el('btn-enviar').disabled = true; // evita reenviar a mesma conferência
  renderLista();
  const enviados = relatorio.itens.filter((i) => i.status === 'enviado').length;
  definirStatus('progresso-texto',
    `${relatorio.interrompido ? 'Envio interrompido' : 'Concluído'}: ${enviados} enviada(s) de ${relatorio.itens.length}.` +
    (relatorio.motivoInterrupcao ? ` ${relatorio.motivoInterrupcao}` : ''),
    relatorio.interrompido || enviados < relatorio.itens.length ? 'aviso' : 'ok');
  el('btn-relatorio').hidden = false;
  abrirRelatorio(relatorio.id);
}

async function falarComPreenchimento(tabId, dados, item) {
  const r = await falarCom(tabId, 'co:preencher', dados);
  item.usuarioEscolhido = r.usuarioEscolhido;
}

function paraRelatorio(it) {
  const g = it.guia || {};
  const r = it.resultado || { status: 'nao_enviado', mensagem: '' };
  return {
    arquivo: it.arquivo, tamanho: it.tamanho, apelido: it.apelido, empresa: it.empresaTexto || '',
    guiaTipo: g.tipoDescricao || '', cnpjGuia: g.cnpj || '', periodoGuia: g.periodo || '', numeroDocumento: g.numeroDocumento || '',
    vencimento: g.vencimento || '', valor: g.valor ?? null, conferenciaDocumento: it.conferenciaDocumento || 'nao_verificado',
    status: r.status, mensagem: r.mensagem || '', bloqueios: it.bloqueios, pendencias: it.pendencias, avisos: it.avisos,
    usuario: r.campos?.usuario || it.usuarioEscolhido || '', numeroUsuario: it.numeroUsuario || null, descricao: r.campos?.descricao || '',
    valorEnviado: r.campos?.valor || '', vencimentoEnviado: r.campos?.vencimento || '', competenciaEnviada: r.campos?.competencia || '',
    emailsCopia: r.emailsCopia ?? null, horario: r.horario || '', duracaoMs: r.duracaoMs ?? null,
  };
}

function abrirRelatorio(id) {
  chrome.tabs.create({ url: chrome.runtime.getURL(`report.html#${encodeURIComponent(id || '')}`) });
}

// ---------------------------------------------------------------- eventos
el('btn-pasta').addEventListener('click', escolherPasta);
el('btn-permitir').addEventListener('click', permitirPasta);
el('btn-analisar').addEventListener('click', analisar);
el('btn-enviar').addEventListener('click', enviarTodos);
el('btn-parar').addEventListener('click', () => {
  estado.parar = true;
  definirStatus('progresso-texto', 'Parando após a guia atual…', 'aviso');
  if (estado.decidir) estado.decidir('parar');
});
el('btn-ok').addEventListener('click', async () => {
  if (estado.exigeUsuario) {
    const aba = await abaDoSite();
    const r = aba && await falarCom(aba.id, 'co:ler').catch(() => null);
    if (!r?.campos?.usuario) { el('aprovacao-titulo').textContent = 'Escolha o usuário no formulário do site antes de enviar.'; return; }
  }
  estado.decidir?.('enviar');
});
el('btn-pular').addEventListener('click', () => estado.decidir?.('pular'));
el('btn-relatorio').addEventListener('click', () => abrirRelatorio(estado.ultimoRelatorio));
el('btn-historico').addEventListener('click', () => abrirRelatorio(''));
el('btn-abrir-site').addEventListener('click', async () => {
  const aba = await abaDoSite();
  if (aba) { await chrome.tabs.update(aba.id, { url: URL_NOVO, active: true }); await chrome.windows.update(aba.windowId, { focused: true }); }
  else await chrome.tabs.create({ url: URL_NOVO });
  setTimeout(verificarSite, 2500);
});
el('btn-atualizar-listas').addEventListener('click', async () => {
  travar(true, 'listas');
  try {
    await carregarListas(true);
    definirStatus('site-status', 'Listas de departamentos e tipos atualizadas.', 'ok');
  } catch (e) {
    definirStatus('site-status', e.message, 'erro');
  } finally { travar(false); }
});

el('cfg-competencia').addEventListener('input', (ev) => {
  const d = ev.target.value.replace(/\D/g, '').slice(0, 6);
  ev.target.value = d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
});
el('form-config').addEventListener('change', async () => {
  atualizarRegrasFormulario();
  await db.salvarConfig(lerFormulario());
  if (estado.itens.length) el('btn-enviar').disabled = true; // exige nova conferência
  if (estado.itens.length) definirStatus('analise-resumo', 'Dados alterados: clique em "Analisar arquivos" de novo.', 'aviso');
});
el('form-config').addEventListener('submit', (ev) => ev.preventDefault());

// ---------------------------------------------------------------- início
(async function iniciar() {
  aplicarFormulario(await db.lerConfig());
  if (!el('form-config').querySelector('input[name=usuarioModo]:checked')) el('form-config').querySelector('input[name=usuarioModo][value=manual]').checked = true;
  if (!el('form-config').querySelector('input[name=aprovacao]:checked')) el('form-config').querySelector('input[name=aprovacao][value=manual]').checked = true;
  atualizarRegrasFormulario();
  try { estado.pasta = await db.lerPasta() ?? null; } catch (_) { estado.pasta = null; }
  await mostrarPasta();
  await verificarSite();
  try { await carregarListas(false); } catch (e) { definirStatus('site-status', e.message, 'aviso'); }
})();
