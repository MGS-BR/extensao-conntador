// Content script do Contador Online (app.contadoronline.contmatic.com.br).
// Só age quando o painel da extensão pede. Não lê nem guarda senhas.
(() => {
  if (window.__rotinasCO) return; // evita dupla injeção
  window.__rotinasCO = true;

  const SEL = {
    empresa: '#obrig0',
    departamento: '#departamento0',
    arquivo: '#file0',
    descricao: '#descricao0',
    competencia: '#dataCompetencia0',
    vencimento: '#dataVencimento0',
    valor: '#valor0',
    confirmar: '#btnConfirmar',
    sugestoes: '.autocomplete-suggestions',
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s);
  const limpar = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
  const visivel = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const norm = (t) => limpar(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

  async function esperar(fn, timeout = 10000, passo = 100) {
    const fim = Date.now() + timeout;
    while (Date.now() < fim) {
      try { const v = fn(); if (v) return v; } catch (_) { /* ignora até o prazo */ }
      await sleep(passo);
    }
    return null;
  }

  function erro(msg) { const e = new Error(msg); e.amigavel = true; return e; }

  // ---- Localização dos selects sem id (usuário e tipo) ----
  function selectUsuario() {
    const dep = $(SEL.departamento);
    const todos = [...document.querySelectorAll('select')];
    return todos.find((s) => s !== dep && [...s.options].some((o) => /Selecione um usu/i.test(o.text)));
  }
  function selectTipo() {
    return [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => limpar(o.text) === 'Manual'));
  }
  function formularioPresente() {
    return !!($(SEL.empresa) && $(SEL.departamento) && $(SEL.arquivo) && $(SEL.confirmar) && selectTipo());
  }
  function paginaAtual() {
    if (/\/login/.test(location.pathname)) return 'login';
    if (/\/home\/obrigacoes\/new/.test(location.pathname)) return 'novo';
    return 'outra';
  }

  // ---- Entrada de dados que o Angular reconhece ----
  function definirValorNativo(el, valor) {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, valor);
  }
  // IMPORTANTE: durante o uso o foco fica no painel lateral, e aí el.focus()/el.blur() NÃO disparam
  // eventos na página. O site só grava as datas no evento "focusout" (confirmado no site real em
  // dez/2026), então a entrada e a saída do campo são disparadas explicitamente.
  function entrarNoCampo(el) {
    el.dispatchEvent(new FocusEvent('focus'));
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  }
  function sairDoCampo(el) {
    el.dispatchEvent(new FocusEvent('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  }
  function digitarTexto(el, valor) {
    entrarNoCampo(el);
    definirValorNativo(el, valor);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    sairDoCampo(el);
  }
  async function digitarMascara(el, valor) {
    // campos de data com jQuery Mask (formato "__/__/____" e "__/____")
    entrarNoCampo(el);
    await sleep(80);
    definirValorNativo(el, valor);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(80);
    sairDoCampo(el);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(80);
    return el.value;
  }
  async function digitarMoeda(el, digitos) {
    // campo com ng2-currency-mask: só aceita a digitação tecla a tecla
    entrarNoCampo(el);
    definirValorNativo(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    for (const ch of digitos) {
      const codigo = ch.charCodeAt(0);
      el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ch, keyCode: codigo }));
      el.dispatchEvent(new KeyboardEvent('keypress', { bubbles: true, cancelable: true, key: ch, keyCode: codigo, charCode: codigo, which: codigo }));
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ch, keyCode: codigo }));
      await sleep(20);
    }
    sairDoCampo(el);
    await sleep(80);
    return el.value;
  }
  function escolherOpcao(select, textoOuIndice) {
    const opcoes = [...select.options];
    const i = typeof textoOuIndice === 'number'
      ? textoOuIndice
      : opcoes.findIndex((o) => norm(o.text) === norm(textoOuIndice));
    if (i < 0 || i >= opcoes.length) return false;
    select.selectedIndex = i;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  // ---- Empresa (autocomplete) ----
  function listaSugestoesVisivel() {
    return [...document.querySelectorAll(SEL.sugestoes)].find((c) => getComputedStyle(c).display !== 'none' && c.children.length > 0);
  }
  function digitarBusca(el, valor) {
    definirValorNativo(el, valor);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Unidentified', keyCode: 0 }));
  }

  /** O autocomplete do site (Pixabay autoComplete) só busca quando o texto muda, e a lista de
   *  empresas chega alguns instantes depois do formulário (medido: ~0,7 s após os departamentos).
   *  Por isso a busca é repetida, alternando o texto, até aparecerem sugestões ou acabar o prazo. */
  let listaEmpresasCarregada = false;
  /** Só aceita a lista quando TODAS as sugestões contêm o termo: o campo vazio também dispara
   *  uma busca (lista todas as empresas) e a lista anterior fica na tela até a nova chegar. */
  function listaDoTermo(termo) {
    const lista = listaSugestoesVisivel();
    if (!lista) return null;
    const alvo = norm(termo);
    const semPontuacao = (t) => t.replace(/[.\-/]/g, '');
    const contem = (s) => { const t = norm(s.textContent); return t.includes(alvo) || semPontuacao(t).includes(semPontuacao(alvo)); };
    return [...lista.children].every(contem) ? lista : null;
  }
  /** Só aceita uma lista desenhada DEPOIS de digitar o termo. A lista da busca anterior continua na
   *  tela até a nova chegar e pode passar no teste de conteúdo (ex.: "12 " lista 112 e 212, que
   *  também contêm "1"). O observador é ligado antes de digitar porque o site pode responder na hora
   *  (resultado em cache). */
  async function tentarBusca(el, termo) {
    digitarBusca(el, '');
    await sleep(60);
    let redesenhou = false;
    const obs = new MutationObserver(() => { redesenhou = true; });
    const caixas = document.querySelectorAll(SEL.sugestoes);
    for (const c of caixas) {
      obs.observe(c, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style'] });
    }
    if (!caixas.length) obs.observe(document.body, { childList: true }); // caixa ainda não criada pelo site
    try {
      digitarBusca(el, termo);
      return await esperar(() => (redesenhou ? listaDoTermo(termo) : null), 700, 50);
    } finally {
      obs.disconnect();
    }
  }
  /** O apelido é digitado com um ESPAÇO no fim ("ROMERO ", "136 "): no site isso marca o fim do
   *  apelido e reduz a lista (medido: "12" lista 8 empresas, "12 " lista 2). O espaço não garante
   *  sozinho a empresa certa ("12 " ainda traz 112 e 212), por isso a escolha final continua
   *  exigindo apelido idêntico. */
  async function buscarSugestoes(termo, prazo = 12000) {
    const el = $(SEL.empresa);
    if (!el) throw erro('Campo Empresa não encontrado.');
    el.focus();
    const busca = `${limpar(termo)} `;
    const fim = Date.now() + prazo;
    while (Date.now() < fim) {
      const lista = await tentarBusca(el, busca);
      if (lista) { listaEmpresasCarregada = true; return [...lista.children].map((s) => limpar(s.textContent)); }
      if (listaEmpresasCarregada) break; // lista do site já carregada: o apelido realmente não existe
      // sonda: se uma busca ampla responder, a lista já chegou e a próxima tentativa é a definitiva
      if (await tentarBusca(el, 'a') || await tentarBusca(el, '1')) listaEmpresasCarregada = true;
    }
    if (!listaEmpresasCarregada) throw erro('A lista de empresas do Contador Online não carregou. Recarregue a página e tente de novo.');
    return [];
  }
  async function escolherEmpresa(apelido, textoEsperado) {
    const textos = await buscarSugestoes(apelido);
    const lista = listaDoTermo(apelido);
    const alvo = lista && [...lista.children].find((s) => limpar(s.textContent) === limpar(textoEsperado));
    if (!alvo) throw erro(`Empresa "${textoEsperado}" não apareceu na busca (${textos.length} sugestões).`);
    alvo.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    const ok = await esperar(() => !$(SEL.departamento).disabled, 8000);
    if (!ok) throw erro('O site não liberou o Departamento após escolher a empresa.');
  }

  // ---- Arquivo ----
  function base64ParaBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  async function anexarArquivo(arquivo) {
    const input = $(SEL.arquivo);
    const file = new File([base64ParaBytes(arquivo.base64)], arquivo.nome, { type: arquivo.mime || 'application/pdf' });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const mostrado = await esperar(() => [...document.querySelectorAll('span')]
      .some((s) => s.textContent.includes(arquivo.nome)), 3000);
    if (!(input.files.length === 1 && input.files[0].name === arquivo.nome)) throw erro('Não foi possível anexar o arquivo.');
    return !!mostrado;
  }

  // ---- Preenchimento completo ----
  async function preencher(d) {
    if (!formularioPresente()) throw erro('Formulário "Cadastro de Obrigações" não está aberto.');
    await esperar(() => $(SEL.departamento).options.length > 1, 8000);

    await escolherEmpresa(d.apelido, d.textoEmpresa);

    if (!escolherOpcao($(SEL.departamento), d.departamento)) throw erro(`Departamento "${d.departamento}" não existe no site.`);
    const usuario = await esperar(() => { const s = selectUsuario(); return s && !s.disabled && s.options.length > 1 ? s : null; }, 10000);
    if (!usuario) throw erro('A lista de usuários não carregou para o departamento escolhido.');

    await anexarArquivo(d.arquivo);

    if (!escolherOpcao(selectTipo(), d.tipo)) throw erro(`Tipo de obrigação "${d.tipo}" não existe no site.`);
    digitarTexto($(SEL.descricao), d.descricao);

    const comp = await digitarMascara($(SEL.competencia), d.competencia);
    if (comp !== d.competencia) throw erro(`Competência não aceita pelo site (${d.competencia}).`);
    // vencimento/valor vazios só acontecem no modo manual (PDF sem o dado): o usuário completa.
    if (d.vencimento) {
      const venc = await digitarMascara($(SEL.vencimento), d.vencimento);
      if (venc !== d.vencimento) throw erro(`Vencimento não aceito pelo site (${d.vencimento}).`);
    }
    if (d.valorDigitos) {
      const valor = await digitarMoeda($(SEL.valor), d.valorDigitos);
      if (valor !== d.valorTexto) throw erro(`Valor não aceito pelo site (esperado ${d.valorTexto}, ficou ${valor || 'vazio'}).`);
    }

    let usuarioEscolhido = null;
    if (d.usuarioModo === 'primeiro' || d.usuarioModo === 'ultimo') {
      usuarioEscolhido = await escolherUsuario(d.usuarioModo);
    } else if (d.usuarioModo === 'arquivo' && d.numeroUsuario) {
      usuarioEscolhido = await escolherUsuario('numero', d.numeroUsuario);
    }
    return { usuarioEscolhido, campos: lerCampos() };
  }

  /** A lista de usuários é recarregada pelo site logo após escolher o departamento;
   *  espera ela parar de mudar, escolhe e confere se a escolha permaneceu. */
  async function escolherUsuario(modo, numero = 0) {
    for (let tentativa = 1; tentativa <= 4; tentativa++) {
      let assinatura = '';
      let estavelDesde = Date.now();
      await esperar(() => {
        const s = selectUsuario();
        const atual = s ? [...s.options].map((o) => o.text).join('|') : '';
        if (atual !== assinatura) { assinatura = atual; estavelDesde = Date.now(); }
        return s && s.options.length > 1 && Date.now() - estavelDesde >= 700;
      }, 8000);
      const s = selectUsuario();
      if (!s || s.options.length < 2) break;
      const total = s.options.length - 1; // a opção 0 é "Selecione um usuário"
      if (modo === 'numero' && !(Number.isInteger(numero) && numero >= 1 && numero <= total)) {
        // a lista já estabilizou: o número do arquivo não existe para este departamento
        throw erro(`O nome do arquivo pede o usuário nº ${numero}, mas a lista do departamento tem ${total} usuário(s). Corrija o número no nome do arquivo.`);
      }
      const indice = modo === 'primeiro' ? 1 : modo === 'numero' ? numero : total;
      escolherOpcao(s, indice);
      await sleep(600);
      const confirmado = selectUsuario();
      if (confirmado && confirmado.selectedIndex === indice) return limpar(confirmado.options[indice].text);
    }
    throw erro('Não foi possível selecionar o usuário (a lista do site não estabilizou).');
  }

  function lerCampos() {
    const u = selectUsuario();
    const t = selectTipo();
    const dep = $(SEL.departamento);
    const arq = $(SEL.arquivo);
    return {
      empresa: limpar($(SEL.empresa)?.value),
      departamento: dep && dep.selectedIndex > 0 ? limpar(dep.options[dep.selectedIndex].text) : '',
      usuario: u && u.selectedIndex > 0 ? limpar(u.options[u.selectedIndex].text) : '',
      tipo: t ? limpar(t.options[t.selectedIndex]?.text) : '',
      descricao: limpar($(SEL.descricao)?.value),
      competencia: limpar($(SEL.competencia)?.value),
      vencimento: limpar($(SEL.vencimento)?.value),
      valor: limpar($(SEL.valor)?.value),
      arquivo: arq?.files?.[0]?.name || '',
      emails: [...document.querySelectorAll('input[type=checkbox]:checked')].length,
    };
  }

  function faltando(c) {
    const f = [];
    if (!c.empresa) f.push('Empresa');
    if (!c.departamento) f.push('Departamento');
    if (!c.usuario) f.push('Usuário');
    if (!c.arquivo) f.push('Arquivo');
    if (!c.descricao) f.push('Descrição');
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(c.vencimento)) f.push('Data Vencimento');
    return f;
  }

  // ---- Envio e leitura do resultado ----
  // Fluxo observado no site (dez/2026): Confirmar -> modal "Deseja confirmar o envio?" (Sim/Não)
  // -> alerta verde "Arquivo enviado com sucesso" em <app-alert> e o formulário é limpo.
  function alertas() {
    return [...document.querySelectorAll('app-alert .alert, .alertas .alert')]
      .filter(visivel)
      .map((a) => ({ el: a, texto: limpar(a.textContent).replace(/^×\s*/, ''), sucesso: a.classList.contains('alert-success') }));
  }
  function modalConfirmacao() {
    const modal = [...document.querySelectorAll('.modal-content')]
      .find((m) => visivel(m) && /confirmar o envio/i.test(m.textContent));
    if (!modal) return null;
    const sim = [...modal.querySelectorAll('button')].find((b) => limpar(b.textContent) === 'Sim');
    return sim ? { modal, sim } : null;
  }

  /** Reconfirma para o site os campos de texto/data/valor com o que está na tela
   *  (também cobre correções feitas à mão pelo usuário na aprovação manual). */
  async function sincronizarCampos() {
    for (const sel of [SEL.descricao, SEL.competencia, SEL.vencimento]) {
      const el = $(sel);
      if (!el || !el.value) continue;
      entrarNoCampo(el);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      sairDoCampo(el);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const valor = $(SEL.valor);
    if (valor?.value) { entrarNoCampo(valor); sairDoCampo(valor); }
    await sleep(150);
  }

  const RE_ERRO_DATAS = /Data de Compet[eê]ncia|Data de Apura|data de vencimento/i;

  async function enviar() {
    const campos = lerCampos();
    const falta = faltando(campos);
    if (falta.length) return { sucesso: false, status: 'erro', mensagem: `Campos obrigatórios vazios: ${falta.join(', ')}.`, campos };

    let etapa1 = null;
    let erroAnterior = null;
    for (let tentativa = 1; tentativa <= 2; tentativa++) {
      await sincronizarCampos();
      const jaExistiam = new Map(alertas().map((a) => [a.el, a.texto]));
      const novoAlerta = () => alertas().find((a) => a.texto && jaExistiam.get(a.el) !== a.texto);
      $(SEL.confirmar).click();
      // 1) o site pede confirmação (ou recusa direto com um alerta de erro)
      etapa1 = await esperar(() => modalConfirmacao() || novoAlerta(), erroAnterior ? 6000 : 15000);
      if (!etapa1 && erroAnterior) etapa1 = erroAnterior; // o site repetiu o mesmo erro no mesmo alerta
      if (!etapa1) return { sucesso: false, status: 'erro', mensagem: 'O site não abriu a confirmação de envio.', campos };
      // se o site não registrou as datas, reconfirma os campos e tenta mais uma vez
      if (!etapa1.sim && !etapa1.sucesso && RE_ERRO_DATAS.test(etapa1.texto) && tentativa === 1) {
        erroAnterior = etapa1;
        await sleep(500);
        continue;
      }
      break;
    }
    if (!etapa1.sim) {
      return { sucesso: etapa1.sucesso, status: etapa1.sucesso ? 'enviado' : 'erro', mensagem: etapa1.texto, campos };
    }
    const jaExistiam = new Set(alertas().map((a) => a.el));
    const novoAlerta = () => alertas().find((a) => !jaExistiam.has(a.el) && a.texto);
    const emailsCopia = (etapa1.modal.innerText.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || []).length;
    etapa1.sim.click();

    // 2) resultado final
    const alerta = await esperar(novoAlerta, 45000, 200);
    if (!alerta) {
      return { sucesso: false, status: 'indefinido', mensagem: 'O site não confirmou em 45 s. Confira na Listagem de Obrigações antes de reenviar.', campos, emailsCopia };
    }
    return { sucesso: alerta.sucesso, status: alerta.sucesso ? 'enviado' : 'erro', mensagem: alerta.texto, campos, emailsCopia };
  }

  // ---- Barra de aprovação manual (Shadow DOM isolado do site) ----
  // A barra pode ser arrastada pela faixa do topo (mouse, toque ou setas do teclado) para não cobrir
  // botões do site. A posição fica salva e vale para as próximas guias; duplo clique na faixa volta
  // ao lugar padrão (embaixo, no centro).
  const CHAVE_POSICAO = 'barraPosicao';
  const MARGEM = 8;
  let barra = null;
  let soltarBarra = null;
  function fecharBarra() { soltarBarra?.(); soltarBarra = null; barra?.remove(); barra = null; }

  /** Mantém a barra inteira dentro da janela. */
  function limitarPosicao(x, y, largura, altura) {
    const maxX = Math.max(MARGEM, window.innerWidth - largura - MARGEM);
    const maxY = Math.max(MARGEM, window.innerHeight - altura - MARGEM);
    return { x: Math.round(Math.min(Math.max(x, MARGEM), maxX)), y: Math.round(Math.min(Math.max(y, MARGEM), maxY)) };
  }
  async function lerPosicao() {
    try {
      const p = (await chrome.storage.local.get(CHAVE_POSICAO))[CHAVE_POSICAO];
      return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
    } catch (_) { return null; }
  }
  function salvarPosicao(p) { chrome.storage.local.set({ [CHAVE_POSICAO]: p }).catch(() => {}); }
  function esquecerPosicao() { chrome.storage.local.remove(CHAVE_POSICAO).catch(() => {}); }

  const ESTILO_PADRAO = 'position:fixed;z-index:2147483647;left:50%;bottom:16px;top:auto;transform:translateX(-50%);width:min(680px,calc(100vw - 24px));margin:0;';

  async function abrirBarra({ titulo, avisos = [], exigeUsuario }) {
    fecharBarra();
    const host = document.createElement('div');
    barra = host;
    host.style.cssText = ESTILO_PADRAO;
    const raiz = host.attachShadow({ mode: 'closed' });
    const estilo = document.createElement('style');
    estilo.textContent = `
      .caixa{font:14px/1.4 system-ui,Segoe UI,Arial,sans-serif;background:#fff;color:#1f2937;border:1px solid #d1d5db;border-left:5px solid #1d4ed8;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.25);padding:0 14px 12px;max-height:calc(100vh - 16px);overflow:auto;box-sizing:border-box}
      .alca{display:flex;align-items:center;gap:8px;margin:0 -14px 8px;padding:6px 14px;background:#eff6ff;border-bottom:1px solid #dbeafe;border-radius:6px 10px 0 0;cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none;color:#1e3a8a;font-size:12px}
      .alca:focus-visible{outline:3px solid #93c5fd;outline-offset:-3px}
      .alca.arrastando{cursor:grabbing;background:#dbeafe}
      .pega{font-size:16px;line-height:1;letter-spacing:-2px}
      .alca span:last-child{margin-left:auto;color:#6b7280}
      .t{font-weight:600;margin:0 0 4px;overflow-wrap:anywhere}
      ul{margin:4px 0 8px 18px;padding:0;color:#92400e}
      .acoes{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:6px}
      button{font:inherit;border-radius:8px;border:1px solid transparent;padding:8px 14px;cursor:pointer;min-height:36px}
      .ok{background:#15803d;color:#fff}.ok:disabled{background:#9ca3af;cursor:not-allowed}
      .pular{background:#fff;border-color:#d1d5db;color:#374151}
      .parar{background:#fff;border-color:#fecaca;color:#b91c1c}
      .dica{font-size:12px;color:#6b7280;margin:0}
      button:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}
      @media (max-width:480px){.alca span:last-child{display:none}}`;
    const caixa = document.createElement('div');
    caixa.className = 'caixa';
    caixa.setAttribute('role', 'dialog');
    caixa.setAttribute('aria-label', 'Aprovação do envio');

    const alca = document.createElement('div');
    alca.className = 'alca';
    alca.tabIndex = 0;
    alca.title = 'Arraste para mover. Duplo clique volta ao lugar padrão.';
    alca.setAttribute('aria-label', 'Mover a barra de aprovação: use as setas do teclado; Home volta ao lugar padrão');
    const pega = document.createElement('span'); pega.className = 'pega'; pega.textContent = '⋮⋮'; pega.setAttribute('aria-hidden', 'true');
    const rotulo = document.createElement('span'); rotulo.textContent = 'Arraste para mover';
    const atalho = document.createElement('span'); atalho.textContent = 'duplo clique: posição padrão';
    alca.append(pega, rotulo, atalho);
    caixa.append(alca);

    const t = document.createElement('p'); t.className = 't'; t.textContent = titulo;
    caixa.append(t);
    if (avisos.length) {
      const ul = document.createElement('ul');
      for (const a of avisos) { const li = document.createElement('li'); li.textContent = a; ul.append(li); }
      caixa.append(ul);
    }
    const dica = document.createElement('p'); dica.className = 'dica';
    dica.textContent = exigeUsuario ? 'Escolha o usuário no formulário, revise os campos e clique em OK.' : 'Revise os campos do formulário. Você pode corrigir algo antes de clicar em OK.';
    caixa.append(dica);
    const acoes = document.createElement('div'); acoes.className = 'acoes';
    const bParar = document.createElement('button'); bParar.className = 'parar'; bParar.textContent = 'Parar envios';
    const bPular = document.createElement('button'); bPular.className = 'pular'; bPular.textContent = 'Pular esta guia';
    const bOk = document.createElement('button'); bOk.className = 'ok'; bOk.textContent = 'OK, enviar';
    acoes.append(bParar, bPular, bOk);
    caixa.append(acoes);
    raiz.append(estilo, caixa);

    // ---- posição
    const salva = await lerPosicao();
    if (barra !== host) return; // outra barra foi aberta (ou esta foi fechada) enquanto lia a posição
    let posicao = null; // null = lugar padrão
    const aplicar = (p, guardar) => {
      const r = host.getBoundingClientRect();
      posicao = limitarPosicao(p.x, p.y, r.width, r.height);
      host.style.left = `${posicao.x}px`;
      host.style.top = `${posicao.y}px`;
      host.style.bottom = 'auto';
      host.style.transform = 'none';
      if (guardar) salvarPosicao(posicao);
    };
    const padrao = () => { posicao = null; host.style.cssText = ESTILO_PADRAO; esquecerPosicao(); };
    document.body.append(host);
    if (salva) aplicar(salva, false);

    // arrastar com mouse/toque/caneta
    let arraste = null;
    alca.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      const r = host.getBoundingClientRect();
      arraste = { id: ev.pointerId, dx: ev.clientX - r.left, dy: ev.clientY - r.top, moveu: false };
      alca.setPointerCapture(ev.pointerId);
      alca.classList.add('arrastando');
      ev.preventDefault(); // não seleciona texto do site durante o arraste
      alca.focus({ preventScroll: true }); // o preventDefault tira o foco do clique: setas passam a mover
    });
    alca.addEventListener('pointermove', (ev) => {
      if (!arraste || ev.pointerId !== arraste.id) return;
      arraste.moveu = true;
      aplicar({ x: ev.clientX - arraste.dx, y: ev.clientY - arraste.dy }, false);
    });
    const terminar = (ev) => {
      if (!arraste || ev.pointerId !== arraste.id) return;
      if (arraste.moveu && posicao) salvarPosicao(posicao);
      arraste = null;
      alca.classList.remove('arrastando');
    };
    alca.addEventListener('pointerup', terminar);
    alca.addEventListener('pointercancel', terminar);
    alca.addEventListener('dblclick', padrao);
    // teclado: setas movem 10 px (Shift: 50 px), Home volta ao padrão
    alca.addEventListener('keydown', (ev) => {
      const passo = ev.shiftKey ? 50 : 10;
      const d = { ArrowLeft: [-passo, 0], ArrowRight: [passo, 0], ArrowUp: [0, -passo], ArrowDown: [0, passo] }[ev.key];
      if (ev.key === 'Home') { padrao(); ev.preventDefault(); return; }
      if (!d) return;
      const r = host.getBoundingClientRect();
      aplicar({ x: r.left + d[0], y: r.top + d[1] }, true);
      ev.preventDefault();
    });
    // janela redimensionada: a barra não pode ficar fora da tela
    const aoRedimensionar = () => { if (posicao) aplicar(posicao, false); };
    window.addEventListener('resize', aoRedimensionar);

    const atualizar = () => { bOk.disabled = exigeUsuario && !lerCampos().usuario; };
    atualizar();
    const u = selectUsuario();
    u?.addEventListener('change', atualizar);
    soltarBarra = () => {
      window.removeEventListener('resize', aoRedimensionar);
      u?.removeEventListener('change', atualizar);
    };
    const decidir = (decisao) => {
      fecharBarra();
      chrome.runtime.sendMessage({ tipo: 'co:decisao', decisao }).catch(() => {});
    };
    bOk.addEventListener('click', () => decidir('enviar'));
    bPular.addEventListener('click', () => decidir('pular'));
    bParar.addEventListener('click', () => decidir('parar'));
    bOk.focus();
  }

  // ---- Mensagens do painel ----
  const acoes = {
    'co:ping': async () => ({ pagina: paginaAtual(), pronto: formularioPresente() && $(SEL.departamento).options.length > 1 }),
    'co:opcoes': async () => {
      if (!formularioPresente()) throw erro('Abra Listagem de Obrigações > Criar obrigação.');
      await esperar(() => $(SEL.departamento).options.length > 1, 8000);
      return {
        departamentos: [...$(SEL.departamento).options].slice(1).map((o) => limpar(o.text)).filter(Boolean),
        tipos: [...selectTipo().options].map((o) => limpar(o.text)).filter(Boolean),
      };
    },
    'co:sugestoes': async ({ termo }) => {
      const textos = await buscarSugestoes(termo);
      const el = $(SEL.empresa);
      digitarBusca(el, '');
      el.blur();
      return { textos };
    },
    'co:preencher': async (d) => preencher(d),
    'co:ler': async () => ({ campos: lerCampos() }),
    'co:aprovar': async (d) => { await abrirBarra(d); return { aberto: true }; },
    'co:fecharBarra': async () => { fecharBarra(); return { fechado: true }; },
    'co:enviar': async () => enviar(),
  };

  chrome.runtime.onMessage.addListener((msg, sender, responder) => {
    if (sender.id !== chrome.runtime.id || !msg || !acoes[msg.tipo]) return false;
    acoes[msg.tipo](msg.dados || {})
      .then((r) => responder({ ok: true, ...r }))
      .catch((e) => responder({ ok: false, erro: e.amigavel ? e.message : 'Erro inesperado na página do Contador Online.' }));
    return true; // resposta assíncrona
  });
})();
