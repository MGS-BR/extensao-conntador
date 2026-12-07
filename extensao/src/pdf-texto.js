// Extrai o texto de um PDF com pdf.js. Recebe a biblioteca já carregada para
// funcionar tanto no painel da extensão quanto nos testes em Node.

const MAX_PAGINAS = 5; // guias têm 1 página; evita travar com PDFs enormes

export async function extrairTexto(pdfjs, bytes) {
  const tarefa = pdfjs.getDocument({
    data: bytes,
    isEvalSupported: false,      // não executa código gerado pelo PDF
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
  });
  const doc = await tarefa.promise;
  try {
    const partes = [];
    const total = Math.min(doc.numPages, MAX_PAGINAS);
    for (let p = 1; p <= total; p++) {
      const pagina = await doc.getPage(p);
      const conteudo = await pagina.getTextContent();
      partes.push(conteudo.items.map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : '')).join(' '));
      pagina.cleanup();
    }
    return partes.join('\n');
  } finally {
    await doc.destroy();
  }
}
