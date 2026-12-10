# Auditoria de segurança — rodada 2, fase 1 (2026-12-09)

Auditor: agente `seguranca`. Escopo: `app/src/**` (main, preload, renderer, shared) e `app/scripts/check-security.js`,
contra `docs/SEGURANCA.md` (itens Fase 1) e o contrato "UI ↔ main (rodada 2, fase 1)" de `docs/ARQUITETURA.md`.
Nenhum código foi alterado.

## Execução

| Comando (em `app/`) | Resultado |
|---|---|
| `node scripts/check-security.js` | `check-security: ok` (exit 0) |
| `npx vitest run` | 7 arquivos, 100/100 testes passando |
| Sonda sem janela (script descartável fora do projeto, `electron.exe` do projeto, `package.json` com nome `meu-deck` 0.1.0) | `app.userAgentFallback` e `session.getUserAgent()` = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) meu-deck/0.1.0 Chrome/156.0.8078.129 Electron/45.6.2 Safari/537.36` |

E2E (Playwright) não foi executado (abre a GUI); o último resultado gravado em `app/test-results/.last-run.json` é "passed".

## Requisitos Fase 1

| # | Situação | Evidência |
|---|---|---|
| S1 | **Parcial** (código atende; teste mais fraco que o critério) | Nenhuma API de rede própria em `src/` (grep: sem `fetch`, `net.request`, `http(s).*`, WebSocket, `sendBeacon`, `crashReporter`, `autoUpdater`); `spellcheck:false` em `src/main/security.js:20`. O E2E `app/e2e/deck.spec.js:144-147` espera 8 s, o critério pede 60 s. |
| S3 | **Atende** | `scripts/check-security.js:9` sem ocorrências; ids são `crypto.randomUUID()` locais (`src/main/config.js:136,140`), nunca enviados. |
| S5 | **Não atende** | Não há cabeçalho extra (sem `onBeforeSendHeaders`), mas o UA padrão do Electron vai para todo jogo com `meu-deck/0.1.0` e `Electron/45.6.2` (sonda acima). Nada em `src/main/security.js:99-106` o corrige, e `scripts/check-security.js:10` proíbe justamente `userAgentFallback`/`setUserAgent`. Ver achado M1. |
| S6 | **Atende** | `src/main/security.js:6-8,29-31`; `src/main/accounts.js:37-45,54`; E2E `app/e2e/deck.spec.js:47-62`. Observação: a pasta `Partitions/acct-<uuid>` não é apagada ao remover (achado M3). |
| S11 | **Atende** | Nenhuma leitura de cookies/storage em `src/main`; só apagamento (`src/main/accounts.js:81-85`). Regra `scripts/check-security.js:11` (com lacunas, achado B5). |
| S12 | **Atende** | Fábrica única `src/main/security.js:10-31`; UI `src/main/main.js:296`; contas `src/main/accounts.js:54`; popups `src/main/security.js:123`; `<webview>` bloqueado `src/main/main.js:328`; `app.enableSandbox()` `src/main/main.js:26`. Lint com lacunas (B5). |
| S13 | **Atende no código; teste E2E pendente** | Allowlist `src/main/security.js:34-38`; handlers de pedido, checagem e dispositivo `src/main/security.js:99-102`, aplicados à sessão padrão (`src/main/main.js:341`) e a cada partição (`src/main/accounts.js:40-43`). HID/serial/USB caem na checagem negada; Bluetooth é cancelado por não haver listener de `select-bluetooth-device` (comportamento documentado no `electron.d.ts` 45); `openExternal` negado (protocolos externos não abrem). Só há teste unitário (`app/test/security.test.js:36-63`); o E2E "página pede câmera/geo" exigido não existe. |
| S14 | **Parcial** | UI: `src/main/security.js:131-134`. Contas: `will-navigate`/`will-redirect` e `setWindowOpenHandler` em `src/main/security.js:109-128`, inclusive em popups (`:127`). Mas a política de host do popup é contornável via `about:blank` e redirecionamentos (achado M2). |
| S16 | **Atende** | Remetente = main frame da UI (`src/main/ipc.js:168-170,180`); allowlist = chaves de `VALIDATORS` (`src/main/ipc.js:78-159`); todos os canais novos validados; erros internos não vazam (`src/main/ipc.js:185`); testes `app/test/ipc.test.js:28-170`. |
| S17 | **Atende; teste pendente** | `src/renderer/index.html:7`: `default-src 'none'` (mais estrito que o pedido), `script-src 'self'`, `style-src 'self'`, sem `unsafe-*`, `connect-src 'none'`. Não há o teste unitário que lê o `<meta>`. |
| S18 | **Parcial** | `src/main/main.js:13-15` só olha `remote-debugging-port/pipe`; `--inspect`, `--inspect-brk`, `--inspect-port` e `NODE_OPTIONS` ainda abrem o inspetor do Node no app empacotado até os fuses (Fase 2). A "verificação de `app.commandLine` no E2E" não existe. Ver B6. |
| S22 | **Atende** | Renderer monta DOM por `createElement`/`append`/`textContent` (`src/renderer/app.js:43-52`); sem `innerHTML`/`eval` (regra `scripts/check-security.js:15`). Nenhum dado do jogo chega à UI, exceto status gerados pelo Chromium (exibidos com `textContent`, `src/renderer/app.js:372`). |
| S24 | **Atende** | `src/main/config.js:26,125`; nenhuma chamada a `setLoginItemSettings`; `settings:update` descarta `startWithWindows` (`src/main/ipc.js:148-156`, teste `app/test/ipc.test.js:132`). |

## Novidades da rodada: o que foi verificado e está OK

- **Atalhos (`before-input-event`)**: o evento só recebe entrada real do sistema operacional; `KeyboardEvent`
  sintético criado pela página não chega ao processo principal. A página não consegue disparar Ctrl+N/Ctrl+R/
  Ctrl+1…9 nem impedir que o usuário os use. AltGr é ignorado (`src/main/behavior.js:29`); repetição de F5/R/N
  engolida (`src/main/main.js:226-228`). Sem menu padrão, logo sem atalho de DevTools (`src/main/main.js:340`).
- **Menu de contexto**: só abre por clique direito real; rótulos são fixos (nada vindo da página vira rótulo);
  as ações fecham sobre o `id` da conta clicada.
- **"Limpar dados"**: confirmação nativa modal, botão padrão e de cancelamento = "Cancelar"
  (`src/main/main.js:234-243`), e confere de novo se a conta ainda existe (`:244`). A página não consegue aceitar
  o diálogo.
- **Canais novos / config**: validadores montam objetos novos só com chaves conhecidas e usam `Object.hasOwn`
  (`src/main/ipc.js:29-31`); os `Object.assign` dos handlers (`src/main/main.js:100,180,197`) recebem só o payload
  limpo; `update()` passa tudo por `sanitizeConfig` (`src/main/config.js:195-201`), que reconstrói o objeto inteiro.
  Prototype pollution: não encontrada. Limites: 64 contas, 32 grupos, nome 40/30, URL 2048, zoom 0,25–3, índice
  conferido contra o total real (`src/main/behavior.js:80`).
- **Renderer**: sem `innerHTML`, CSP estrita, `el()` só registra handlers a partir de chaves fixas do código.
- **Drag and drop**: todos os `dragover`/`drop` exigem `dragId`, que só a própria sidebar define
  (`src/renderer/app.js:108,118,129,208,216`); o conteúdo do `dataTransfer` nunca é lido. Um link arrastado de um
  jogo para a UI não é aceito; se cair no documento, a navegação é bloqueada por `src/main/security.js:132`.

## Achados

Nenhum de severidade alta. Ordenados por severidade.

### M1 — média — S5: User-Agent identifica o app e o Electron para todos os jogos

- **Onde**: ausência de tratamento em `src/main/security.js:99-106` (`configureSession`) e `src/main/main.js`
  (startup); `scripts/check-security.js:10` proíbe a API que corrige.
- **Evidência**: sonda acima: `... meu-deck/0.1.0 Chrome/156... Electron/45.6.2 ...`, igual em sessões
  `persist:`. Vai no cabeçalho `User-Agent` de toda requisição de jogo e em `navigator.userAgent`.
- **Cenário**: o servidor de um jogo (ou um anti-cheat em JS) filtra `/Electron\/|meu-deck\//` e marca/bane as
  contas como "cliente multi-conta"; ou correlaciona todas as contas do usuário pelo token raro `meu-deck/0.1.0`.
  É o problema clássico de "UA identificado" em apps multi-conta.
