// Teste ponta a ponta isolado: Chrome real + extensão carregada + site do Contador Online SIMULADO.
// Nenhuma requisição chega ao site real: todo acesso ao domínio é respondido pela página de tests/mock-site.
// A pasta de guias é um diretório privado do navegador (OPFS) preenchido com as guias de teste.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  'DAS PERDE.pdf': b64('PGDAS ROMERO.pdf'),        // site perde as datas 1x -> extensão reconfirma e envia
  'DAS 12.pdf': b64('PGDAS ROMERO.pdf'),           // "12 " lista 112 e 212: nenhuma é a 12 -> bloqueia
  'DAS 2.pdf': b64('PGDAS ROMERO.pdf'),            // buscado logo após "126 ", cuja lista antiga também contém "2":
                                                   // precisa achar a empresa 2 (bloqueia só pelo CNPJ diferente)
  'LEIAME.txt': Buffer.from('não é pdf').toString('base64'), // ignorado
};

const perfil = fs.mkdtempSync(path.join(os.tmpdir(), 'rotinas-co-'));
// Chrome com janela (headless trata toda página como focada e esconde problemas de foco).
// Linux sem tela: rode com "xvfb-run -a npm run test:e2e". Outro Chrome: defina CHROME_PATH
// (o Chrome comum não carrega extensão por linha de comando; use Chrome for Testing ou Chromium).
const executavel = process.env.CHROME_PATH || (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
const ctx = await chromium.launchPersistentContext(perfil, {
  executablePath: executavel,
  headless: false,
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

  const painel = ctx.pages()[0] || await ctx.newPage();
  painel.on('pageerror', (e) => erros.push(`painel: ${e.message}`));
  painel.on('console', (m) => { if (m.type() === 'error') erros.push(`painel console: ${m.text()}`); });
  await painel.setViewportSize({ width: 380, height: 900 });
  // seletor de pasta simulado: devolve um diretório OPFS com as guias de teste
  await painel.addInitScript((arquivos) => {
    window.showDirectoryPicker = async () => {
      const raiz = await navigator.storage.getDirectory();
      // a fase do usuário pelo nome do arquivo troca de pasta (window.__proximaPasta)
      if (window.__proximaPasta) return raiz.getDirectoryHandle(window.__proximaPasta);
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
  // Como no uso real, o FOCO fica no painel da extensão e não na página do site. Aqui o site fica
  // numa aba atrás do painel (sem foco), com a emulação de foco do Playwright desligada.
  const site = await ctx.newPage();
  site.on('pageerror', (e) => erros.push(`site: ${e.message}`));
  await site.goto('https://app.contadoronline.contmatic.com.br/home/obrigacoes/new');
  const cdpSite = await ctx.newCDPSession(site);
  const semFocoFalso = () => cdpSite.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
  await semFocoFalso();
  site.on('domcontentloaded', semFocoFalso); // o Playwright religa a emulação a cada navegação
  await painel.bringToFront();
  console.log('Foco no site com o painel na frente:', await site.evaluate(() => [document.hasFocus(), document.visibilityState].join('/')));
  await painel.reload();
  if (process.env.DEBUG_E2E) { await sleep(3000); console.log('DEBUG site:', site.url(), await site.title(), '| painel:', await painel.textContent('#site-status'));
    console.log('DEBUG ping:', await painel.evaluate(async () => { const abas = await chrome.tabs.query({}); const out = []; for (const a of abas) { let r; try { r = JSON.stringify(await chrome.tabs.sendMessage(a.id, { tipo: 'co:ping' })); } catch (e) { r = 'ERRO ' + e.message; } out.push(`${a.id} ${a.url} ${a.status} -> ${r}`); } return out.join(' || '); })); }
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
  assert.deepEqual(itens.filter((t) => /não encontrado no Contador Online/.test(t)).map((t) => t.split(' ')[0] + ' ' + t.split(' ')[1]), ['DAS 12.pdf', 'DAS CLIENTEX.pdf']);
  assert.match(resumo, /11 PDF\(s\): 5 pronto\(s\), 0 para revisar, 6 não serão enviados/);
  assert.ok(itens.some((t) => /DAS 2\.pdf.*não é da empresa 2 \| 99\.888\.777 EMPRESA DOIS LTDA/.test(t)), 'empresa 2 encontrada mesmo com a lista antiga de 126 na tela');
  assert.ok(itens.some((t) => /DAS 12\.pdf.*Apelido "12" não encontrado/.test(t)), 'apelido 12 não escolhe 112 nem 212');
  const buscas = await site.evaluate(() => JSON.parse(sessionStorage.getItem('buscas') || '[]'));
  const buscasApelido = buscas.filter((b) => !['a', '1'].includes(b));
  assert.ok(buscasApelido.length > 0 && buscasApelido.every((b) => b.endsWith(' ')), `apelidos digitados com espaço no fim: ${JSON.stringify(buscasApelido)}`);
  assert.ok(buscasApelido.includes('ROMERO ') && buscasApelido.includes('12 ') && buscasApelido.includes('2 '));
  assert.ok(itens.some((t) => /DAS 126\.pdf.*CNPJ\/CPF da guia \(24\.914\.415\/0001-39\) não é da empresa/.test(t)), 'CNPJ divergente bloqueado');
  assert.ok(itens.some((t) => /DAS CLIENTEX\.pdf.*não encontrado no Contador Online/.test(t)));
  assert.ok(itens.some((t) => /DAS DUPLO\.pdf.*2 empresas/.test(t)));
  assert.ok(itens.some((t) => /SEMAPELIDO\.pdf.*Nome sem apelido/.test(t)));
  assert.ok(itens.some((t) => /Ignorados \(não são PDF\): LEIAME\.txt/.test(t)));
  await painel.screenshot({ path: path.join(SAIDA, 'painel-conferencia.png'), fullPage: true });

  // ---- envio automático (com confirmação)
  const novaAba = ctx.waitForEvent('page', { timeout: 120000 });
  await painel.click('#btn-enviar');
  const focoSite = await site.evaluate(() => document.hasFocus());
  console.log('Foco na página do site durante o envio:', focoSite);
  assert.equal(focoSite, false, 'o teste precisa rodar com a página do site sem foco');
  await painel.waitForSelector('#dlg-confirmar[open]');
  assert.match(await painel.textContent('#dlg-texto'), /5 guia\(s\)/);
  await painel.click('#dlg-ok');
  const relPage = await novaAba;
  await relPage.waitForLoadState();
  await painel.waitForFunction(() => /Concluído|interrompido/.test(document.getElementById('progresso-texto').textContent), null, { timeout: 120000 });
  console.log('Envio:', await painel.textContent('#progresso-texto'));
  for (const i of await painel.$$eval('#lista-arquivos .item', (ls) => ls.map((l) => l.innerText.replace(/\s+/g, ' ')))) console.log('  >', i);

  const envios = await site.evaluate(() => JSON.parse(sessionStorage.getItem('envios') || '[]'));
  console.log('Registros recebidos pelo site simulado:', JSON.stringify(envios, null, 1));
  assert.equal(envios.length, 4, 'três guias da ROMERO + a PERDE (recuperada) enviadas');
  assert.equal(await site.evaluate(() => sessionStorage.getItem('perdeu')), '1', 'o site simulado perdeu as datas uma vez');
  const perde = envios.find((e) => e.arquivo === 'DAS PERDE.pdf');
  assert.ok(perde && perde.vencimento === '23/11/2026' && perde.competencia === '10/2026', 'recuperação reenviou com as datas');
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
  assert.equal(await relPage.textContent('#n-enviadas'), '4');
  assert.equal(await relPage.textContent('#n-erros'), '1');
  assert.equal(await relPage.textContent('#n-nao'), '6');
  assert.equal(await relPage.textContent('#v-enviado'), 'R$ 3.256,11');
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
  assert.equal(await relPage.$$eval('#itens tr', (t) => t.length), 4, 'filtro por situação');

  // CSV
  await relPage.setViewportSize({ width: 1280, height: 900 });
  const dl = relPage.waitForEvent('download');
  await relPage.click('#btn-csv');
  const csv = fs.readFileSync(await (await dl).path(), 'utf8');
  assert.ok(csv.startsWith('﻿Arquivo;Apelido;Empresa'));
  assert.equal(csv.trim().split('\r\n').length, 12, 'cabeçalho + 11 PDFs');
  fs.writeFileSync(path.join(SAIDA, 'relatorio.csv'), csv);

  // ---- segunda rodada: reenvio do mesmo arquivo é barrado no automático
  await painel.bringToFront(); // o relatório abriu numa aba nova
  await painel.click('#btn-analisar');
  await painel.waitForFunction(() => /PDF\(s\)/.test(document.getElementById('analise-resumo').textContent), null, { timeout: 60000 });
  const resumo2 = await painel.textContent('#analise-resumo');
  console.log('Reconferência:', resumo2);
  // console.log('historico:', JSON.stringify(await painel.evaluate(async () => (await chrome.storage.local.get('historico')).historico)));
  // console.log('modificados:', JSON.stringify(await painel.evaluate(async () => { const r = await navigator.storage.getDirectory(); const d = await r.getDirectoryHandle('guias'); const o = {}; for await (const e of d.values()) { const f = await e.getFile(); o[e.name] = f.lastModified; } return o; })));
  assert.match(resumo2, /1 pronto\(s\), 4 para revisar, 6 não serão enviados/, 'os já enviados viram pendência de duplicidade');

  // ---- modo manual: OK (falha do servidor), OK (envia), Pular, Parar
  await painel.check('input[name=aprovacao][value=manual]');
  await painel.click('#btn-analisar');
  await painel.waitForFunction(() => /PDF\(s\)/.test(document.getElementById('analise-resumo').textContent), null, { timeout: 60000 });
  const relManual = ctx.waitForEvent('page', { timeout: 120000 });
  await painel.click('#btn-enviar');
  const esperarGuia = (n) => painel.waitForFunction((k) => !document.getElementById('aprovacao').hidden
    && document.getElementById('aprovacao-titulo').textContent.startsWith(`Guia ${k} de 5`), n, { timeout: 30000 });
  // a barra de aprovação aparece dentro do site (shadow root fechado, por isso o teste usa os botões do painel)
  await esperarGuia(1);
  const temBarra = await site.evaluate(() => [...document.body.children].some((c) => c.style.position === 'fixed' && c.shadowRoot === null && c.tagName === 'DIV'));
  assert.ok(temBarra, 'barra de aprovação exibida no site');
  await site.screenshot({ path: path.join(SAIDA, 'site-barra-aprovacao.png') });
  await site.keyboard.press('Enter');      // DAS FALHA: "OK, enviar" da barra do site -> servidor recusa
  await esperarGuia(2);
  assert.match(await painel.textContent('#aprovacao-avisos'), /já enviado/);
  await painel.click('#btn-ok');           // DAS PERDE (já enviada) -> envia de novo
  await esperarGuia(3);
  await painel.click('#btn-pular');        // FGTS ROMERO -> pulado
  await esperarGuia(4);
  await painel.click('#btn-parar');        // INSS ROMERO -> interrompe (PGDAS fica sem processar)
  const rel2 = await relManual;
  await painel.waitForFunction(() => /interrompido/i.test(document.getElementById('progresso-texto').textContent), null, { timeout: 30000 });
  console.log('Manual:', await painel.textContent('#progresso-texto'));
  await rel2.waitForSelector('#relatorio:not([hidden])');
  assert.equal(await rel2.textContent('#n-enviadas'), '1');
  assert.equal(await rel2.textContent('#n-puladas'), '3');
  assert.equal(await rel2.textContent('#n-erros'), '1');
  const envios2 = await site.evaluate(() => JSON.parse(sessionStorage.getItem('envios') || '[]'));
  assert.equal(envios2.length, 5, 'só a guia aprovada (e aceita) no modo manual foi enviada');
  assert.equal(envios2[4].arquivo, 'DAS PERDE.pdf');
  await painel.screenshot({ path: path.join(SAIDA, 'painel-final.png'), fullPage: true });

  // =====================================================================================
  // ---- usuário pelo número no nome do arquivo ("... NUMERO APELIDO.pdf")
  // A lista do site simulado chega com 2 usuários e só depois fica com 4 (A, B, C, D):
  // o número 4 só existe depois da recarga, e o 5 não existe.
  const ARQ_USUARIO = {
    'PGDAS 2 ROMERO.pdf': 'PGDAS ROMERO.pdf',   // -> USUARIO B
    'INSS 4 ROMERO.pdf': 'INSS ROMERO.pdf',     // -> USUARIO D (só aparece na 2ª carga da lista)
    'FGTS 1 ROMERO.pdf': 'FGTS ROMERO.pdf',     // -> USUARIO A
    'DAS 03 ROMERO.pdf': 'PGDAS ROMERO.pdf',    // zero à esquerda -> USUARIO C
    'DAS 5 ROMERO.pdf': 'PGDAS ROMERO.pdf',     // lista tem 4 -> erro, nada enviado
    'DAS ROMERO.pdf': 'PGDAS ROMERO.pdf',       // sem número -> pendência (automático não envia)
    'DAS 0 ROMERO.pdf': 'PGDAS ROMERO.pdf',     // número inválido -> pendência
  };
  await painel.evaluate(async (arqs) => {
    const raiz = await navigator.storage.getDirectory();
    const dir = await raiz.getDirectoryHandle('guias-usuario', { create: true });
    for (const [nome, b] of Object.entries(arqs)) {
      const w = await (await dir.getFileHandle(nome, { create: true })).createWritable();
      await w.write(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
      await w.close();
    }
    window.__proximaPasta = 'guias-usuario';
  }, Object.fromEntries(Object.entries(ARQ_USUARIO).map(([n, f]) => [n, b64(f)])));
  await painel.click('#btn-pasta');
  await painel.waitForFunction(() => /guias-usuario/.test(document.getElementById('pasta-nome').textContent));
  await painel.check('input[name=usuarioModo][value=arquivo]');
  assert.equal(await painel.isDisabled('input[name=aprovacao][value=automatica]'), false, 'automática liberada no modo por arquivo');
  await painel.check('input[name=aprovacao][value=automatica]');
  await painel.click('#btn-analisar');
  await painel.waitForFunction(() => /PDF\(s\)/.test(document.getElementById('analise-resumo').textContent), null, { timeout: 60000 });
  const resumoU = await painel.textContent('#analise-resumo');
  const itensU = await painel.$$eval('#lista-arquivos .item', (ls) => ls.map((l) => l.innerText.replace(/\s+/g, ' ')));
  console.log('Conferência (usuário pelo arquivo):', resumoU);
  for (const i of itensU) console.log('  -', i);
  assert.match(resumoU, /7 PDF\(s\): 5 pronto\(s\), 2 para revisar, 0 não serão enviados/);
  assert.ok(itensU.some((t) => /DAS ROMERO\.pdf.*Número do usuário ausente.*"PGDAS 2 ROMERO\.pdf"/.test(t)));
  assert.ok(itensU.some((t) => /DAS 0 ROMERO\.pdf.*Número do usuário inválido/.test(t)));
  assert.ok(itensU.some((t) => /INSS 4 ROMERO\.pdf.*4º usuário da lista/.test(t)));
  await painel.screenshot({ path: path.join(SAIDA, 'painel-usuario-arquivo.png'), fullPage: true });

  const antesU = (await site.evaluate(() => JSON.parse(sessionStorage.getItem('envios') || '[]'))).length;
  const relU = ctx.waitForEvent('page', { timeout: 120000 });
  await painel.click('#btn-enviar');
  await painel.waitForSelector('#dlg-confirmar[open]');
  assert.match(await painel.textContent('#dlg-texto'), /5 guia\(s\).*2 guia\(s\) com pendência/);
  await painel.click('#dlg-ok');
  const relUPage = await relU;
  await painel.waitForFunction(() => /Concluído|interrompido/.test(document.getElementById('progresso-texto').textContent), null, { timeout: 120000 });
  console.log('Envio (usuário pelo arquivo):', await painel.textContent('#progresso-texto'));
  const itensUFim = await painel.$$eval('#lista-arquivos .item', (ls) => ls.map((l) => l.innerText.replace(/\s+/g, ' ')));
  for (const i of itensUFim) console.log('  >', i);
  const enviosU = (await site.evaluate(() => JSON.parse(sessionStorage.getItem('envios') || '[]'))).slice(antesU);
  const usuarioPorArq = Object.fromEntries(enviosU.map((e) => [e.arquivo, e.usuario]));
  assert.deepEqual(usuarioPorArq, {
    'DAS 03 ROMERO.pdf': 'USUARIO C', 'FGTS 1 ROMERO.pdf': 'USUARIO A',
    'INSS 4 ROMERO.pdf': 'USUARIO D', 'PGDAS 2 ROMERO.pdf': 'USUARIO B',
  }, 'cada guia com o usuário do número no nome');
  assert.ok(itensUFim.some((t) => /DAS 5 ROMERO\.pdf.*Erro.*pede o usuário nº 5, mas a lista do departamento tem 4/.test(t)), 'número acima da lista vira erro');
  assert.ok(itensUFim.some((t) => /INSS 4 ROMERO\.pdf.*4º usuário: USUARIO D/.test(t)));
  await relUPage.waitForSelector('#relatorio:not([hidden])');
  assert.equal(await relUPage.textContent('#n-enviadas'), '4');
  assert.equal(await relUPage.textContent('#n-erros'), '1');
  assert.equal(await relUPage.textContent('#n-nao'), '2');
  assert.match(await relUPage.textContent('#relatorio'), /Pelo número no nome do arquivo/);
  assert.match(await relUPage.textContent('#relatorio'), /Usuário: USUARIO D \(nº 4 do arquivo\)/);
  const dlU = relUPage.waitForEvent('download');
  await relUPage.click('#btn-csv');
  const csvU = fs.readFileSync(await (await dlU).path(), 'utf8');
  assert.ok(csvU.split('\r\n')[0].includes(';Nº do usuário no arquivo;'));
  assert.ok(csvU.split('\r\n').some((l) => l.startsWith('INSS 4 ROMERO.pdf;') && l.includes(';USUARIO D;4;')), 'CSV com usuário e número');
  await relUPage.close();

  // ---- barra de aprovação móvel (modo manual, usuário pelo arquivo)
  await painel.bringToFront();
  await painel.check('input[name=aprovacao][value=manual]');
  await painel.click('#btn-analisar');
  await painel.waitForFunction(() => /PDF\(s\)/.test(document.getElementById('analise-resumo').textContent), null, { timeout: 60000 });
  const relB = ctx.waitForEvent('page', { timeout: 180000 });
  await painel.click('#btn-enviar');
  const esperarGuiaDe = (k, total) => painel.waitForFunction(([a, b]) => !document.getElementById('aprovacao').hidden
    && document.getElementById('aprovacao-titulo').textContent.startsWith(`Guia ${a} de ${b}`), [k, total], { timeout: 30000 });
  const caixaBarra = () => site.evaluate(() => {
    const h = [...document.body.children].find((c) => c.tagName === 'DIV' && c.style.zIndex === '2147483647');
    if (!h) return null;
    const r = h.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight, transform: h.style.transform };
  });
  const arrastar = async (de, para) => {
    await site.mouse.move(de.x, de.y);
    await site.mouse.down();
    await site.mouse.move(para.x, para.y, { steps: 8 });
    await site.mouse.up();
  };
  // ordem: DAS 0 (sem usuário), DAS 03, DAS 5 (erro, sem barra), DAS ROMERO (sem usuário), FGTS 1, INSS 4, PGDAS 2
  await esperarGuiaDe(1, 7);
  await site.bringToFront();
  await site.waitForFunction(() => [...document.body.children].some((c) => c.style.zIndex === '2147483647'));
  const b0 = await caixaBarra();
  console.log('Barra na posição padrão:', JSON.stringify(b0));
  assert.ok(Math.abs(b0.x + b0.w / 2 - b0.vw / 2) <= 2 && Math.abs(b0.bottom - (b0.vh - 16)) <= 2, 'começa embaixo, no centro');
  await site.screenshot({ path: path.join(SAIDA, 'barra-padrao.png') });

  // arrastar pela faixa do topo para o canto superior esquerdo
  await arrastar({ x: b0.x + 120, y: b0.y + 14 }, { x: 140, y: 40 });
  const b1 = await caixaBarra();
  console.log('Depois de arrastar:', JSON.stringify(b1));
  assert.ok(Math.abs(b1.x - 20) <= 2 && Math.abs(b1.y - 26) <= 2, `seguiu o mouse (${b1.x},${b1.y})`);
  assert.equal(b1.transform, 'none');
  await site.screenshot({ path: path.join(SAIDA, 'barra-movida.png') });

  // arrastar para além da borda: a barra fica inteira na tela
  await arrastar({ x: b1.x + 120, y: b1.y + 14 }, { x: b1.vw + 400, y: b1.vh + 400 });
  const b2 = await caixaBarra();
  assert.ok(b2.right <= b2.vw - 7 && b2.bottom <= b2.vh - 7 && b2.x >= 8 && b2.y >= 8, `limitada à janela: ${JSON.stringify(b2)}`);

  // arrastar pelo corpo da barra (fora da faixa) não move nada
  await arrastar({ x: b2.x + 30, y: b2.y + 50 }, { x: 300, y: 300 });
  assert.deepEqual(await caixaBarra(), b2, 'só a faixa do topo arrasta');

  // teclado: depois do clique a faixa tem foco; setas movem 10 px, Shift+seta 50 px
  await site.mouse.click(b2.x + 120, b2.y + 14);
  await site.keyboard.press('ArrowUp');
  await site.keyboard.press('Shift+ArrowLeft');
  const b3 = await caixaBarra();
  assert.ok(Math.abs(b3.y - (b2.y - 10)) <= 1 && Math.abs(b3.x - (b2.x - 50)) <= 1, `setas movem: ${JSON.stringify(b3)}`);

  // janela menor: a barra é trazida de volta para dentro
  await site.setViewportSize({ width: 900, height: 600 });
  await site.waitForFunction(() => innerWidth === 900);
  await sleep(200);
  const b4 = await caixaBarra();
  assert.ok(b4.right <= 900 - 7 && b4.bottom <= 600 - 7, `após redimensionar fica visível: ${JSON.stringify(b4)}`);
  await site.setViewportSize({ width: 1280, height: 860 });

  // posição escolhida para as próximas guias
  await arrastar({ x: b4.x + 120, y: b4.y + 14 }, { x: 760, y: 60 });
  const salva = await caixaBarra();
  await painel.click('#btn-pular');            // guia 1 (DAS 0) pulada pelo painel
  await esperarGuiaDe(2, 7);
  await site.waitForFunction(() => [...document.body.children].some((c) => c.style.zIndex === '2147483647'));
  const b5 = await caixaBarra();
  assert.ok(Math.abs(b5.x - salva.x) <= 1 && Math.abs(b5.y - salva.y) <= 1, 'próxima guia abre onde a barra foi deixada');
  assert.equal(b5.transform, 'none');

  // o lugar onde a barra ficava (embaixo, no centro) volta a ser do site: clique ali chega à página
  const livre = await site.evaluate(({ x, y }) => {
    const e = document.elementFromPoint(x, y);
    return e && e.style?.zIndex !== '2147483647';
  }, { x: b0.x + b0.w / 2, y: b0.y + b0.h / 2 });
  assert.ok(livre, 'área antes coberta pela barra fica livre');

  // duplo clique na faixa: volta ao padrão e esquece a posição
  await site.mouse.dblclick(b5.x + 120, b5.y + 14);
  const b6 = await caixaBarra();
  assert.ok(Math.abs(b6.x + b6.w / 2 - b6.vw / 2) <= 2 && Math.abs(b6.bottom - (b6.vh - 16)) <= 2, 'duplo clique volta ao padrão');
  assert.equal(await painel.evaluate(async () => (await chrome.storage.local.get('barraPosicao')).barraPosicao ?? null), null);
  // de novo num canto, para conferir que a posição salva sobrevive a recarregar a página
  await arrastar({ x: b6.x + 120, y: b6.y + 14 }, { x: 140, y: 40 });
  await painel.click('#btn-pular');            // guia 2 (DAS 03) pulada
  // guia 3 (DAS 5) dá erro antes da barra; guia 4 é DAS ROMERO, sem número: exige escolher o usuário
  await esperarGuiaDe(4, 7);
  await site.waitForFunction(() => [...document.body.children].some((c) => c.style.zIndex === '2147483647'));
  const b7 = await caixaBarra();
  assert.ok(Math.abs(b7.x - 20) <= 2 && Math.abs(b7.y - 26) <= 2, `posição salva após recarregar o formulário: ${JSON.stringify(b7)}`);
  await site.screenshot({ path: path.join(SAIDA, 'barra-sem-usuario.png') });
  // OK da barra desabilitado sem usuário: clicar não decide nada
  const botaoOk = { x: b7.right - 14 - 45, y: b7.bottom - 12 - 18 };
  await site.mouse.click(botaoOk.x, botaoOk.y);
  await sleep(800);
  assert.match(await painel.textContent('#aprovacao-titulo'), /^Guia 4 de 7/, 'sem usuário o OK da barra não envia');
  await site.selectOption('#usuarios', 'USUARIO B');
  await site.mouse.click(botaoOk.x, botaoOk.y); // agora habilitado: envia com o usuário escolhido à mão
  await esperarGuiaDe(5, 7);
  await painel.click('#btn-parar');
  const relBPage = await relB;
  await painel.waitForFunction(() => /interrompido/i.test(document.getElementById('progresso-texto').textContent), null, { timeout: 30000 });
  const enviosB = (await site.evaluate(() => JSON.parse(sessionStorage.getItem('envios') || '[]'))).slice(antesU + 4);
  assert.deepEqual(enviosB.map((e) => [e.arquivo, e.usuario]), [['DAS ROMERO.pdf', 'USUARIO B']], 'só a guia aprovada, com o usuário escolhido');
  await relBPage.close();

  // barra em tela de celular: cabe na largura e continua arrastável
  await site.setViewportSize({ width: 390, height: 700 });
  await painel.evaluate(async () => chrome.storage.local.remove('barraPosicao'));
  await painel.evaluate(async () => {
    const [aba] = await chrome.tabs.query({ url: 'https://app.contadoronline.contmatic.com.br/*' });
    await chrome.tabs.sendMessage(aba.id, { tipo: 'co:aprovar', dados: { titulo: 'Guia 1 de 1: PGDAS 2 ROMERO COM UM NOME BEM COMPRIDO.pdf', avisos: ['Aviso de teste'], exigeUsuario: false } });
  });
  const c0 = await caixaBarra();
  assert.ok(c0.x >= 0 && c0.right <= 390, `cabe no celular: ${JSON.stringify(c0)}`);
  await arrastar({ x: c0.x + 100, y: c0.y + 14 }, { x: 100, y: 30 });
  const c1 = await caixaBarra();
  assert.ok(c1.y < c0.y && c1.x >= 8 && c1.right <= 390 - 7, `arrasta no celular: ${JSON.stringify(c1)}`);
  await site.screenshot({ path: path.join(SAIDA, 'barra-celular.png') });
  await painel.evaluate(async () => {
    const [aba] = await chrome.tabs.query({ url: 'https://app.contadoronline.contmatic.com.br/*' });
    await chrome.tabs.sendMessage(aba.id, { tipo: 'co:fecharBarra' });
  });
  assert.equal(await caixaBarra(), null, 'barra fechada');
  await site.setViewportSize({ width: 1280, height: 860 });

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
