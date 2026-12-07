// Teste ponta a ponta isolado: Chrome real + extensão carregada + site do Contador Online SIMULADO.
// Nenhuma requisição chega ao site real: todo acesso ao domínio é respondido pela página de tests/mock-site.
// A pasta de guias é um diretório privado do navegador (OPFS) preenchido com as guias de teste.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const RAIZ = path.resolve(import.meta.dirname, '..');
const EXT = path.join(RAIZ, 'extensao');
const MOCK = fs.readFileSync(path.join(RAIZ, 'tests/mock-site/obrigacoes.html'), 'utf8');
const FIX = path.join(RAIZ, 'tests/fixtures');
const SAIDA = path.join(RAIZ, 'tests/saida');
fs.mkdirSync(SAIDA, { recursive: true });

const b64 = (f) => fs.readFileSync(path.join(FIX, f)).toString('base64');
const ARQUIVOS = {
  'PGDAS ROMERO.pdf': b64('PGDAS ROMERO.pdf'),
  'INSS ROMERO.pdf': b64('INSS ROMERO.pdf'),
  'FGTS ROMERO.pdf': b64('FGTS ROMERO.pdf'),
  'DAS 126.pdf': b64('PGDAS ROMERO.pdf'),          // CNPJ da guia é de outra empresa -> bloqueia
  'DAS CLIENTEX.pdf': b64('PGDAS ROMERO.pdf'),     // apelido inexistente -> bloqueia
  'DAS DUPLO.pdf': b64('PGDAS ROMERO.pdf'),        // apelido em duas empresas -> bloqueia
  'SEMAPELIDO.pdf': b64('PGDAS ROMERO.pdf'),       // nome fora do padrão -> bloqueia
  'DAS FALHA.pdf': b64('PGDAS ROMERO.pdf'),        // servidor recusa -> erro
  'LEIAME.txt': Buffer.from('não é pdf').toString('base64'), // ignorado
};

