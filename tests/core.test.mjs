import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extrairTexto } from '../extensao/src/pdf-texto.js';
import {
  lerNomeArquivo, lerValorBR, formatarValorBR, valorParaDigitos, dataValida, competenciaValida, diasAteVencimento,
  lerGuia, conferirTipo, lerSugestaoEmpresa, escolherEmpresa, conferirDocumento, montarDescricao, validarConfig,
  avaliarItem, gerarCSV, chaveArquivo, LIMITE_TAMANHO_BYTES, lerNumeroUsuario, MAX_NUMERO_USUARIO,
} from '../extensao/src/core.js';

const FIX = path.join(import.meta.dirname, 'fixtures');
const textoDe = async (nome) => extrairTexto(pdfjs, new Uint8Array(fs.readFileSync(path.join(FIX, nome))));

test('nome do arquivo: apelido é a última palavra', () => {
  assert.deepEqual(lerNomeArquivo('PGDAS CELIA.pdf'), { ok: true, extensao: 'pdf', apelido: 'CELIA', prefixo: 'PGDAS' });
  assert.equal(lerNomeArquivo('PGDAS 126.pdf').apelido, '126');
  assert.equal(lerNomeArquivo('FGTS  10-2026   Célia.PDF').apelido, 'CELIA');
  assert.equal(lerNomeArquivo('DAS MENSAL ROMERO.pdf').prefixo, 'DAS MENSAL');
});

test('nome do arquivo: casos inválidos', () => {
  assert.equal(lerNomeArquivo('ROMERO.pdf').ok, false);
  assert.equal(lerNomeArquivo('PGDAS CELIA.txt').ok, false);
  assert.equal(lerNomeArquivo('PGDAS CELIA (1).pdf').ok, false);
  assert.equal(lerNomeArquivo('').ok, false);
  assert.equal(lerNomeArquivo('.pdf').ok, false);
});

test('valores e datas', () => {
  assert.equal(lerValorBR('1.318,20'), 1318.2);
  assert.equal(lerValorBR('600,95'), 600.95);
  assert.equal(lerValorBR('1318,20'), 1318.2);
  assert.equal(lerValorBR('1.31,20'), null);
  assert.equal(lerValorBR('abc'), null);
  assert.equal(formatarValorBR(1318.2), '1.318,20');
  assert.equal(valorParaDigitos(1318.2), '131820');
  assert.equal(valorParaDigitos(0.1 + 0.2), '30'); // sem erro de ponto flutuante
  assert.equal(valorParaDigitos(736.01), '73601');
  assert.ok(dataValida('23/11/2026'));
  assert.ok(!dataValida('31/02/2026'));
  assert.ok(!dataValida('2026-11-23'));
  assert.ok(competenciaValida('10/2026'));
  assert.ok(!competenciaValida('13/2026'));
  assert.ok(!competenciaValida('1/2026'));
  assert.equal(diasAteVencimento('23/11/2026', new Date(2026, 10, 20)), 3);
  assert.equal(diasAteVencimento('19/11/2026', new Date(2026, 11, 7)), -18);
});

test('guia real: DAS', async () => {
  const g = lerGuia(await textoDe('PGDAS ROMERO.pdf'));
  assert.equal(g.tipo, 'DAS');
  assert.equal(g.vencimento, '23/11/2026');
  assert.equal(g.valor, 600.95);
  assert.equal(g.cnpj, '24.914.415/0001-39');
  assert.equal(g.periodo, '10/2026');
  assert.deepEqual(g.erros, []);
});

test('guia real: DARF de INSS (DCTFWeb)', async () => {
  const g = lerGuia(await textoDe('INSS ROMERO.pdf'));
  assert.equal(g.tipo, 'DARF');
  assert.match(g.tipoDescricao, /INSS/);
  assert.equal(g.vencimento, '19/11/2026');
  assert.equal(g.valor, 1318.2);
  assert.equal(g.periodo, '10/2026');
  assert.deepEqual(g.erros, []);
});

test('guia real: FGTS Digital', async () => {
  const g = lerGuia(await textoDe('FGTS ROMERO.pdf'));
  assert.equal(g.tipo, 'FGTS');
  assert.equal(g.vencimento, '19/11/2026');
  assert.equal(g.valor, 736.01);
  assert.equal(g.cnpj, '24.914.415');
  assert.equal(g.periodo, '10/2026');
  assert.deepEqual(g.erros, []);
});

test('guia: valores divergentes não são chutados', () => {
  const t = 'Documento de Arrecadação do Simples Nacional Valor Total do Documento 600,95 Totais 600,95 600,95 Pagar até: 23/11/2026 Valor: 700,00';
  const g = lerGuia(t);
  assert.equal(g.valor, null);
  assert.ok(g.erros.some((e) => /divergentes/.test(e)));
});

