import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analisarRelatorio, formatarDuracao } from '../extensao/src/relatorio.js';

const base = (extra) => ({
  arquivo: 'X ROMERO.pdf', apelido: 'ROMERO', empresa: 'ROMERO | ROMERO LTDA', guiaTipo: 'DAS – Simples Nacional',
  vencimento: '23/11/2026', valor: 100, status: 'enviado', bloqueios: [], pendencias: [], avisos: [], ...extra,
});

test('resumo, valores e agrupamentos', () => {
  const rel = {
    inicio: '2026-12-07T10:00:00Z', fim: '2026-12-07T10:02:05Z', ignorados: ['a.txt'],
    itens: [
      base({}),
      base({ arquivo: 'Y ROMERO.pdf', valor: 50.5, guiaTipo: 'FGTS Digital (GFD)' }),
      base({ arquivo: 'Z 126.pdf', apelido: '126', empresa: '', status: 'nao_enviado', valor: 30, bloqueios: ['Apelido "126" não encontrado no Contador Online.'] }),
      base({ arquivo: 'W CELIA.pdf', status: 'indefinido', valor: 10 }),
      base({ arquivo: 'V CELIA.pdf', status: 'erro', valor: 1 }),
      base({ arquivo: 'U ROMERO.pdf', status: 'pulado', valor: 2 }),
    ],
  };
  const a = analisarRelatorio(rel, new Date(2026, 11, 7));
  assert.equal(a.resumo.total, 6);
  assert.equal(a.resumo.enviadas, 2);
  assert.equal(a.resumo.erros, 2);
  assert.equal(a.resumo.naoEnviadas, 1);
  assert.equal(a.resumo.puladas, 1);
  assert.equal(a.resumo.ignorados, 1);
  assert.equal(a.resumo.valorEnviado, 150.5);
  assert.equal(a.resumo.valorNaoEnviado, 43);
  assert.equal(formatarDuracao(a.resumo.duracaoMs), '2 min 05 s');
  const textos = a.atencao.map((x) => x.texto).join('\n');
  assert.match(textos, /sem confirmação do site.*W CELIA\.pdf/);
  assert.match(textos, /com erro no envio: V CELIA\.pdf/);
  assert.match(textos, /apelido não encontrado.*Z 126\.pdf/);
  assert.match(textos, /já vencida/); // enviadas com vencimento 23/11 antes de 07/12
  assert.match(textos, /ignorado/);
  assert.equal(a.porTipo.find((g) => g.nome.startsWith('FGTS')).valorEnviado, 50.5);
  assert.ok(a.porEmpresa.some((g) => g.nome === '126 (não localizada)'));
});

test('relatório sem problemas mostra mensagem positiva', () => {
  const a = analisarRelatorio({ itens: [base({ vencimento: '20/12/2026' })] }, new Date(2026, 11, 7));
  assert.deepEqual(a.atencao.map((x) => x.classe), ['ok']);
});

test('interrupção aparece primeiro', () => {
  const a = analisarRelatorio({ interrompido: true, motivoInterrupcao: '3 falhas seguidas', itens: [] });
  assert.equal(a.atencao[0].classe, 'erro');
  assert.match(a.atencao[0].texto, /3 falhas/);
});
