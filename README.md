# Rotinas do Escritório – Contador Online (extensão do Chrome)

Envia guias em PDF (DAS, DARF/INSS da DCTFWeb e FGTS Digital) de uma pasta do computador para o
**Contador Online › Listagem de Obrigações › Criar obrigação**, lendo **vencimento** e **valor** direto do PDF.

## Como funciona

1. **Pasta**: o usuário escolhe a pasta uma vez. O Chrome pode pedir para confirmar o acesso depois de reiniciado.
2. **Nome dos arquivos**: o apelido do cliente é a **última palavra** do nome, separada por espaço:
   `PGDAS CELIA.pdf`, `FGTS 126.pdf`, `DAS MENSAL ROMERO.pdf`. Arquivos que não são PDF são ignorados.
3. **Dados do envio** (escolhidos no painel): departamento, tipo de obrigação, descrição, competência (MM/AAAA),
   usuário (manual, primeiro ou último da lista) e aprovação (manual ou automática).
   A descrição aceita `{apelido}`, `{competencia}`, `{vencimento}`, `{tipo}` e `{arquivo}`.
4. **Analisar arquivos**: lê cada PDF e procura cada apelido no próprio Contador Online.
   - **Não será enviado**: nome fora do padrão, apelido inexistente ou repetido em duas empresas, CNPJ/CPF da guia de
     outra empresa, PDF ilegível ou maior que 10 MB.
   - **Revisar**: vencimento ou valor não encontrado, valores divergentes dentro do PDF, competência da guia diferente
     da informada, modelo da guia diferente do tipo escolhido, arquivo já enviado antes.
   - **Avisos**: guia vencida ou vencendo em até 3 dias.
5. **Envio**: para cada guia a extensão abre um formulário limpo, preenche, anexa o PDF e:
   - **Aprovação manual**: mostra uma barra no rodapé do site e no painel (**OK, enviar**, **Pular**, **Parar**).
   - **Aprovação automática**: só envia guias sem nenhuma pendência; pede uma confirmação única antes de começar.
     Exige o usuário preenchido pela extensão (primeiro ou último).
   - Responde "Sim" à confirmação do site e lê o alerta "Arquivo enviado com sucesso".
   - Para sozinha depois de 3 falhas seguidas.
6. **Relatório**: abre ao final (e fica em "Relatórios anteriores", os 30 mais recentes) com totais, valores enviados e
   não enviados, pontos de atenção, resumo por tipo de guia e por empresa, detalhe de cada guia, exportação CSV e impressão/PDF.

## Instalação (modo desenvolvedor)

1. Abra `chrome://extensions` e ligue **Modo do desenvolvedor**.
2. **Carregar sem compactação** → escolha a pasta `extensao/`.
3. Fixe o ícone e clique nele para abrir o painel lateral.
4. Abra o Contador Online, faça login e clique em **Atualizar listas do site** no painel.

Para atualizar depois de trocar os arquivos: `chrome://extensions` → botão de recarregar da extensão, e recarregue (F5)
a aba do Contador Online.

## Segurança e privacidade

- Permissões mínimas: `storage`, `sidePanel` e acesso só a `https://app.contadoronline.contmatic.com.br/*`.
- A extensão **não lê nem guarda senha**; o login é sempre feito pelo usuário.
- Leitura da pasta somente leitura (`mode: 'read'`); nenhum arquivo é alterado ou apagado.
- PDFs lidos localmente com pdf.js (`isEvalSupported: false`); nada é enviado a outro servidor.
- Mensagens entre painel e página aceitas só da própria extensão; a barra no site usa Shadow DOM fechado.
- Texto vindo de arquivos/site é exibido só com `textContent` (sem `innerHTML`); CSP restrita nas páginas da extensão.
- CSV com proteção contra injeção de fórmulas.
- Histórico de envios e relatórios (nomes de arquivo, empresas, CNPJ, valores) ficam só no `chrome.storage.local`
  deste computador.
- Empresa escolhida apenas por **apelido idêntico**; nunca por aproximação.

## Desenvolvimento e testes

```bash
npm install
npm test           # testes unitários (leitura das guias reais, regras, relatório)
npm run test:e2e   # Chrome real + extensão + site SIMULADO (tests/mock-site), sem acesso à internet
```

O teste ponta a ponta bloqueia toda saída de rede: o domínio do Contador Online é respondido por
`tests/mock-site/obrigacoes.html`, que reproduz os seletores e comportamentos observados no site real (dez/2026).
Capturas de tela e o CSV gerado ficam em `tests/saida/`.

## Limitações conhecidas

- Depende da estrutura atual da tela do Contador Online (`#obrig0`, `#departamento0`, `#file0`, `#btnConfirmar`...).
  Se a Contmatic mudar a tela, a análise/envio retornam erro claro e nada é enviado pela metade.
- O painel lateral precisa ficar aberto durante o envio.
- PDFs digitalizados como imagem não têm texto: vencimento/valor precisam ser digitados na aprovação manual.
- Ao enviar, o site manda e-mail de inclusão para os endereços marcados do cliente (comportamento do próprio site).

Licença do pdf.js: `extensao/lib/LICENSE-pdfjs.txt` (Apache 2.0).
