// Análise do relatório (função pura, testada em Node).
import { diasAteVencimento, formatarValorBR } from './core.js';

export const STATUS = {
  enviado: { rotulo: 'Enviada', classe: 'ok' },
  erro: { rotulo: 'Erro', classe: 'erro' },
  indefinido: { rotulo: 'Verificar no site', classe: 'aviso' },
  nao_enviado: { rotulo: 'Não enviada', classe: 'aviso' },
  pulado: { rotulo: 'Pulada', classe: 'neutro' },
};

export const NOMES_CONFIG = {
  usuarioModo: { manual: 'Escolhido manualmente', primeiro: 'Primeiro da lista', ultimo: 'Último da lista', arquivo: 'Pelo número no nome do arquivo' },
  aprovacao: { manual: 'Manual (revisão de cada guia)', automatica: 'Automática' },
};

const brl = (v) => `R$ ${formatarValorBR(v || 0)}`;

export function analisarRelatorio(rel, hoje = new Date()) {
  const itens = rel.itens || [];
  const conta = (s) => itens.filter((i) => i.status === s).length;
  const soma = (lista) => lista.reduce((t, i) => t + (Number.isFinite(i.valor) ? i.valor : 0), 0);
  const enviados = itens.filter((i) => i.status === 'enviado');
  const naoEnviados = itens.filter((i) => i.status !== 'enviado');

  const resumo = {
    total: itens.length,
    enviadas: enviados.length,
    erros: conta('erro') + conta('indefinido'),
    naoEnviadas: conta('nao_enviado'),
    puladas: conta('pulado'),
    ignorados: (rel.ignorados || []).length,
    valorEnviado: soma(enviados),
    valorNaoEnviado: soma(naoEnviados),
    duracaoMs: rel.fim && rel.inicio ? new Date(rel.fim) - new Date(rel.inicio) : null,
  };

  const atencao = [];
  const add = (classe, texto) => atencao.push({ classe, texto });
  const nomes = (lista) => lista.map((i) => i.arquivo).join(', ');

  if (rel.interrompido) add('erro', rel.motivoInterrupcao || 'O envio foi interrompido antes do fim.');
  const indef = itens.filter((i) => i.status === 'indefinido');
  if (indef.length) add('erro', `${indef.length} guia(s) sem confirmação do site. Confira na Listagem de Obrigações antes de reenviar, para não duplicar: ${nomes(indef)}.`);
  const erros = itens.filter((i) => i.status === 'erro');
  if (erros.length) add('erro', `${erros.length} guia(s) com erro no envio: ${nomes(erros)}.`);
  const docDiv = itens.filter((i) => i.conferenciaDocumento === 'divergente');
  if (docDiv.length) add('erro', `${docDiv.length} guia(s) com CNPJ/CPF de outra empresa (bloqueadas): ${nomes(docDiv)}.`);
  const semEmpresa = itens.filter((i) => (i.bloqueios || []).some((b) => /não encontrado no Contador Online|corresponde a \d+ empresas/.test(b)));
  if (semEmpresa.length) add('aviso', `${semEmpresa.length} arquivo(s) com apelido não encontrado ou ambíguo: ${nomes(semEmpresa)}.`);
  const nomeRuim = itens.filter((i) => (i.bloqueios || []).some((b) => /apelido|nome/i.test(b) && !/Contador Online/.test(b)));
  if (nomeRuim.length) add('aviso', `${nomeRuim.length} arquivo(s) com nome fora do padrão "DESCRIÇÃO APELIDO.pdf": ${nomes(nomeRuim)}.`);
  const leitura = itens.filter((i) => (i.pendencias || []).some((p) => /não encontrado no PDF|divergentes no PDF|Modelo de guia/i.test(p)) || (i.bloqueios || []).some((b) => /ler o PDF/.test(b)));
  if (leitura.length) add('aviso', `${leitura.length} PDF(s) sem leitura completa de vencimento/valor: ${nomes(leitura)}.`);
  const comp = itens.filter((i) => (i.pendencias || []).some((p) => /Competência da guia/.test(p)));
  if (comp.length) add('aviso', `${comp.length} guia(s) com competência diferente da informada: ${nomes(comp)}.`);
  const tipo = itens.filter((i) => (i.pendencias || []).some((p) => /tipo escolhido|Tipo escolhido/.test(p)));
  if (tipo.length) add('aviso', `${tipo.length} guia(s) cujo modelo não combina com o tipo de obrigação escolhido: ${nomes(tipo)}.`);
  const dup = itens.filter((i) => (i.pendencias || []).some((p) => /já enviado/.test(p)));
  if (dup.length) add('aviso', `${dup.length} arquivo(s) que já tinham sido enviados antes: ${nomes(dup)}.`);
  const vencidas = enviados.filter((i) => i.vencimento && diasAteVencimento(i.vencimento, hoje) < 0);
  if (vencidas.length) add('aviso', `${vencidas.length} guia(s) enviada(s) já vencida(s) — o cliente pode precisar de guia recalculada: ${nomes(vencidas)}.`);
  const proximas = enviados.filter((i) => { const d = i.vencimento && diasAteVencimento(i.vencimento, hoje); return d != null && d >= 0 && d <= 3; });
  if (proximas.length) add('aviso', `${proximas.length} guia(s) enviada(s) vencem em até 3 dias: ${nomes(proximas)}.`);
  if (resumo.ignorados) add('aviso', `${resumo.ignorados} arquivo(s) ignorado(s) por não serem PDF.`);
  if (!atencao.length && resumo.total) add('ok', 'Nenhum ponto de atenção: todas as guias foram enviadas sem alertas.');
  if (!resumo.total) add('aviso', 'Nenhum PDF foi processado.');

  const agrupar = (chave) => {
    const m = new Map();
    for (const i of itens) {
      const k = chave(i) || '(não identificado)';
      const g = m.get(k) || { nome: k, qtd: 0, enviadas: 0, valorEnviado: 0, problemas: 0 };
      g.qtd++;
      if (i.status === 'enviado') { g.enviadas++; g.valorEnviado += Number.isFinite(i.valor) ? i.valor : 0; }
      else g.problemas++;
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.qtd - a.qtd || a.nome.localeCompare(b.nome, 'pt-BR'));
  };

  return {
    resumo, atencao,
    porTipo: agrupar((i) => i.guiaTipo),
    porEmpresa: agrupar((i) => i.empresa || (i.apelido ? `${i.apelido} (não localizada)` : '')),
    brl,
  };
}

export function formatarDuracao(ms) {
  if (ms == null) return '';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}
