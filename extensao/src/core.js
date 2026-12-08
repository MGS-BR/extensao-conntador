// Funções puras (sem acesso a DOM ou APIs do Chrome).
// Usadas pelo painel lateral e pelos testes automatizados (Node).

export const LIMITE_TAMANHO_BYTES = 10 * 1024 * 1024; // limite do Contador Online

const MESES = {
  janeiro: '01', fevereiro: '02', marco: '03', abril: '04', maio: '05', junho: '06',
  julho: '07', agosto: '08', setembro: '09', outubro: '10', novembro: '11', dezembro: '12',
};

/** Remove acentos, converte para maiúsculas e apara espaços. */
export function normalizar(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function somenteDigitos(texto) {
  return String(texto ?? '').replace(/\D/g, '');
}

/**
 * Lê o apelido do cliente a partir do nome do arquivo.
 * Regra: o apelido é a última palavra do nome (separação por espaço), sem a extensão.
 * Ex.: "PGDAS CELIA.pdf" -> CELIA ; "FGTS 10-2026 126.pdf" -> 126
 */
export function lerNomeArquivo(nomeArquivo) {
  const nome = String(nomeArquivo ?? '');
  const ponto = nome.lastIndexOf('.');
  const extensao = ponto > 0 ? nome.slice(ponto + 1).toLowerCase() : '';
  const base = (ponto > 0 ? nome.slice(0, ponto) : nome).trim();
  const partes = base.split(/\s+/).filter(Boolean);

  if (extensao !== 'pdf') {
    return { ok: false, extensao, erro: 'Não é um arquivo PDF.' };
  }
  if (partes.length < 2) {
    return { ok: false, extensao, erro: 'Nome sem apelido: use "DESCRIÇÃO APELIDO.pdf" (ex.: "PGDAS CELIA.pdf").' };
  }
  const apelido = partes[partes.length - 1];
  if (!/^[\p{L}\p{N}_.\-&]+$/u.test(apelido)) {
    return { ok: false, extensao, erro: `Apelido inválido no nome do arquivo: "${apelido}".` };
  }
  return { ok: true, extensao, apelido: normalizar(apelido), prefixo: partes.slice(0, -1).join(' ') };
}

/** Maior número de usuário aceito no nome do arquivo (nenhuma lista do site chega perto disso). */
export const MAX_NUMERO_USUARIO = 99;

/**
 * Lê o número do usuário no nome do arquivo: a palavra imediatamente antes do apelido.
 * Padrão: "... NUMERO-DO-USUARIO APELIDO.pdf". Ex.: "PGDAS 2 ROMERO.pdf" -> 2º usuário da lista.
 * O número é a posição na lista do Contador Online (1 = primeiro), sem contar "Selecione um usuário".
 */
export function lerNumeroUsuario(nomeArquivo) {
  const nome = lerNomeArquivo(nomeArquivo);
  if (!nome.ok) return { ok: false, erro: nome.erro };
  const partes = nome.prefixo.split(/\s+/).filter(Boolean);
  const palavra = partes[partes.length - 1] || '';
  const exemplo = `use "... NÚMERO ${nome.apelido}.pdf" (ex.: "PGDAS 2 ${nome.apelido}.pdf")`;
  if (!/^\d+$/.test(palavra)) {
    return { ok: false, erro: `Número do usuário ausente no nome do arquivo: ${exemplo}.` };
  }
  const numero = Number(palavra);
  if (numero < 1 || numero > MAX_NUMERO_USUARIO) {
    return { ok: false, erro: `Número do usuário inválido no nome do arquivo: "${palavra}" (use de 1 a ${MAX_NUMERO_USUARIO}).` };
  }
  return { ok: true, numero };
}

/** "1.318,20" -> 1318.2 ; retorna null se inválido. */
export function lerValorBR(texto) {
  const t = String(texto ?? '').trim();
  if (!/^\d{1,3}(\.\d{3})*,\d{2}$|^\d+,\d{2}$/.test(t)) return null;
  const n = Number(t.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export function formatarValorBR(numero) {
  if (numero == null || !Number.isFinite(numero)) return '';
  return numero.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Valor em centavos, só dígitos, para digitação no campo com máscara monetária. Ex.: 1318.2 -> "131820" */
export function valorParaDigitos(numero) {
  return String(Math.round(numero * 100));
}

/** Valida uma data dd/mm/aaaa real (rejeita 31/02 etc.). */
export function dataValida(texto) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(texto ?? ''));
  if (!m) return false;
  const [, d, mo, a] = m.map(Number);
  const dt = new Date(a, mo - 1, d);
  return dt.getFullYear() === a && dt.getMonth() === mo - 1 && dt.getDate() === d && a >= 2000 && a <= 2100;
}

export function competenciaValida(texto) {
  const m = /^(\d{2})\/(\d{4})$/.exec(String(texto ?? '').trim());
  if (!m) return false;
  const mes = Number(m[1]);
  const ano = Number(m[2]);
  return mes >= 1 && mes <= 12 && ano >= 2000 && ano <= 2100;
}

/** dd/mm/aaaa -> Date (meia-noite local) */
export function paraData(texto) {
  if (!dataValida(texto)) return null;
  const [d, m, a] = texto.split('/').map(Number);
  return new Date(a, m - 1, d);
}

/** Diferença em dias entre a data (dd/mm/aaaa) e "hoje". Negativo = vencida. */
export function diasAteVencimento(texto, hoje = new Date()) {
  const dt = paraData(texto);
  if (!dt) return null;
  const base = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
  return Math.round((dt - base) / 86400000);
}

function primeiro(texto, regexes) {
  for (const re of regexes) {
    const m = re.exec(texto);
    if (m) return m[1];
  }
  return null;
}

function todos(texto, re) {
  return [...texto.matchAll(re)].map((m) => m[1]);
}

/**
 * Lê vencimento, valor, CNPJ e período de apuração do texto de uma guia.
 * Tipos reconhecidos: DAS (Simples Nacional), DARF (Receita Federal: INSS/DCTFWeb, IRRF...), FGTS Digital (GFD).
 * Sempre cruza duas fontes do valor quando existem; se divergirem, devolve erro em vez de chutar.
 */
export function lerGuia(textoBruto) {
  const texto = String(textoBruto ?? '').replace(/[ \t ]+/g, ' ');
  const plano = normalizar(texto);
  const r = {
    tipo: 'DESCONHECIDO', tipoDescricao: 'Guia não reconhecida',
    vencimento: null, valor: null, cnpj: null, periodo: null, numeroDocumento: null,
    avisos: [], erros: [],
  };
  const DATA = '(\\d{2}\\/\\d{2}\\/\\d{4})';
  const VALOR = '(\\d{1,3}(?:\\.\\d{3})*,\\d{2})';

  if (plano.includes('DOCUMENTO DE ARRECADACAO DO SIMPLES NACIONAL')) {
    r.tipo = 'DAS'; r.tipoDescricao = 'DAS – Simples Nacional';
  } else if (plano.includes('DOCUMENTO DE ARRECADACAO DE RECEITAS FEDERAIS')) {
    r.tipo = 'DARF'; r.tipoDescricao = 'DARF – Receitas Federais';
    if (/\b(1082|1099|1138|1141|1170|1176|1191|1196|1200|1646)\b/.test(texto)) r.tipoDescricao = 'DARF – INSS/Previdência (DCTFWeb)';
  } else if (plano.includes('GUIA DO FGTS DIGITAL') || plano.includes('GFD -')) {
    r.tipo = 'FGTS'; r.tipoDescricao = 'FGTS Digital (GFD)';
  }

  if (r.tipo === 'DAS' || r.tipo === 'DARF') {
    const vencPix = primeiro(texto, [new RegExp(`Pagar até:\\s*${DATA}`, 'i')]);
    const vencTopo = primeiro(texto, [new RegExp(`Pagar este documento até\\s*${DATA}`, 'i')]);
    r.vencimento = vencPix || vencTopo;
    if (vencPix && vencTopo && vencPix !== vencTopo) {
      r.erros.push(`Datas de pagamento divergentes no PDF (${vencTopo} e ${vencPix}).`);
    }
    const valorPix = primeiro(texto, [new RegExp(`(?:^|\\s)Valor:\\s*${VALOR}`, 'i')]);
    const valorTopo = primeiro(texto, [new RegExp(`Valor Total do Documento\\s*${VALOR}`, 'i')]);
    const valorTotais = primeiro(texto, [new RegExp(`Totais\\s*${VALOR}`, 'i')]);
    const candidatos = [valorPix, valorTopo, valorTotais].filter(Boolean).map(lerValorBR);
    if (candidatos.length) {
      const distintos = [...new Set(candidatos.map((v) => v.toFixed(2)))];
      if (distintos.length > 1) {
        r.erros.push(`Valores divergentes no PDF (${distintos.map((v) => formatarValorBR(Number(v))).join(' / ')}).`);
      } else {
        r.valor = candidatos[0];
      }
    }
    r.cnpj = primeiro(texto, [/(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})/]);
    const mesAno = primeiro(plano, [/\b((?:JANEIRO|FEVEREIRO|MARCO|ABRIL|MAIO|JUNHO|JULHO|AGOSTO|SETEMBRO|OUTUBRO|NOVEMBRO|DEZEMBRO)\/\d{4})\b/]);
    if (mesAno) {
      const [mes, ano] = mesAno.toLowerCase().split('/');
      r.periodo = `${MESES[mes]}/${ano}`;
    } else {
      r.periodo = primeiro(texto, [/PA:\s*(\d{2}\/\d{4})/]);
    }
    r.numeroDocumento = primeiro(texto, [/(\d{2}\.\d{2}\.\d{5}\.\d{7}-\d)/]);
  } else if (r.tipo === 'FGTS') {
    r.vencimento = primeiro(texto, [new RegExp(`Pagar este documento até\\s*${DATA}`, 'i')]);
    const valorRecolher = primeiro(texto, [new RegExp(`Valor a recolher\\s*${VALOR}`, 'i')]);
    const totalGuia = primeiro(texto, [new RegExp(`Total da Guia:\\s*${VALOR}`, 'i')]);
    const candidatos = [valorRecolher, totalGuia].filter(Boolean).map(lerValorBR);
    if (candidatos.length) {
      const distintos = [...new Set(candidatos.map((v) => v.toFixed(2)))];
      if (distintos.length > 1) r.erros.push(`Valores divergentes no PDF (${distintos.map((v) => formatarValorBR(Number(v))).join(' / ')}).`);
      else r.valor = candidatos[0];
    }
    // GFD mostra a raiz do CNPJ (8 dígitos) ou CPF completo.
    r.cnpj = primeiro(texto, [
      /CPF\/CNPJ do Empregador\s*(\d{2}\.\d{3}\.\d{3}(?:\/\d{4}-\d{2})?|\d{3}\.\d{3}\.\d{3}-\d{2})/i,
      /(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})/,
    ]);
    r.periodo = primeiro(texto, [/\b\d{8,14}\s+(\d{2}\/\d{4})\s+(?:MENSAL|RESCIS|ANUAL)/i, /Compet[êe]ncia[\s\S]{0,200}?\b(\d{2}\/\d{4})\b/i]);
    r.numeroDocumento = primeiro(texto, [/Identificador\s*(\d{10,20}-\d)/i]);
  }

  if (r.tipo === 'DESCONHECIDO') {
    // Último recurso: guias de outros modelos. Só aceita se houver exatamente um candidato.
    const datas = [...new Set(todos(texto, new RegExp(`(?:vencimento|pagar(?: este documento)? até)[:\\s]*${DATA}`, 'gi')))];
    const valores = [...new Set(todos(texto, new RegExp(`(?:valor total|total a pagar|valor a recolher|valor do documento)[:\\s]*(?:R\\$\\s*)?${VALOR}`, 'gi')))];
    if (datas.length === 1) r.vencimento = datas[0];
    else if (datas.length > 1) r.erros.push('Mais de uma data de vencimento possível no PDF.');
    if (valores.length === 1) r.valor = lerValorBR(valores[0]);
    else if (valores.length > 1) r.erros.push('Mais de um valor possível no PDF.');
    r.avisos.push('Modelo de guia não reconhecido: confira vencimento e valor.');
  }

  if (r.vencimento && !dataValida(r.vencimento)) {
    r.erros.push(`Vencimento inválido no PDF (${r.vencimento}).`);
    r.vencimento = null;
  }
  if (!r.vencimento && !r.erros.some((e) => /venc|pagamento/i.test(e))) r.erros.push('Vencimento não encontrado no PDF.');
  if (r.valor == null && !r.erros.some((e) => /valor/i.test(e))) r.erros.push('Valor não encontrado no PDF.');
  if (r.valor != null && r.valor <= 0) { r.erros.push('Valor zerado no PDF.'); r.valor = null; }
  return r;
}