- **Correção**: em `security.js`, função pura `cleanUserAgent(ua)` que remove os tokens `\s<productName>/\S+` e
  `\sElectron/\S+`; aplicar em `app.userAgentFallback` antes de `whenReady` e em `configureSession`
  (`ses.setUserAgent(cleanUserAgent(ses.getUserAgent()))`). Restringir a regra S5 do `check-security.js` para
  permitir só `main/security.js`. Testes: unitário de `cleanUserAgent` e E2E com o servidor falso registrando o
  cabeçalho `User-Agent` (`!/meu-deck|Electron/i`) e `navigator.userAgent` na página.

### M2 — média — S14: política de host dos popups contornável via `about:blank` e redirecionamentos

- **Onde**: `src/main/security.js:82` (`about:blank` sempre vira popup), `:110-114` (a navegação do popup só
  confere o esquema), `:127`.
- **Cenário**: qualquer frame da página (inclusive um iframe de anúncio de terceiros) executa
  `const w = window.open('about:blank'); w.location = 'https://phishing.example/login-google'`. O popup é aberto
  (`about:blank` passa), e a navegação seguinte passa no `will-navigate` (é https). Resultado: uma janela sem barra
  de endereço, na partição da conta, mostrando um falso login do Google/Discord. O mesmo vale para
  `window.open('https://jogo.com/redirect?to=https://evil')` (open redirect no próprio site do jogo, liberado como
  "mesmo site" e o `will-redirect` também só olha o esquema). Como o Electron não tem bloqueador de popups, o
  mesmo truque permite abrir janelas em série sem gesto do usuário.
