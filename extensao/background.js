// Service worker: só abre o painel lateral ao clicar no ícone da extensão.
// Todo o processamento fica no painel (que pode manter a pasta aberta e ler os PDFs).

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