/** Tipos de obrigação do Contador Online que exigem um modelo de guia específico. */
const TIPOS_POR_GUIA = {
  DAS: ['DAS'],
  FGTS: ['FGTS MANUAL', 'FGTS GRRF'],
};

/** Retorna um aviso quando o tipo escolhido não combina com a guia lida. */
export function conferirTipo(tipoGuia, tipoEscolhido) {
  const escolhido = normalizar(tipoEscolhido);
  for (const [guia, tipos] of Object.entries(TIPOS_POR_GUIA)) {
    if (tipos.includes(escolhido) && tipoGuia !== guia) {
      return `Tipo escolhido "${tipoEscolhido}", mas o PDF é ${tipoGuia === 'DESCONHECIDO' ? 'de modelo não reconhecido' : tipoGuia}.`;
    }
    if (tipoGuia === guia && !tipos.includes(escolhido) && Object.values(TIPOS_POR_GUIA).flat().includes(escolhido)) {
      return `O PDF é ${guia}, mas o tipo escolhido é "${tipoEscolhido}".`;
    }
  }
  return null;
}

/**
 * Lê uma sugestão do campo Empresa do Contador Online.
 * Formato observado: "APELIDO | NOME" ou "CÓDIGO | 41.043.505 NOME".
 */
export function lerSugestaoEmpresa(texto) {
  const t = String(texto ?? '').replace(/\s+/g, ' ').trim();
  const i = t.indexOf('|');
  if (i < 0) return null;
  const apelido = normalizar(t.slice(0, i));
  const resto = t.slice(i + 1).trim();
  const doc = /^(\d[\d./-]{6,})\s/.exec(resto);
  return { apelido, documento: doc ? somenteDigitos(doc[1]) : '', nome: doc ? resto.slice(doc[0].length).trim() : resto, texto: t };
}