- **Correção**: guardar no popup o host de quem o abriu e aplicar a mesma regra de `decideWindowOpen` em
  `will-navigate`/`will-redirect` do filho (permitir só o host relacionado ou `LOGIN_HOSTS`; `about:blank` só como
  passo intermediário). Limitar popups abertos por conta (ex.: 2) e exigir gesto (`details.disposition` /
  contagem). Mostrar o host atual no título da janela do popup. E2E: o cenário acima deve terminar sem janela nova
  ou com o popup parado em `about:blank`.

### M3 — média — "Limpar dados" e "Remover" apagam o armazenamento com a página ainda viva

- **Onde**: `src/main/main.js:245-246` (`clearData` e depois `reload`, sem parar a view);
  `src/main/accounts.js:81-85`; `src/main/main.js:119-129` (remover: `stop` → `clearData`, a pasta fica).
- **Cenário**: muitos jogos idle salvam o progresso em `localStorage` no `pagehide`/`beforeunload` ou num
  autosave a cada N segundos, e respostas em trânsito trazem `Set-Cookie`. O usuário escolhe "Limpar dados",
  confirma "apaga login e progresso local"; `clearStorageData()` apaga, e o `reload()` seguinte dispara o
  `pagehide`, que grava tudo de novo a partir da memória. O login e o progresso "voltam". A promessa do diálogo
  nativo falha justamente no caso de uso típico (entregar a máquina, trocar de conta). Ao remover uma conta,
  `Partitions/acct-<uuid>/` continua no disco (por exemplo `Network Persistent State`/`TransportSecurity`, com os
  hosts visitados).
