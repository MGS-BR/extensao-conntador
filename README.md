# Rotinas do Escritório – Contador Online (extensão do Chrome)

Envia guias em PDF (DAS, DARF/INSS da DCTFWeb e FGTS Digital) de uma pasta do computador para o
**Contador Online › Listagem de Obrigações › Criar obrigação**, lendo **vencimento** e **valor** direto do PDF.

## Como funciona

1. **Pasta**: o usuário escolhe a pasta uma vez. O Chrome pode pedir para confirmar o acesso depois de reiniciado.
2. **Nome dos arquivos**: o apelido do cliente é a **última palavra** do nome, separada por espaço:
   `PGDAS CELIA.pdf`, `FGTS 126.pdf`, `DAS MENSAL ROMERO.pdf`. Arquivos que não são PDF são ignorados.
3. **Dados do envio** (escolhidos no painel): departamento, tipo de obrigação, descrição, competência (MM/AAAA),
   usuário (manual, primeiro ou último da lista, ou pelo número no nome do arquivo) e aprovação (manual ou automática).
   - **Usuário pelo nome do arquivo**: a palavra antes do apelido é a posição do usuário na lista do site
     (`... NÚMERO APELIDO.pdf`). `PGDAS 2 ROMERO.pdf` escolhe o 2º usuário; `DAS 1 126.pdf`, o 1º. Aceita de 1 a 99
     (`03` vale 3). Sem número válido a guia fica em **Revisar**: no modo manual a pessoa escolhe o usuário na
     revisão; no automático ela não é enviada. Número maior que a lista do departamento vira **erro** e nada é enviado.
   A descrição aceita `{apelido}`, `{competencia}`, `{vencimento}`, `{tipo}` e `{arquivo}`.
4. **Analisar arquivos**: lê cada PDF e procura cada apelido no próprio Contador Online.
   - **Não será enviado**: nome fora do padrão, apelido inexistente ou repetido em duas empresas, CNPJ/CPF da guia de
     outra empresa, PDF ilegível ou maior que 10 MB.
   - **Revisar**: vencimento ou valor não encontrado, valores divergentes dentro do PDF, competência da guia diferente
     da informada, modelo da guia diferente do tipo escolhido, arquivo já enviado antes.
   - **Avisos**: guia vencida ou vencendo em até 3 dias.
5. **Envio**: para cada guia a extensão abre um formulário limpo, preenche, anexa o PDF e:
   - **Aprovação manual**: mostra uma barra no rodapé do site e no painel (**OK, enviar**, **Pular**, **Parar**).
     A barra do site pode ser **arrastada** pela faixa azul do topo (mouse ou toque) ou movida com as setas do
     teclado depois de clicar na faixa (Shift + seta anda mais). Ela nunca sai da janela, nem quando a janela
     diminui. A posição fica salva para as próximas guias; **duplo clique** na faixa (ou Home) volta ao rodapé.
   - **Aprovação automática**: só envia guias sem nenhuma pendência; pede uma confirmação única antes de começar.
     Exige o usuário preenchido pela extensão (primeiro, último ou pelo número no nome do arquivo).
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
npm test                 # testes unitários (leitura das guias reais, regras, relatório)
npm run test:e2e         # Chrome com janela + extensão + site SIMULADO, sem acesso à internet
npm run test:e2e:linux   # o mesmo, em Linux sem tela (usa xvfb-run)
```

O teste ponta a ponta bloqueia toda saída de rede: o domínio do Contador Online é respondido por
`tests/mock-site/obrigacoes.html`, que reproduz os comportamentos observados no site real (dez/2026):
lista de empresas que chega depois do formulário, campo vazio que lista todas as empresas, lista de usuários
recarregada, datas gravadas só no evento `focusout`, confirmação "Sim/Não" e alerta de sucesso.
Ele roda com o **foco fora da página do site** (como quando o painel lateral está em uso), porque é assim
que os problemas de foco aparecem. Precisa de Chrome com janela: o Chrome comum não carrega extensão por
linha de comando, então use Chrome for Testing/Chromium e informe o caminho em `CHROME_PATH` se necessário.
Capturas de tela e o CSV gerado ficam em `tests/saida/`.

### Comportamentos do site que a extensão trata

- **Foco**: durante o uso o foco fica no painel lateral, e aí `focus()`/`blur()` não disparam eventos na
  página. O site só grava as datas no `focusout`, então a extensão dispara entrada e saída de cada campo
  explicitamente e, antes de confirmar, reconfirma descrição, datas e valor com o que está na tela (inclusive
  correções feitas à mão). Se o site ainda acusar data vazia, a extensão reconfirma e tenta uma segunda vez.
- **Empresas**: o apelido é digitado com um espaço no fim ("ROMERO ", "136 "), o que reduz a lista do site
  ("12" lista 8 empresas, "12 " lista 2). A lista chega ~0,7 s depois do formulário, então a busca é repetida
  até ela carregar; só vale a lista desenhada depois da digitação e cujas sugestões contêm o apelido. A escolha
  final exige apelido **idêntico** ("51 " lista 151 e 51 → escolhe 51; "12 " lista 112 e 212 → não encontrado).
- **Usuários**: a lista é recarregada logo após escolher o departamento; a escolha é feita depois que ela estabiliza.
  Por isso o "número maior que a lista" só é acusado com a lista estável (no teste, o 4º usuário só existe na
  segunda carga). A conferência mostra o número pedido; o nome do usuário aparece depois do preenchimento e no relatório.

## Limitações conhecidas

- Depende da estrutura atual da tela do Contador Online (`#obrig0`, `#departamento0`, `#file0`, `#btnConfirmar`...).
  Se a Contmatic mudar a tela, a análise/envio retornam erro claro e nada é enviado pela metade.
- O painel lateral precisa ficar aberto durante o envio.
- PDFs digitalizados como imagem não têm texto: vencimento/valor precisam ser digitados na aprovação manual.
- Ao enviar, o site manda e-mail de inclusão para os endereços marcados do cliente (comportamento do próprio site).

Licença do pdf.js: `extensao/lib/LICENSE-pdfjs.txt` (Apache 2.0).