/** Escolhe a sugestão cujo apelido é exatamente igual. Nunca escolhe por aproximação. */
export function escolherEmpresa(apelido, textosSugestoes) {
  const alvo = normalizar(apelido);
  const lidas = textosSugestoes.map(lerSugestaoEmpresa).filter(Boolean);
  const iguais = lidas.map((s, indice) => ({ ...s, indice })).filter((s) => s.apelido === alvo);
  if (iguais.length === 1) return { ok: true, empresa: iguais[0] };
  if (iguais.length > 1) return { ok: false, erro: `Apelido "${apelido}" corresponde a ${iguais.length} empresas no Contador Online.` };
  return { ok: false, erro: `Apelido "${apelido}" não encontrado no Contador Online.` };
}

/** Confere o CNPJ/CPF da guia com o documento exibido na empresa (que pode ser só a raiz). */
export function conferirDocumento(docGuia, docEmpresa) {
  const g = somenteDigitos(docGuia);
  const e = somenteDigitos(docEmpresa);
  if (!g || !e) return { status: 'nao_verificado' };
  const n = Math.min(g.length, e.length, 8);
  if (n < 8) return { status: 'nao_verificado' };
  return g.slice(0, n) === e.slice(0, n) ? { status: 'ok' } : { status: 'divergente' };
}