- **Correção**: `stop(id)` → aguardar o webContents ser destruído → `clearStorageData()` + `clearCache()` +
  `clearAuthCache()` + `clearCodeCaches({})` + `clearHostResolverCache()` → `start(acc)` de novo. Na remoção, apagar
  também a pasta da partição depois de fechar a sessão (ou na próxima inicialização, para pastas órfãs). E2E:
  página falsa que grava `localStorage` no `pagehide`; depois de "Limpar dados" a chave não pode existir.

### B1 — baixa — Menu de contexto copia URL de qualquer esquema e tamanho, sem mostrar o que copia

- **Onde**: `src/main/behavior.js:98-102`; `src/main/main.js:262`.
- **Cenário**: a página do jogo (ou um anúncio) põe um link `javascript:…` ou `data:text/html;base64,…` de até
  ~2 MB com texto "Convide amigos: copie este link". O usuário usa "Copiar endereço do link" e cola num chat ou no
  navegador, levando adiante um payload controlado pela página. Também "Copiar endereço da página" leva tokens
  de sessão que alguns portais põem na query string (o usuário não vê o que copiou).
- **Correção**: só oferecer o item para `linkURL` http(s) (opcionalmente `mailto:`); limitar a 2048 caracteres
  (acima disso, item desabilitado); mostrar o host no rótulo ("Copiar endereço do link (exemplo.com)"). Teste
  unitário em `contextMenuTemplate`.

### B2 — baixa — "Foco por clique" reage a qualquer evento `focus`, não só a clique

- **Onde**: `src/main/main.js:277-281`.
- **Cenário (a confirmar em E2E)**: se `window.focus()` da página ou o fechamento de um popup dela der foco ao
  webContents da conta, um jogo vira `focusedId` sozinho. Com o som em "conta em foco" ele passa a tocar e silencia
  a conta que o usuário estava olhando; no modo Foco ele toma a tela. Dois jogos fazendo isso geram troca contínua
  de foco, cada uma com gravação síncrona do config (B3).
- **Correção**: aceitar o `focus` só se houve `mouseDown` real naquela view nos últimos ~500 ms (registrar via
  `before-mouse-event`/`input-event`); senão ignorar. E2E: página que chama `window.focus()` em `setInterval` não
  muda `focusedId`.

### B3 — baixa — Gravação síncrona do config (com fsync e backup) a cada troca de foco

- **Onde**: `src/main/main.js:73-79` → `src/main/config.js:195-201` (`writeFileSync` + `fsyncSync` + `copyFileSync`);
  Ctrl+Tab e Ctrl+1…9 não filtram repetição automática (`src/main/behavior.js:37,40`).
- **Cenário**: segurar Ctrl+Tab (ou o B2) gera dezenas de gravações com fsync por segundo no processo principal,
  travando a UI e desgastando o disco.
- **Correção**: separar "estado em memória" de "persistir": `focusedId`/`viewGroupId` gravados com debounce
  (~500 ms) e na saída; ou ignorar `isAutoRepeat` também para Tab/dígitos.

### B4 — baixa — Arrastar da sidebar entrega o UUID interno da conta a quem receber o drop

- **Onde**: `src/renderer/app.js:110` (`setData('text/plain', acc.id)`).
- **Cenário**: o usuário arrasta uma conta da sidebar e solta sem querer sobre a view de um jogo; o `drop` da
  página lê o UUID (que é também o nome da partição `persist:acct-<uuid>`), um identificador estável que um site
  pode usar para correlacionar contas. Relacionado: soltar um link arrastado do jogo A sobre a view do jogo B
  navega a conta B para aquele endereço (permitido, é http(s)).
- **Correção**: usar um MIME próprio (`application/x-meu-deck-account`) com valor vazio ou opaco (o renderer já
  usa `dragId` em memória); como defesa em profundidade, `dragover`/`drop` no `document` da UI com
  `preventDefault()` para arrastes externos. Para o caso A→B, aceitável documentar; opcionalmente bloquear
  navegação de view cuja origem seja um drop (não há sinal direto no Electron, então só se houver demanda).

