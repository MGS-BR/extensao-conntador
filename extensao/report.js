import { lerRelatorios } from './src/armazenamento.js';
import { analisarRelatorio, formatarDuracao, STATUS, NOMES_CONFIG } from './src/relatorio.js';
import { formatarValorBR, gerarCSV } from './src/core.js';

const el = (id) => document.getElementById(id);
const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR') : '');
let atual = null;

function novo(tag, props = {}, filhos = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const f of filhos) if (f != null) e.append(f);
  return e;
}

function mostrarLista(relatorios, mensagem) {
  el('relatorio').hidden = true;
  el('vazio').hidden = false;
  el('titulo').textContent = 'Relatórios de envio de guias';
  el('subtitulo').textContent = '';
  for (const id of ['btn-csv', 'btn-imprimir']) el(id).hidden = true;
  el('vazio-msg').textContent = mensagem || (relatorios.length ? 'Escolha um relatório.' : 'Nenhum envio realizado ainda.');
  el('lista-relatorios').replaceChildren(...relatorios.map((r) => {
    const env = r.itens.filter((i) => i.status === 'enviado').length;
    return novo('li', {}, [novo('a', { href: `#${encodeURIComponent(r.id)}`, text: `${dataHora(r.inicio)} · pasta ${r.pasta || '-'} · ${env}/${r.itens.length} enviada(s)${r.interrompido ? ' · interrompido' : ''}` })]);
  }));
}

function chip(status) {
  const s = STATUS[status] || { rotulo: status, classe: 'neutro' };
  return novo('span', { class: `chip ${s.classe}`, text: s.rotulo });
}

function celula(rotulo, conteudo, classe = '') {
  const td = novo('td', { 'data-rotulo': rotulo, class: classe });
  if (conteudo instanceof Node) td.append(conteudo); else td.textContent = conteudo ?? '';
  return td;
}

function renderItens() {
  const filtro = el('f-status').value;
  const busca = el('f-busca').value.trim().toLowerCase();
  const linhas = atual.itens.filter((i) => (!filtro || i.status === filtro)
    && (!busca || `${i.arquivo} ${i.empresa} ${i.apelido}`.toLowerCase().includes(busca)));
  el('itens').replaceChildren(...linhas.map((i) => {
    const det = novo('div');
    if (i.mensagem && !(i.bloqueios || []).includes(i.mensagem)) det.append(novo('span', { text: i.mensagem }));
    const ul = novo('ul');
    for (const b of i.bloqueios || []) ul.append(novo('li', { class: 'b', text: b }));
    for (const p of i.pendencias || []) ul.append(novo('li', { class: 'p', text: p }));
    for (const a of i.avisos || []) ul.append(novo('li', { class: 'a', text: a }));
    if (ul.children.length) det.append(ul);
    const extras = [];
    if (i.usuario) extras.push(`Usuário: ${i.usuario}${i.numeroUsuario ? ` (nº ${i.numeroUsuario} do arquivo)` : ''}`);
    if (i.emailsCopia != null) extras.push(`${i.emailsCopia} e-mail(s) de cópia`);
    if (i.horario) extras.push(new Date(i.horario).toLocaleTimeString('pt-BR'));
    if (extras.length) det.append(novo('span', { class: 'mini', text: extras.join(' · ') }));

    const guia = novo('div', {}, [
      document.createTextNode(i.guiaTipo || '—'),
      i.periodoGuia ? novo('span', { class: 'mini', text: `Período ${i.periodoGuia}` }) : null,
      i.numeroDocumento ? novo('span', { class: 'mini', text: `Doc. ${i.numeroDocumento}` }) : null,
    ]);
    const empresa = novo('div', {}, [
      document.createTextNode(i.empresa || (i.apelido ? `${i.apelido} (não localizada)` : '—')),
      i.cnpjGuia ? novo('span', { class: 'mini', text: `CNPJ guia ${i.cnpjGuia}${i.conferenciaDocumento === 'ok' ? ' ✓' : ''}` }) : null,
    ]);
    return novo('tr', {}, [
      celula('Arquivo', i.arquivo, 'arquivo'),
      celula('Empresa', empresa),
      celula('Guia', guia),
      celula('Vencimento', i.vencimentoEnviado || i.vencimento || '—'),
      celula('Valor', i.valor != null ? `R$ ${formatarValorBR(i.valor)}` : (i.valorEnviado ? `R$ ${i.valorEnviado}` : '—'), 'n'),
      celula('Situação', chip(i.status)),
      celula('Detalhes', det, 'detalhes'),
    ]);
  }));
  el('sem-itens').hidden = linhas.length > 0;
}