const perfil = fs.mkdtempSync(path.join(os.tmpdir(), 'rotinas-co-'));
const ctx = await chromium.launchPersistentContext(perfil, {
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run'],
  viewport: { width: 1280, height: 860 },
});
const erros = [];
try {
  // bloqueia QUALQUER saída para a internet; o domínio do Contador Online recebe a página simulada
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('https://app.contadoronline.contmatic.com.br/')) {
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: MOCK });
    }
    if (url.startsWith('chrome-extension://') || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    return route.abort();
  });

  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;

  const site = await ctx.newPage();
  site.on('pageerror', (e) => erros.push(`site: ${e.message}`));
  await site.goto('https://app.contadoronline.contmatic.com.br/home/obrigacoes/new');

  const painel = await ctx.newPage();
  painel.on('pageerror', (e) => erros.push(`painel: ${e.message}`));
  painel.on('console', (m) => { if (m.type() === 'error') erros.push(`painel console: ${m.text()}`); });
  await painel.setViewportSize({ width: 380, height: 900 });
  // seletor de pasta simulado: devolve um diretório OPFS com as guias de teste
  await painel.addInitScript((arquivos) => {
    window.showDirectoryPicker = async () => {
      const raiz = await navigator.storage.getDirectory();
      const dir = await raiz.getDirectoryHandle('guias', { create: true });
      for (const [nome, conteudo] of Object.entries(arquivos)) {
        const fh = await dir.getFileHandle(nome, { create: true });
        const w = await fh.createWritable();
        const bin = atob(conteudo);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await w.write(bytes);
        await w.close();
      }
      return dir;
    };
  }, ARQUIVOS);
  await painel.goto(`chrome-extension://${extId}/sidepanel.html`);
  await site.bringToFront(); // a aba do site precisa ser a ativa, como no uso real
  await painel.waitForFunction(() => document.getElementById('cfg-departamento').options.length > 1, null, { timeout: 20000 });
  await painel.screenshot({ path: path.join(SAIDA, 'painel-inicial.png'), fullPage: true });

  // ---- configuração
  await painel.click('#btn-pasta');
  await painel.waitForFunction(() => /guias/.test(document.getElementById('pasta-nome').textContent));
  await painel.selectOption('#cfg-departamento', 'G5 / Depto. Fiscal');
  await painel.selectOption('#cfg-tipo', 'Manual');
  await painel.fill('#cfg-descricao', '{arquivo} - {competencia}');
  await painel.locator('#cfg-competencia').pressSequentially('102026');
  assert.equal(await painel.inputValue('#cfg-competencia'), '10/2026', 'máscara da competência');
  // automática fica bloqueada com usuário manual
  await painel.check('input[name=usuarioModo][value=manual]');
  assert.equal(await painel.isDisabled('input[name=aprovacao][value=automatica]'), true, 'automática bloqueada com usuário manual');
  await painel.check('input[name=usuarioModo][value=ultimo]');
  await painel.check('input[name=aprovacao][value=automatica]');

  // ---- conferência
  await painel.click('#btn-analisar');
  await painel.waitForFunction(() => /PDF\(s\)/.test(document.getElementById('analise-resumo').textContent), null, { timeout: 60000 });
  const resumo = await painel.textContent('#analise-resumo');
  console.log('Conferência:', resumo);
  const itens = await painel.$$eval('#lista-arquivos .item', (ls) => ls.map((l) => l.innerText.replace(/\s+/g, ' ')));
  for (const i of itens) console.log('  -', i);
  // regressão: a lista de empresas do site chega depois do formulário; nenhum apelido válido pode sumir
  assert.deepEqual(itens.filter((t) => /não encontrado no Contador Online/.test(t)).map((t) => t.split(' ')[0] + ' ' + t.split(' ')[1]), ['DAS CLIENTEX.pdf']);
  assert.match(resumo, /8 PDF\(s\): 4 pronto\(s\), 0 para revisar, 4 não serão enviados/);
  assert.ok(itens.some((t) => /DAS 126\.pdf.*CNPJ\/CPF da guia \(24\.914\.415\/0001-39\) não é da empresa/.test(t)), 'CNPJ divergente bloqueado');
  assert.ok(itens.some((t) => /DAS CLIENTEX\.pdf.*não encontrado no Contador Online/.test(t)));
  assert.ok(itens.some((t) => /DAS DUPLO\.pdf.*2 empresas/.test(t)));
  assert.ok(itens.some((t) => /SEMAPELIDO\.pdf.*Nome sem apelido/.test(t)));
  assert.ok(itens.some((t) => /Ignorados \(não são PDF\): LEIAME\.txt/.test(t)));
  await painel.screenshot({ path: path.join(SAIDA, 'painel-conferencia.png'), fullPage: true });

  // ---- envio automático (com confirmação)
  const novaAba = ctx.waitForEvent('page', { timeout: 120000 });
  await painel.click('#btn-enviar');
  await painel.waitForSelector('#dlg-confirmar[open]');
  assert.match(await painel.textContent('#dlg-texto'), /4 guia\(s\)/);
  await painel.click('#dlg-ok');
  const relPage = await novaAba;
  await relPage.waitForLoadState();
  await painel.waitForFunction(() => /Concluído|interrompido/.test(document.getElementById('progresso-texto').textContent), null, { timeout: 120000 });
  console.log('Envio:', await painel.textContent('#progresso-texto'));
  for (const i of await painel.$$eval('#lista-arquivos .item', (ls) => ls.map((l) => l.innerText.replace(/\s+/g, ' ')))) console.log('  >', i);

  const envios = await site.evaluate(() => JSON.parse(sessionStorage.getItem('envios') || '[]'));
  console.log('Registros recebidos pelo site simulado:', JSON.stringify(envios, null, 1));
  assert.equal(envios.length, 3, 'três guias da ROMERO enviadas');
  const porArq = Object.fromEntries(envios.map((e) => [e.arquivo, e]));
  const esperado = {
    'PGDAS ROMERO.pdf': ['23/11/2026', '600,95'],
    'INSS ROMERO.pdf': ['19/11/2026', '1.318,20'],
    'FGTS ROMERO.pdf': ['19/11/2026', '736,01'],
  };
  for (const [arq, [venc, valor]] of Object.entries(esperado)) {
    const e = porArq[arq];
    assert.ok(e, `enviado ${arq}`);
    assert.equal(e.vencimento, venc, `vencimento ${arq}`);
    assert.equal(e.valor, valor, `valor ${arq}`);
    assert.equal(e.empresa, 'ROMERO | ROMERO S NASCIMENTO CON CONT LTDA');
    assert.equal(e.departamento, 'G5 / Depto. Fiscal');
    assert.equal(e.usuario, 'USUARIO D', 'último usuário depois da recarga da lista');
    assert.equal(e.tipo, 'Manual');
    assert.equal(e.competencia, '10/2026');
    assert.equal(e.descricao, `${arq.replace('.pdf', '')} - 10/2026`);
    const original = fs.readFileSync(path.join(FIX, arq));
    assert.equal(e.tamanho, original.length, `arquivo íntegro ${arq}`);
    let soma = 0; for (const b of original) soma = (soma + b) % 1000000007;
    assert.equal(e.soma, soma, `conteúdo idêntico ${arq}`);
  }

  // ---- relatório
  await relPage.setViewportSize({ width: 1280, height: 900 });
  await relPage.waitForSelector('#relatorio:not([hidden])');
  const cards = await relPage.$$eval('.cartao-num', (cs) => cs.map((c) => c.innerText.replace(/\s+/g, ' ')));
  console.log('Relatório:', cards.join(' | '));
  assert.equal(await relPage.textContent('#n-enviadas'), '3');
  assert.equal(await relPage.textContent('#n-erros'), '1');
  assert.equal(await relPage.textContent('#n-nao'), '4');
  assert.equal(await relPage.textContent('#v-enviado'), 'R$ 2.655,16');
  const atencao = await relPage.$$eval('#atencao li', (ls) => ls.map((l) => l.textContent));
  for (const a of atencao) console.log('  !', a);
  assert.ok(atencao.some((a) => /erro no envio: DAS FALHA\.pdf/.test(a)));
  assert.ok(atencao.some((a) => /CNPJ\/CPF de outra empresa/.test(a)));
  assert.ok(atencao.some((a) => /já vencida/.test(a)));
  await relPage.screenshot({ path: path.join(SAIDA, 'relatorio-desktop.png'), fullPage: true });
  await relPage.setViewportSize({ width: 390, height: 844 });
  await relPage.screenshot({ path: path.join(SAIDA, 'relatorio-celular.png'), fullPage: true });
  const estouro = await relPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(estouro <= 0, `relatório sem rolagem horizontal no celular (estouro ${estouro}px)`);
  await relPage.selectOption('#f-status', 'enviado');
  assert.equal(await relPage.$$eval('#itens tr', (t) => t.length), 3, 'filtro por situação');

  // CSV
  await relPage.setViewportSize({ width: 1280, height: 900 });
  const dl = relPage.waitForEvent('download');
  await relPage.click('#btn-csv');
  const csv = fs.readFileSync(await (await dl).path(), 'utf8');
  assert.ok(csv.startsWith('﻿Arquivo;Apelido;Empresa'));
  assert.equal(csv.trim().split('\r\n').length, 9, 'cabeçalho + 8 PDFs');
  fs.writeFileSync(path.join(SAIDA, 'relatorio.csv'), csv);

  // ---- segunda rodada: reenvio do mesmo arquivo é barrado no automático
  await painel.bringToFront();
  await site.bringToFront();
  await painel.click('#btn-analisar');
  await painel.waitForFunction(() => /PDF\(s\)/.test(document.getElementById('analise-resumo').textContent), null, { timeout: 60000 });
  const resumo2 = await painel.textContent('#analise-resumo');
  console.log('Reconferência:', resumo2);
  // console.log('historico:', JSON.stringify(await painel.evaluate(async () => (await chrome.storage.local.get('historico')).historico)));
  // console.log('modificados:', JSON.stringify(await painel.evaluate(async () => { const r = await navigator.storage.getDirectory(); const d = await r.getDirectoryHandle('guias'); const o = {}; for await (const e of d.values()) { const f = await e.getFile(); o[e.name] = f.lastModified; } return o; })));
  assert.match(resumo2, /1 pronto\(s\), 3 para revisar/, 'os já enviados viram pendência de duplicidade');

  // ---- modo manual: OK (falha do servidor), OK (envia), Pular, Parar
  await painel.check('input[name=aprovacao][value=manual]');
  await painel.click('#btn-analisar');
  await painel.waitForFunction(() => /PDF\(s\)/.test(document.getElementById('analise-resumo').textContent), null, { timeout: 60000 });
  const relManual = ctx.waitForEvent('page', { timeout: 120000 });
  await painel.click('#btn-enviar');
  const esperarGuia = (n) => painel.waitForFunction((k) => !document.getElementById('aprovacao').hidden
    && document.getElementById('aprovacao-titulo').textContent.startsWith(`Guia ${k} de 4`), n, { timeout: 30000 });
  // a barra de aprovação aparece dentro do site (shadow root fechado, por isso o teste usa os botões do painel)
  await esperarGuia(1);
  const temBarra = await site.evaluate(() => [...document.body.children].some((c) => c.style.position === 'fixed' && c.shadowRoot === null && c.tagName === 'DIV'));
  assert.ok(temBarra, 'barra de aprovação exibida no site');
  await site.screenshot({ path: path.join(SAIDA, 'site-barra-aprovacao.png') });
  await site.bringToFront();
  await site.keyboard.press('Enter');      // DAS FALHA: "OK, enviar" da barra do site (tem o foco) -> servidor recusa
  await esperarGuia(2);
  assert.match(await painel.textContent('#aprovacao-avisos'), /já enviado/);
  await painel.click('#btn-ok');           // FGTS ROMERO -> enviado
  await esperarGuia(3);
  await painel.click('#btn-pular');        // INSS ROMERO -> pulado
  await esperarGuia(4);
  await painel.click('#btn-parar');        // PGDAS ROMERO -> interrompe
  const rel2 = await relManual;
  await painel.waitForFunction(() => /interrompido/i.test(document.getElementById('progresso-texto').textContent), null, { timeout: 30000 });
  console.log('Manual:', await painel.textContent('#progresso-texto'));
  await rel2.waitForSelector('#relatorio:not([hidden])');
  assert.equal(await rel2.textContent('#n-enviadas'), '1');
  assert.equal(await rel2.textContent('#n-puladas'), '2');
  assert.equal(await rel2.textContent('#n-erros'), '1');
  const envios2 = await site.evaluate(() => JSON.parse(sessionStorage.getItem('envios') || '[]'));
  assert.equal(envios2.length, 4, 'só a guia aprovada (e aceita) no modo manual foi enviada');
  assert.equal(envios2[3].arquivo, 'FGTS ROMERO.pdf');
  await painel.screenshot({ path: path.join(SAIDA, 'painel-final.png'), fullPage: true });

  // ---- layout do painel em largura mínima
  await painel.setViewportSize({ width: 300, height: 800 });
  const estouroPainel = await painel.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(estouroPainel <= 0, `painel sem rolagem horizontal em 300px (estouro ${estouroPainel}px)`);

  assert.deepEqual(erros, [], 'sem erros de JavaScript');
  console.log('\nE2E OK');
} finally {
  await ctx.close();
  fs.rmSync(perfil, { recursive: true, force: true });
}