test('guia: modelo desconhecido e dados ausentes', () => {
  const g = lerGuia('Boleto qualquer sem dados');
  assert.equal(g.tipo, 'DESCONHECIDO');
  assert.ok(g.erros.includes('Vencimento não encontrado no PDF.'));
  assert.ok(g.erros.includes('Valor não encontrado no PDF.'));
  const g2 = lerGuia('Guia municipal ISS Vencimento: 10/12/2026 Valor total: R$ 1.234,56');
  assert.equal(g2.vencimento, '10/12/2026');
  assert.equal(g2.valor, 1234.56);
  assert.ok(g2.avisos.length);
});

test('guia: data impossível é rejeitada', () => {
  const g = lerGuia('Documento de Arrecadação do Simples Nacional Pagar até: 31/02/2026 Valor: 10,00');
  assert.equal(g.vencimento, null);
  assert.ok(g.erros.some((e) => /inválido/.test(e)));
});

test('tipo escolhido x modelo da guia', () => {
  assert.equal(conferirTipo('DAS', 'DAS'), null);
  assert.equal(conferirTipo('FGTS', 'FGTS Manual'), null);
  assert.match(conferirTipo('FGTS', 'DAS'), /PDF é FGTS/);
  assert.match(conferirTipo('DAS', 'FGTS Manual'), /PDF é DAS/);
  assert.equal(conferirTipo('DARF', 'Manual'), null);
  assert.match(conferirTipo('DARF', 'DAS'), /PDF é DARF/);
});

test('empresa: só aceita apelido idêntico', () => {
  const s = [
    '126 | 41.043.505 VAGNER REGINALDO DOS SANTOS',
    '1260 | 45.039.961 SILVIO',
    'X126 | OUTRA',
    'ROMERO | ROMERO S NASCIMENTO CON CONT LTDA',
  ];
  const r = escolherEmpresa('126', s);
  assert.ok(r.ok);
  assert.equal(r.empresa.documento, '41043505');
  assert.equal(r.empresa.nome, 'VAGNER REGINALDO DOS SANTOS');
  assert.equal(escolherEmpresa('romero', s).empresa.documento, '');
  assert.equal(escolherEmpresa('12', s).ok, false);
  const amb = escolherEmpresa('DUPLO', ['DUPLO | A', 'DUPLO | B']);
  assert.equal(amb.ok, false);
  assert.match(amb.erro, /2 empresas/);
  assert.equal(lerSugestaoEmpresa('sem barra'), null);
});

test('documento da guia x empresa', () => {
  assert.equal(conferirDocumento('24.914.415/0001-39', '24914415').status, 'ok');
  assert.equal(conferirDocumento('24.914.415', '24.914.415/0001-39').status, 'ok');
  assert.equal(conferirDocumento('24.914.415/0001-39', '41043505').status, 'divergente');
  assert.equal(conferirDocumento('24.914.415/0001-39', '').status, 'nao_verificado');
  assert.equal(conferirDocumento(null, '41043505').status, 'nao_verificado');
});

test('descrição com variáveis e limite de 150', () => {
  assert.equal(montarDescricao('{tipo} {competencia} - {apelido}', { tipo: 'DAS', competencia: '10/2026', apelido: 'CELIA' }), 'DAS 10/2026 - CELIA');
  assert.equal(montarDescricao('Guia {desconhecida}', {}), 'Guia {desconhecida}');
  assert.equal(montarDescricao('x'.repeat(200), {}).length, 150);
});

test('validação das configurações', () => {
  const base = { departamento: 'G5', tipo: 'DAS', descricao: 'DAS', competencia: '10/2026', usuarioModo: 'ultimo', aprovacao: 'automatica' };
  assert.deepEqual(validarConfig(base), []);
  assert.ok(validarConfig({ ...base, usuarioModo: 'manual' }).some((e) => /automática exige/.test(e)));
  assert.equal(validarConfig({ ...base, usuarioModo: 'manual', aprovacao: 'manual' }).length, 0);
  assert.equal(validarConfig({}).length, 6);
  assert.ok(validarConfig({ ...base, competencia: '2026/10' }).some((e) => /Competência/.test(e)));
});

test('avaliação do item: bloqueios, pendências e avisos', () => {
  const cfg = { tipo: 'DAS', competencia: '10/2026' };
  const hoje = new Date(2026, 10, 21);
  const ok = avaliarItem({ nome: { ok: true }, tamanho: 1000, guia: lerGuia('Documento de Arrecadação do Simples Nacional outubro/2026 Pagar até: 23/11/2026 Valor: 600,95') }, cfg, hoje);
  assert.deepEqual(ok.bloqueios, []);
  assert.deepEqual(ok.pendencias, []);
  assert.deepEqual(ok.avisos, ['Vence em 2 dia(s).']);

  const grande = avaliarItem({ nome: { ok: true }, tamanho: LIMITE_TAMANHO_BYTES + 1 }, cfg, hoje);
  assert.ok(grande.bloqueios.some((b) => /10 MB/.test(b)));

  const comp = avaliarItem({ nome: { ok: true }, tamanho: 10, duplicado: '01/12/2026', guia: lerGuia('GFD - Guia do FGTS Digital Pagar este documento até 19/11/2026 Valor a recolher 736,01 24914415 09/2026 MENSAL') }, cfg, hoje);
  assert.ok(comp.pendencias.some((p) => /Competência da guia \(09\/2026\)/.test(p)));
  assert.ok(comp.pendencias.some((p) => /PDF é FGTS/.test(p)));
  assert.ok(comp.pendencias.some((p) => /já enviado/.test(p)));
  assert.ok(comp.avisos.some((a) => /vencida/.test(a)));
});