/** Monta a descrição substituindo as variáveis permitidas. */
export function montarDescricao(modelo, dados) {
  const mapa = {
    arquivo: dados.arquivo ?? '', apelido: dados.apelido ?? '', competencia: dados.competencia ?? '',
    tipo: dados.tipo ?? '', vencimento: dados.vencimento ?? '',
  };
  return String(modelo ?? '')
    .replace(/\{(arquivo|apelido|competencia|tipo|vencimento)\}/gi, (_, k) => mapa[k.toLowerCase()])
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150); // limite do campo no site
}

export const MODOS_USUARIO = ['manual', 'primeiro', 'ultimo', 'arquivo'];

/** Valida as configurações escolhidas no painel. Retorna lista de erros. */
export function validarConfig(cfg) {
  const erros = [];
  if (!cfg.departamento) erros.push('Escolha o departamento.');
  if (!cfg.tipo) erros.push('Escolha o tipo de obrigação.');
  if (!String(cfg.descricao ?? '').trim()) erros.push('Informe a descrição.');
  if (!competenciaValida(cfg.competencia)) erros.push('Competência inválida: use MM/AAAA.');
  if (!MODOS_USUARIO.includes(cfg.usuarioModo)) erros.push('Escolha como o usuário será selecionado.');
  if (!['manual', 'automatica'].includes(cfg.aprovacao)) erros.push('Escolha o modo de aprovação.');
  if (cfg.aprovacao === 'automatica' && cfg.usuarioModo === 'manual') {
    erros.push('Aprovação automática exige que o usuário seja preenchido pela extensão (primeiro, último ou pelo número no nome do arquivo).');
  }
  return erros;
}