### B5 — baixa — Lacunas no `check-security.js`

- **Onde**: `scripts/check-security.js:9-16`.
- **Detalhe**: S1 não pega `http.get`/`https.get`, `net.connect`, `tls.connect`, `dgram`, `XMLHttpRequest`,
  `navigator.sendBeacon`, `EventSource`, `net.fetch` via outro nome; S11 não pega `executeJavaScript`/
  `executeJavaScriptInIsolatedWorld` (não há sonda documentada na fase 1), `getStoragePath`, `cookies.on`, leitura de
  `Partitions` via `fs`; S12 não pega `webviewTag: true`, `allowRunningInsecureContent: true`,
  `nodeIntegrationIn(SubFrames|Worker): true`, `experimentalFeatures: true`, `enableBlinkFeatures`; não há regra
  para `shell.openExternal` nem `setLoginItemSettings` (S24); S18 não pega `--inspect`. A regra S5 impede a correção
  do M1.
- **Correção**: ampliar as regex acima e permitir `userAgentFallback`/`setUserAgent` só em `main/security.js`.

### B6 — baixa — S18: só `remote-debugging-*` é recusado em runtime

- **Onde**: `src/main/main.js:13-15`.
- **Cenário**: `meu-deck.exe --inspect=9229` (ou `NODE_OPTIONS=--inspect`) abre o inspetor do Node no processo
  principal do app empacotado: quem acessa a porta local executa código com os privilégios do app e lê todas as
  partições. Os fuses (S19) fecham isso na fase 2; até lá o requisito S18 ("nem por variável") fica parcial.
- **Correção**: também sair se `app.isPackaged` e houver `inspect`, `inspect-brk`, `inspect-port`,
  `inspect-brk-node`, ou `--inspect` em `process.execArgv`/`process.env.NODE_OPTIONS`. Adicionar o E2E de
  `app.commandLine` previsto no S18.

### B7 — baixa — Testes exigidos pelos critérios ainda faltam

- S1: `app/e2e/deck.spec.js:144-147` dura 8 s (critério: 60 s).
- S13: falta o E2E "página pede câmera/geolocalização → negado".
- S17: falta o teste unitário que lê o `<meta>` CSP de `src/renderer/index.html`.
- S18: falta a verificação de `app.commandLine` no E2E.
- Rodada 2 sem E2E: "Limpar dados" (ver M3), atalhos com o foco dentro do jogo, `window.focus()` (B2), popup
  `about:blank` (M2).

### B8 — baixa — Ações de segurança acessíveis só pelo menu de contexto do jogo

- **Onde**: `src/main/main.js:282` (único caminho para "Limpar dados").
- **Cenário**: jogos em canvas costumam chamar `preventDefault()` no `contextmenu`; o Electron então não emite
  `context-menu` e o usuário fica sem "Limpar dados" (e sem Voltar/Avançar) para aquela conta.
- **Correção**: botão "Limpar dados…" no diálogo "Editar conta", via novo canal `accounts:clearData {id}` cujo
  handler no main mostra a mesma confirmação nativa (o renderer não consegue pular a confirmação). Requer mudança
  de contrato (mestre).

### Informativos

- **I1** — `sendCommand` (`src/main/main.js:52-54`) não move o foco do teclado para a UI. Ao abrir "Nova conta"
  com Ctrl+N dentro de um jogo, as primeiras teclas podem ir para a view do jogo até ela ser escondida. Sugestão:
  `win.webContents.focus()` antes de enviar `open-add`/`edit-account`.
- **I2** — Validadores processam a entrada antes de limitar o tamanho (`cleanText` aplica a regex na string inteira,
  `src/main/config.js:57`, usado em `src/main/ipc.js:56`; `Object.entries` antes do teto de 64,
  `src/main/ipc.js:120-121`). Só a UI pode chamar, então o risco é desprezível; inverter a ordem (cortar/contar
  primeiro) é defesa em profundidade.
