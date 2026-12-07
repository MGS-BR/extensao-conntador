// Persistência da extensão.
// - Referência da pasta: IndexedDB (único lugar onde o Chrome permite guardar FileSystemDirectoryHandle).
// - Configurações, histórico de envios e relatórios: chrome.storage.local (fica só neste computador).

const DB = 'rotinas-co';
const STORE = 'handles';
const MAX_RELATORIOS = 30;
const MAX_HISTORICO = 5000;

function abrirDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb(modo, fn) {
  const db = await abrirDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, modo);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const salvarPasta = (handle) => idb('readwrite', (s) => s.put(handle, 'pasta'));
export const lerPasta = () => idb('readonly', (s) => s.get('pasta'));
export const esquecerPasta = () => idb('readwrite', (s) => s.delete('pasta'));

export async function lerConfig() {
  const { config } = await chrome.storage.local.get('config');
  return config ?? null;
}
export const salvarConfig = (config) => chrome.storage.local.set({ config });

export async function lerListasSite() {
  const { listasSite } = await chrome.storage.local.get('listasSite');
  return listasSite ?? null;
}
export const salvarListasSite = (listasSite) => chrome.storage.local.set({ listasSite: { ...listasSite, atualizadoEm: Date.now() } });

/** Histórico de arquivos enviados com sucesso: { chave: isoData } */
export async function lerHistorico() {
  const { historico } = await chrome.storage.local.get('historico');
  return historico ?? {};
}
export async function registrarEnvio(chave) {
  const historico = await lerHistorico();
  historico[chave] = new Date().toISOString();
  const chaves = Object.keys(historico);
  if (chaves.length > MAX_HISTORICO) {
    chaves.sort((a, b) => historico[a].localeCompare(historico[b]));
    for (const c of chaves.slice(0, chaves.length - MAX_HISTORICO)) delete historico[c];
  }
  await chrome.storage.local.set({ historico });
}

export async function salvarRelatorio(relatorio) {
  const { relatorios = [] } = await chrome.storage.local.get('relatorios');
  const lista = [relatorio, ...relatorios.filter((r) => r.id !== relatorio.id)].slice(0, MAX_RELATORIOS);
  await chrome.storage.local.set({ relatorios: lista });
}
export async function lerRelatorios() {
  const { relatorios = [] } = await chrome.storage.local.get('relatorios');
  return relatorios;
}