function mostrar(rel) {
  atual = rel;
  const a = analisarRelatorio(rel);
  el('vazio').hidden = true;
  el('relatorio').hidden = false;
  for (const id of ['btn-csv', 'btn-imprimir']) el(id).hidden = false;
  document.title = `Relatório ${dataHora(rel.inicio)}`;
  el('titulo').textContent = 'Relatório de envio de guias';
  el('subtitulo').textContent = `${dataHora(rel.inicio)} · duração ${formatarDuracao(a.resumo.duracaoMs)} · pasta "${rel.pasta || '-'}"`;

  const faixa = el('faixa-interrompido');
  faixa.hidden = !rel.interrompido;
  faixa.textContent = rel.interrompido ? `Envio interrompido. ${rel.motivoInterrupcao || ''}`.trim() : '';

  el('n-total').textContent = a.resumo.total;
  el('n-enviadas').textContent = a.resumo.enviadas;
  el('n-erros').textContent = a.resumo.erros;
  el('n-nao').textContent = a.resumo.naoEnviadas;
  el('n-puladas').textContent = a.resumo.puladas;
  el('v-enviado').textContent = a.brl(a.resumo.valorEnviado);
  el('v-pendente').textContent = a.brl(a.resumo.valorNaoEnviado);

  el('atencao').replaceChildren(...a.atencao.map((x) => novo('li', { class: x.classe, text: x.texto })));

  const c = rel.config || {};
  const pares = [
    ['Departamento', c.departamento], ['Tipo de obrigação', c.tipo], ['Descrição', c.descricao],
    ['Competência', c.competencia], ['Usuário', NOMES_CONFIG.usuarioModo[c.usuarioModo]],
    ['Aprovação', NOMES_CONFIG.aprovacao[c.aprovacao]],
  ];
  el('config').replaceChildren(...pares.flatMap(([k, v]) => [novo('dt', { text: k }), novo('dd', { text: v || '—' })]));

  el('por-tipo').replaceChildren(...a.porTipo.map((g) => novo('tr', {}, [
    novo('td', { text: g.nome }), novo('td', { class: 'n', text: String(g.qtd) }),
    novo('td', { class: 'n', text: String(g.enviadas) }), novo('td', { class: 'n', text: a.brl(g.valorEnviado) }),
  ])));
  el('por-empresa').replaceChildren(...a.porEmpresa.map((g) => novo('tr', {}, [
    novo('td', { text: g.nome }), novo('td', { class: 'n', text: String(g.qtd) }),
    novo('td', { class: 'n', text: String(g.enviadas) }), novo('td', { class: 'n', text: a.brl(g.valorEnviado) }),
    novo('td', {}, [novo('span', { class: `chip ${g.problemas ? 'aviso' : 'ok'}`, text: g.problemas ? `${g.problemas} não enviada(s)` : 'Todas enviadas' })]),
  ])));

  el('ignorados').textContent = rel.ignorados?.length ? `Arquivos ignorados (não são PDF): ${rel.ignorados.join(', ')}` : '';
  renderItens();
}

function exportarCSV() {
  if (!atual) return;
  const colunas = [
    { titulo: 'Arquivo', valor: (i) => i.arquivo },
    { titulo: 'Apelido', valor: (i) => i.apelido },
    { titulo: 'Empresa', valor: (i) => i.empresa },
    { titulo: 'Guia', valor: (i) => i.guiaTipo },
    { titulo: 'CNPJ/CPF da guia', valor: (i) => i.cnpjGuia },
    { titulo: 'Período da guia', valor: (i) => i.periodoGuia },
    { titulo: 'Nº documento', valor: (i) => i.numeroDocumento },
    { titulo: 'Vencimento', valor: (i) => i.vencimentoEnviado || i.vencimento },
    { titulo: 'Valor', valor: (i) => (i.valor != null ? formatarValorBR(i.valor) : i.valorEnviado) },
    { titulo: 'Situação', valor: (i) => STATUS[i.status]?.rotulo || i.status },
    { titulo: 'Mensagem', valor: (i) => i.mensagem },
    { titulo: 'Bloqueios', valor: (i) => (i.bloqueios || []).join(' | ') },
    { titulo: 'Pendências', valor: (i) => (i.pendencias || []).join(' | ') },
    { titulo: 'Avisos', valor: (i) => (i.avisos || []).join(' | ') },
    { titulo: 'Usuário', valor: (i) => i.usuario },
    { titulo: 'Nº do usuário no arquivo', valor: (i) => i.numeroUsuario ?? '' },
    { titulo: 'Descrição enviada', valor: (i) => i.descricao },
    { titulo: 'Competência enviada', valor: (i) => i.competenciaEnviada },
    { titulo: 'E-mails de cópia', valor: (i) => i.emailsCopia },
    { titulo: 'Horário', valor: (i) => (i.horario ? new Date(i.horario).toLocaleString('pt-BR') : '') },
  ];
  const blob = new Blob([gerarCSV(atual.itens, colunas)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = novo('a', { href: url, download: `relatorio-guias-${atual.inicio.slice(0, 10)}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function carregar() {
  const relatorios = await lerRelatorios();
  const id = decodeURIComponent(location.hash.slice(1));
  if (!id) return mostrarLista(relatorios);
  const rel = relatorios.find((r) => r.id === id);
  if (!rel) return mostrarLista(relatorios, 'Relatório não encontrado (os 30 mais recentes ficam guardados).');
  mostrar(rel);
}

el('f-status').addEventListener('change', renderItens);
el('f-busca').addEventListener('input', renderItens);
el('btn-csv').addEventListener('click', exportarCSV);
el('btn-imprimir').addEventListener('click', () => window.print());
window.addEventListener('hashchange', carregar);
carregar();