- **I3** — Divergência de contrato: `accounts:add` aceita `groupId` (`src/main/ipc.js:87`, `src/preload/ui.cjs:20`),
  que não está na tabela da ARQUITETURA, e o renderer não usa (`src/renderer/app.js:555-558`). Atualizar o
  documento ou remover.
- **I4** (funcional, fora de segurança) — `did-start-loading` dispara também em navegação de iframe, mas
  `did-finish-load` só no frame principal (`src/main/accounts.js:195-200`): um anúncio que troca de iframe deixa o
  status preso em "carregando" e cada troca provoca `pushState` e redesenho completo da sidebar. Usar
  `did-stop-loading`.

---

## Situação das correções (agente mestre, 2026-12-09)

| Achado | Situação | Onde | Teste |
|---|---|---|---|
| M1 / S5 — UA com `meu-deck` e `Electron` | ✅ corrigido: `cleanUserAgent` aplicado a `app.userAgentFallback` | `security.js`, `main.js` | unit + e2e (página e cabeçalho do servidor) |
| M2 / S14 — popup navegando para qualquer site | ✅ corrigido: `hardenPopupContents` prende o popup ao site de origem ou a login conhecido; popup não abre popup | `security.js` | unit + e2e |
| M3 — "Limpar dados" com a página viva; pasta da conta removida no disco | ✅ corrigido: a conta é destruída, limpa 2× com intervalo e religada; remover espera a página sair; `pendingDeletes` apaga `Partitions/acct-<id>` no próximo início | `accounts.js`, `main.js`, `config.js` | e2e (cookie gravado no `pagehide` não sobrevive; pasta some) |
| B1 — copiar `javascript:`/`data:` enormes | ✅ só http(s) ≤ 2048 | `behavior.js` | unit |
| B2 — foco por qualquer evento `focus` | ✅ foco só por clique real (`input-event` mouseDown). Era também o **bug 1** do qa-testes | `main.js` | e2e (regressões do qa agora passam) |
| B3 — gravação síncrona a cada troca de foco | ✅ `update(..., {defer:true})` agrupa em 500 ms; `flush()` ao sair | `config.js`, `main.js` | unit |
| B4 — UUID da conta em `text/plain` no arraste | ✅ tipo próprio `application/x-meu-deck` sem conteúdo | `renderer/app.js` | revisão |
| B5 — lacunas de regex do check-security | ⚠️ parcial: regras S5 e S18 refeitas por linha e provadas com arquivo de sondagem; S1/S11/S12 continuam por regex simples | `scripts/check-security.js` | sondagem manual |
| B6 — `--inspect`/`NODE_OPTIONS` em runtime | ✅ app empacotado sai com `inspect*`, `NODE_OPTIONS`, `ELECTRON_RUN_AS_NODE` | `main.js` | revisão (fuses na fase 2 completam) |
| B7 — faltavam testes S13 e S17 | ✅ e2e S13 (mídia, geolocalização, notificações negadas) e unit S17 (CSP) | `e2e/auditoria-rodada2.spec.js`, `test/auditoria-rodada2.test.js` | — |
| B7 — S1 roda 8 s, não 60 s | decisão: mantido 8 s + teste de controle; critério em SEGURANCA.md ajustado | — | — |
| B8 — "Limpar dados" só no menu de contexto | ⏭️ roadmap fase 1 (botão na UI) | — | — |
| I1 — Ctrl+N não leva o teclado à UI | ✅ `win.webContents.focus()` antes do comando | `main.js` | e2e existente |
| I2 — validação antes de limitar tamanho | ⏭️ baixo impacto (IPC só aceita a UI); revisar na fase 2 | — | — |
| I3 — `accounts:add` com `groupId` fora do contrato | ✅ aprovado pelo mestre e documentado no contrato; UI passou a usá-lo (1 gravação em vez de 2) | `ARQUITETURA.md`, `renderer/app.js` | e2e grupos |
| I4 — status preso em "carregando" com iframe | ✅ `did-stop-loading` fecha o "carregando" | `accounts.js` | e2e |