/**
 * Decide se um item pode seguir e com quais pendências/avisos.
 * bloqueios: impedem o envio em qualquer modo.
 * pendencias: impedem só a aprovação automática (o usuário pode resolver na aprovação manual).
 */
export function avaliarItem(item, cfg, hoje = new Date()) {
  const bloqueios = [];
  const pendencias = [];
  const avisos = [];

  if (!item.nome?.ok) bloqueios.push(item.nome?.erro || 'Nome de arquivo inválido.');
  if (item.tamanho > LIMITE_TAMANHO_BYTES) bloqueios.push('Arquivo maior que 10 MB (limite do Contador Online).');
  if (item.tamanho === 0) bloqueios.push('Arquivo vazio.');
  if (item.erroLeitura) bloqueios.push(item.erroLeitura);

  const g = item.guia;
  if (g) {
    for (const e of g.erros) pendencias.push(e);
    for (const a of g.avisos) avisos.push(a);
    if (g.vencimento) {
      const dias = diasAteVencimento(g.vencimento, hoje);
      if (dias < 0) avisos.push(`Guia vencida há ${-dias} dia(s).`);
      else if (dias <= 3) avisos.push(dias === 0 ? 'Vence hoje.' : `Vence em ${dias} dia(s).`);
    }
    if (g.periodo && cfg.competencia && g.periodo !== cfg.competencia) {
      pendencias.push(`Competência da guia (${g.periodo}) diferente da informada (${cfg.competencia}).`);
    }
    const t = conferirTipo(g.tipo, cfg.tipo);
    if (t) pendencias.push(t);
  }
  if (item.duplicado) pendencias.push(`Arquivo já enviado em ${item.duplicado}.`);
  // Sem número válido a extensão não sabe o usuário: no modo manual a pessoa escolhe na revisão,
  // no automático a guia não é enviada.
  if (cfg.usuarioModo === 'arquivo' && item.nome?.ok) {
    const u = lerNumeroUsuario(item.arquivo);
    if (!u.ok) pendencias.push(`${u.erro} Escolha o usuário na revisão ou corrija o nome.`);
  }
  return { bloqueios, pendencias, avisos };
}

/** Gera CSV (separador ";", compatível com Excel pt-BR) protegido contra injeção de fórmulas. */
export function gerarCSV(linhas, colunas) {
  const celula = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const cab = colunas.map((c) => celula(c.titulo)).join(';');
  const corpo = linhas.map((l) => colunas.map((c) => celula(c.valor(l))).join(';'));
  return '﻿' + [cab, ...corpo].join('\r\n');
}

/** Chave usada para detectar reenvio do mesmo arquivo. */
export function chaveArquivo(nome, tamanho, modificado) {
  return `${normalizar(nome)}|${tamanho}|${modificado}`;
}