test('CSV: separador ; e proteção contra fórmulas', () => {
  const csv = gerarCSV([{ a: '=HYPERLINK("x")', b: 'texto; com "aspas"' }], [
    { titulo: 'A', valor: (l) => l.a }, { titulo: 'B', valor: (l) => l.b },
  ]);
  assert.ok(csv.startsWith('﻿A;B\r\n'));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(csv.includes('"texto; com ""aspas"""'));
});

test('chave de arquivo para detectar reenvio', () => {
  assert.equal(chaveArquivo('das celia.pdf', 10, 5), chaveArquivo('DAS CELIA.pdf', 10, 5));
  assert.notEqual(chaveArquivo('DAS CELIA.pdf', 10, 5), chaveArquivo('DAS CELIA.pdf', 11, 5));
});

test('número do usuário no nome do arquivo', () => {
  const casos = {
    'PGDAS 2 ROMERO.pdf': 2,
    'PGDAS 1 CELIA.pdf': 1,
    'DAS 10-2026 3 126.pdf': 3,      // apelido numérico: número é a palavra antes dele
    '2 ROMERO.pdf': 2,               // só número e apelido
    'FGTS  12   ROMERO.PDF': 12,     // espaços repetidos e extensão maiúscula
    'INSS 02 ROMERO.pdf': 2,         // zero à esquerda
    [`DAS ${MAX_NUMERO_USUARIO} ROMERO.pdf`]: MAX_NUMERO_USUARIO,
  };
  for (const [nome, n] of Object.entries(casos)) assert.deepEqual(lerNumeroUsuario(nome), { ok: true, numero: n }, nome);

  const invalidos = {
    'PGDAS ROMERO.pdf': /ausente/,           // sem número
    'PGDAS 126.pdf': /ausente/,              // o 126 é o apelido, não o número
    'DAS 2A ROMERO.pdf': /ausente/,          // não é só dígito
    'DAS -1 ROMERO.pdf': /ausente/,
    'DAS 1,5 ROMERO.pdf': /ausente/,
    'DAS 0 ROMERO.pdf': /inválido.*"0"/,
    'DAS 00 ROMERO.pdf': /inválido/,
    [`DAS ${MAX_NUMERO_USUARIO + 1} ROMERO.pdf`]: /inválido/,
    'DAS 2026 ROMERO.pdf': /inválido/,       // ano no lugar do número
    'DAS 2 ROMERO.txt': /Não é um arquivo PDF/,
    'ROMERO.pdf': /Nome sem apelido/,
  };
  for (const [nome, re] of Object.entries(invalidos)) {
    const r = lerNumeroUsuario(nome);
    assert.equal(r.ok, false, nome);
    assert.match(r.erro, re, nome);
  }
  // o apelido continua sendo a última palavra
  assert.equal(lerNomeArquivo('PGDAS 2 ROMERO.pdf').apelido, 'ROMERO');
  // a mensagem ensina o padrão com o próprio apelido
  assert.match(lerNumeroUsuario('PGDAS CELIA.pdf').erro, /"PGDAS 2 CELIA\.pdf"/);
});

test('modo de usuário pelo nome do arquivo: configuração e avaliação', () => {
  const base = { departamento: 'G5', tipo: 'DAS', descricao: 'x', competencia: '10/2026', usuarioModo: 'arquivo', aprovacao: 'automatica' };
  assert.deepEqual(validarConfig(base), [], 'automática permitida: a extensão preenche o usuário');
  assert.ok(validarConfig({ ...base, usuarioModo: 'outro' }).some((e) => /usuário será selecionado/.test(e)));

  const hoje = new Date(2026, 10, 1);
  const item = (arquivo) => ({ arquivo, nome: lerNomeArquivo(arquivo), tamanho: 10 });
  assert.deepEqual(avaliarItem(item('DAS 2 ROMERO.pdf'), base, hoje).pendencias, []);
  const sem = avaliarItem(item('DAS ROMERO.pdf'), base, hoje);
  assert.equal(sem.bloqueios.length, 0, 'sem número não bloqueia: no manual a pessoa escolhe na revisão');
  assert.ok(sem.pendencias.some((p) => /Número do usuário ausente.*Escolha o usuário na revisão/.test(p)));
  // nos outros modos o número no nome é ignorado
  for (const modo of ['manual', 'primeiro', 'ultimo']) {
    assert.deepEqual(avaliarItem(item('DAS ROMERO.pdf'), { ...base, usuarioModo: modo }, hoje).pendencias, [], modo);
  }
  // nome inválido: só o bloqueio do nome, sem pendência duplicada
  const ruim = avaliarItem(item('SEMAPELIDO.pdf'), base, hoje);
  assert.equal(ruim.bloqueios.length, 1);
  assert.equal(ruim.pendencias.length, 0);
});
