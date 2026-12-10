# Arquitetura do IdleStack

Projeto original, escrito do zero. Nenhum código, texto ou arte de terceiros.

## Visão geral

```
BaseWindow principal
 ├─ WebContentsView "ui"        → renderer próprio (src/renderer), preload src/preload/ui.cjs  (window.deck.*)
 ├─ WebContentsView conta A     → partition persist:acct-<uuidA>, SEM preload, sandbox
 ├─ WebContentsView conta B     → partition persist:acct-<uuidB>
 └─ ...
BaseWindow "estacionamento"     → fora da tela, não focável; recebe as contas quando a principal minimiza ou esconde (fase 2)
Tray                            → ícone próprio, menu de contas/som/sair (fase 2)
```

- **Main** (`app/src/main`): dono do estado. Módulos pequenos e testáveis:
  - `config/` — schema, defaults, validação (`sanitize`) e gravação atômica (tmp + fsync + rename + backup).
  - `accounts/` — `AccountManager`: cria/destrói views, aplica layout, recuperação (did-fail-load com backoff,
    render-process-gone com limite, unresponsive com timeout).
  - `security/` — fábrica única de `webPreferences`, `configureSession(partition)` (permissões, downloads,
    window-open, navegação), validação de IPC.
  - `ipc/` — dispatcher com allowlist de canais e validação de payload; só aceita a webContents da UI.
- **Preload da UI** (`app/src/preload/ui.cjs`): expõe `window.deck` com poucas funções via `contextBridge`.
- **Renderer** (`app/src/renderer`): HTML/CSS/JS puros (ES modules), sem framework na fase 1. Desenha a grade
  e envia os retângulos das células; o main só faz `setBounds`.
- **Views de jogo**: sem preload, sem ponte. Sondas futuras via `executeJavaScriptInIsolatedWorld`.

## Fluxo de layout

1. Renderer calcula a grade (CSS grid) e mede cada célula `[data-account-id]` com `getBoundingClientRect()`.
2. Envia `layout:set { [id]: {x,y,width,height} }` (debounce por `requestAnimationFrame`).
3. Main valida, aplica `view.setBounds()` e `setVisible()`; contas sem célula ficam invisíveis.

## Segundo plano (fase 2)

Objetivo: contas rodando com a janela minimizada ou fechada para a bandeja, sem o jogo parar.

**Medição** (Electron 45.6.2, página com `requestAnimationFrame` desenhando num canvas + `setInterval(100 ms)`, monitor
de 144 Hz; sonda e `e2e/segundo-plano.spec.js`):

| Situação | Só fase 1 (switches + `backgroundThrottling:false`) | Com estacionamento |
|---|---|---|
| Janela normal | rAF 144/s, setInterval 10/s | igual |
| Minimizada | **rAF ~1/s**, setInterval 10/s | rAF 144/s, setInterval 10/s |
| Escondida (bandeja) | rAF 144/s, setInterval 10/s | rAF 144/s, setInterval 10/s |
| `--hidden` (nunca mostrada) | n/d | rAF ~120–144/s, setInterval 10/s |

Conclusão: os switches seguram os timers, mas minimizar para o compositor e o rAF (o pokeidle.io desenha com rAF).
Não foi preciso gerador de quadros: na janela de estacionamento o Chromium segue desenhando sozinho.

**Estacionamento** (`AccountManager.park/unpark`, janela criada por `createParkWindow` no `main.js`):
- Ao `minimize`/`hide` da janela principal, as views das contas ligadas saem dela e vão para uma `BaseWindow` sem
  moldura, `focusable:false`, `skipTaskbar:true`, que ignora o mouse, do tamanho da área da janela principal,
  posicionada à direita do monitor mais à direita + 400 px (`offscreenPosition`) e mostrada com `showInactive()`.
  Lá toda conta ligada fica visível (as que estão fora do layout ocupam a janela inteira).
- Ao `restore`/`show`, voltam para a principal com o mesmo retângulo, visibilidade e zoom; a conta que tinha o
  teclado (ou foi pedida por atalho no meio) recebe o foco de novo; a janela de estacionamento é destruída.
- O webContents é o mesmo (não recarrega): medição de RAM, otimização, extensões e som seguem iguais. Conta ligada ou
  recriada (`full`) estacionada nasce direto na janela de estacionamento; layout que chega estacionado fica guardado.
- Rodada 5: a janela tem `fullscreenable:false` e é conferida (`parkCorrection`, folga de 50 px) a cada `move` dela e
  a cada `display-added`/`display-removed`/`display-metrics-changed` (mais uma vez 1 s depois): se cruzar alguma
  tela, volta para fora de todas (M1). Com as contas estacionadas, a sessão das contas recusa `fullscreen`
  (`configureSession(..., { denyNow })`): a tela cheia de um jogo traria a janela principal minimizada de volta (I-a).
  Também não abrem popups estacionadas (ver S14/M2).

**Bandeja** (`Tray`, ícone próprio `src/assets/tray.png`/`tray@2x.png` desenhado por `src/main/icon.js` —
`npm run icons` regera): tooltip "IdleStack: N contas ligadas"; menu (modelo puro `trayMenuModel`):
Abrir IdleStack, cada conta com status (clique abre e foca a conta), Ligar todas (escalonado 1,5 s), Desligar todas,
Som (conta em foco/todas/nenhuma), Iniciar com o Windows, "Sair (as contas voltam ao abrir de novo)". Clique no ícone
mostra/esconde a janela. As ações da bandeja passam por `validate('settings:update', …)` como o IPC (I-c).

**Fechar no X** (`config.closeBehavior: 'ask'|'tray'|'quit'`, padrão `ask`): `decideClose`; `ask` abre diálogo nativo
"Continuar rodando na bandeja" / "Sair (as contas voltam ao abrir de novo)" / Cancelar com "Lembrar minha escolha"
(grava a escolha); o texto avisa que o PC não entra em suspensão enquanto houver conta ligada. Com a janela minimizada
ela é restaurada antes do diálogo (B3). Na 1ª vez de cada sessão que o X esconde a janela na bandeja, um balão da
bandeja avisa que o MultiDeck continua aberto com N contas (B1; no modo de teste só é contado). Com o app saindo
(`before-quit`, Sair da bandeja, `app.quit()`) o X sempre fecha. Opção também no diálogo ⚙ Configurações.
`CLOSE_BEHAVIORS` é congelado (I-b).

**Iniciar com o Windows** (`config.startWithWindows`, padrão false, S24): `app.setLoginItemSettings({openAtLogin,
args:['--hidden']})`, aplicado ao mudar e a cada início, **só fora de desenvolvimento** (`!DEV`; em desenvolvimento
registraria o `electron.exe`; o e2e confere o valor que seria aplicado). Ligar pela UI (`settings:update` de false para
true) pede confirmação nativa (`LOGIN_CONFIRM`); recusado, o IPC responde "início com o Windows não confirmado" e nada
muda (B4). O item da bandeja já é um gesto nativo e não pergunta. Com `--hidden` a janela não aparece e as contas sobem já
estacionadas; o 1º "Abrir" mostra a janela (maximizada, se era).

**Suspensão**: `powerSaveBlocker.start('prevent-app-suspension')` enquanto houver conta ligada (`PowerGuard`), parado
quando não há nenhuma e ao sair.

**Ciclo de vida** (B5 da auditoria da rodada 3): os inícios escalonados das contas são timers guardados e cancelados no
`closed` da janela e no `before-quit`; flag `quitting`; `AccountManager.close()` faz `start()` ignorar pedidos com o app
saindo ou a janela destruída. Rodada 5 (B2): o 1º `before-quit` com contas ligadas faz `preventDefault`, espera
`stopAll()` (no máximo 3 s) e chama `app.quit()` de novo; a página de cada conta fecha com
`close({ waitForBeforeUnload: true })`, então `beforeunload`/`pagehide` do jogo rodam e gravam (o "sair da página?" é
ignorado). `query-session-end`/`session-end` da janela (desligar/sair do Windows, que não emite `before-quit`) gravam o
config adiado (`store.flush()`).

**Desenvolvimento x app distribuído (M3 da rodada 5)**: `app.isPackaged` vem do nome do executável (renomear para
`electron.exe` o torna false), então não guarda nada sozinho. `DEV = isDevBuild({ release: RELEASE, isPackaged,
defaultApp: process.defaultApp })` (`src/main/build.js`) exige os três: `RELEASE === false` em
`src/main/build-flags.js` (o empacotamento roda `node scripts/build-flags.js release` antes de gerar o `app.asar`, e
`dev` depois), `isPackaged === false` e `process.defaultApp === true` (só `electron .`; o executável empacotado carrega o
`resources/app.asar` e nunca o define). Dependem de `DEV`: a recusa de depuração (S18, vale com `!DEV`), o modo quieto,
`MEU_DECK_USER_DATA`, o item de login real e os ganchos de teste. O `check-security` recusa `isPackaged`/`defaultApp`
fora da linha do `DEV` e de `build.js`, `MEU_DECK_USER_DATA` fora do bloco `if (DEV && …)`, e um `build-flags.js`
diferente do gerado.

Somente em desenvolvimento/e2e (`DEV`): `globalThis.__multideckBackground()` (estacionada, bloqueio de
suspensão, tooltip, conta que recebeu o teclado ao voltar, avisos da bandeja, posição da janela de estacionamento) e
`globalThis.__multideckLoginItem`, para os testes.

**Modo de teste e2e "quieto"** (`src/main/quiet.js`): com `DEV` **e** `MULTIDECK_E2E_HIDDEN=1` (todos os
specs usam `e2e/helpers/env.js`), a janela principal, os popups das contas e as janelas de extensão nascem fora de todas
as telas (`show:false` + posição além da janela de estacionamento) e aparecem com `showInactive()`: a suíte não aparece
nem rouba o foco de quem usa o PC. Minimizar/esconder continuam valendo; restaurar no e2e é `showInactive()`. No app
empacotado o modo nunca liga: `quietModeEnabled` exige `dev === true` (teste unitário, inclusive com o exe renomeado)
e o `check-security` exige que a variável só apareça na expressão de `quietModeEnabled`, que `enableQuietWindows` só
seja chamada uma vez, dentro de `if (QUIET_E2E)` no `main.js`, com `QUIET_E2E` vindo de `quietModeEnabled({ dev: DEV,
… })`. As checagens de bloco rodam sobre o código sem comentários e as exceções são linhas exatas (B5 da rodada 5;
`test/check-security.test.js` prova que um comentário não as satisfaz). Limite: sem janela ativa não há foco de
teclado do sistema, então a volta do teclado ao restaurar é conferida em teste unitário.

## Pausar tudo

Pedido do usuário: liberar o PC para jogar outra coisa sem fechar o MultiDeck. Lógica pura em `src/main/pause.js`
(`PauseController`, `resumeTargets`, `wantPowerBlock`) e `src/shared/pause-ui.js` (textos e botão); testes em
`test/pausa.test.js` e `e2e/pausa.spec.js`.

- **Onde**: botão "⏸ Pausar tudo" na barra (vira "▶ Retomar", `aria-pressed`; desabilitado sem conta ligada), item
  "Pausar tudo"/"Retomar" na bandeja (`action: 'toggle-pause'`) e atalho **Ctrl+Shift+P** (`matchShortcut` →
  `{ type: 'toggle-pause' }`, também com o foco dentro do jogo, repetição ignorada). IPC `app:pause` e `app:resume`
  (sem dados: `undefined`, `null` ou `{}`; qualquer outra coisa é recusada); `window.deck.pauseAll()` / `resumeAll()`.
  Ambos respondem depois de concluídos (a pausa, quando as páginas saíram).
- **Pausar**: cancela os inícios escalonados pendentes, para a amostragem (`ResourceMonitor.stop`, e com ela a
  otimização automática), fecha as janelas de páginas de extensão e chama `AccountManager.pause()`: cada conta viva é
  desligada pelo mesmo `teardown` do desligar (`close({ waitForBeforeUnload: true })`, o jogo grava no `pagehide`) e
  `start()` passa a recusar qualquer pedido (timer atrasado, recriação `full` ou limpeza de dados em andamento, conta
  nova, ligar pela UI/bandeja) até `resume()`. O `running` de cada conta **não muda** no config. Sem views vivas e com
  `paused`, o `PowerGuard` solta o `powerSaveBlocker` (`wantPowerBlock`).
- **Durante a pausa**: `state.paused === true` no snapshot (`state:get`/evento `state`) e `status` vazio. A grade
  segue mostrando as contas ligadas com "Pausada" e um aviso central "MultiDeck pausado — clique em Retomar" (com
  botão Retomar); RAM/CPU somem (nada é medido). `accounts:optimize`, `accounts:reload` e `extensions:open` respondem
  "MultiDeck pausado: clique em Retomar" (`PAUSED_ERROR`) e os botões 🧹, ↻, "Otimizar todas" e de extensão ficam
  desabilitados com dica. Ligar/desligar/editar/adicionar conta continua valendo para o config; a conta ligada fica
  pausada até retomar. Bandeja: tooltip "MultiDeck: pausado", contas ligadas como "pausada".
- **Retomar**: espera as páginas da pausa terminarem de sair (duas páginas na mesma partição podem recuar o save),
  libera `start()`, religa a amostragem e liga **as contas com `running: true` no config agora** (`resumeTargets`,
  escalonadas a cada 1,5 s como no início), na URL configurada. Posição/visibilidade vêm de `lastBounds`, zoom/ajuste
  e som do config, extensões entram antes de a página abrir (`prepare`), e a conta que tinha o teclado ao pausar recebe
  o foco de novo. Pausar de novo antes de a retomada começar cancela a retomada.
- **Não persiste**: a pausa só existe na memória do main; o config não ganha campo. Sair pausado e abrir de novo = tudo
  normal (as contas ligadas sobem como sempre).
- Somente em desenvolvimento: `__multideckBackground()` traz também `paused`, `sampling` e `trayMenu` (tooltip, item
  de pausa e rótulos das contas na bandeja).
- Limite conhecido: extensões já carregadas na sessão da conta continuam carregadas (o service worker MV3 adormece
  sozinho sem página); páginas de fundo persistentes de MV2 seguiriam vivas.

## Rodada 6 — alertas, janela lembrada, backup, limpar dados no Editar conta

Testes: `test/rodada6.test.js` (lógica pura) e `e2e/rodada6.spec.js` (modo quieto).

- **Alertas** (`src/main/alerts.js`, `AlertTracker`): a cada `pushState` o main observa o snapshot de status. Conta
  ligada que passa a `offline`/`crashed`/`frozen`/`gave-up` = queda; de volta a `ok` = "voltou" (só se a queda foi
  avisada); `loading` é neutro. Eventos esperam 3 s para agrupar (várias contas = um resumo "N contas precisam de
  atenção"; queda que volta nesse meio-tempo não avisa); no máximo 1 aviso por conta a cada 5 min (o que chega antes
  sai depois, se ainda valer). Pausa: nada observado, fila descartada. Aviso = `Notification` do Electron (local,
  `silent` salvo `alerts.sound`), clique = mesmo caminho do item da bandeja (mostra a janela e foca a conta).
  `app.setAppUserModelId('IdleStack')` no Windows (o instalador usa o mesmo appId). Bandeja: `trayMenuModel(..., { attention })` devolve `alert` e o
  tooltip "IdleStack: N precisam de atenção"; o ícone troca para a variante com ponto vermelho (`drawAlertLogo` em
  `icon.js`, gerada em memória). O ícone segue o estado mesmo com os alertas desligados (só as notificações param).
  Config `alerts: { enabled: true, sound: false }`, editável em ⚙ Configurações (`settings:update` com `alerts`
  completo). Correção junto: a página de erro do Chromium disparava `did-finish-load` e a conta sem conexão voltava a
  "online" na hora (`accounts.js`, `loadSeq`/`failedSeq`).
- **Janela lembrada** (`src/main/window-state.js`): `config.window = { x, y, width, height, maximized }` (x/y null =
  centralizar). Grava o retângulo normal (`getNormalBounds`) em `resize`/`move`/`maximize`/`unmaximize` (400 ms),
  nunca minimizada. Ao abrir, `restoreWindowBounds`: posição que não mostra ≥ 100×100 px e a barra de título numa
  área útil de alguma tela → centraliza na principal; tamanho limitado à área útil dela. No modo quieto a posição não
  é gravada.
- **Backup** (`src/main/backup.js`): ⚙ Configurações → "Exportar…"/"Importar…" → canais `settings:export` e
  `settings:import` (sem dados; diálogos de arquivo no main). Arquivo `{ format: 'multideck-backup', version: 1,
  settings, groups, accounts, extensions }`, contas sem id e referências por índice (S32). Importar (≤ 1 MB): lê,
  `planImport` **acrescenta** as contas com UUID novo (partição nova, login refeito), reaproveita grupo de mesmo nome,
  substitui layout/som/padrões/alertas, liga extensões já instaladas e lista as que faltam; tudo passa pelo
  `sanitizeConfig`; resumo e confirmação nativa (`importDialog`); contas ligadas importadas sobem escalonadas.
  `window.deck.exportSettings()` → `{ saved, accounts }`; `importSettings()` → `{ imported, accounts, skipped, groups,
  extensionsLinked, missing }`.
- **Limpar dados no Editar conta** (B8): botão "Limpar dados desta conta…" no diálogo (só ao editar) →
  `accounts:clearData { id }` → o mesmo `confirmClearData` do menu de contexto (confirmação nativa) → `{ cleared }`.
- Somente em desenvolvimento: `__multideckBackground()` traz `windowPlan` e `trayMenu.alert`;
  `globalThis.__multideckAlerts = { log(), tracker, click(i) }`.

## Dados

`userData` = `%APPDATA%\IdleStack` (pastas antigas `MultiDeck`/`meu-deck` são renomeadas na 1ª abertura, ver `src/main/migrate.js`). `config.json` (contas, grupos, layout, janela, alertas), `Partitions/acct-<uuid>/`.
Conta: `{ id, name, url, groupId, running, muted, zoom, color }`.

## Stack

- Electron (versão estável atual), Node 26. JavaScript ESM no main/renderer; preload em CommonJS (exigência do sandbox).
- Testes: Vitest (unidade, sem Electron), Playwright `_electron` (ponta a ponta, com páginas falsas em 127.0.0.1).
- Build/instalador (fase 2): electron-builder com fuses configurados; a lista exigida está em `scripts/fuses.js`
  (check-security confere o package.json; `dist.js` lê os fuses do `IdleStack.exe` empacotado e falha se divergirem).
- Rodada 8: `src/main/app-update.js` (aviso de versão nova, S34), `src/shared/origin.js` (endereço na célula e no
  título dos popups), `rejectedPackagedArgs` em `build.js` (linha de comando do app empacotado), `denyByDefault` em
  `security.js` (todo webContents nasce sem janelas/navegação para fora) e confirmação nativa de acesso perigoso em
  `extensions/manager.js` (`askDanger`).

## Contrato UI ↔ main (rodada 2, fase 1)

Fonte da verdade para dev-core (dono de `src/main/**`, `src/preload/**`, `test/**`) e dev-ui (dono de
`src/renderer/**`, `src/shared/**`). Ninguém edita arquivos do outro; mudança de contrato passa pelo mestre.

### Estado (`state:get` e evento `state`)

```js
{
  config: {
    version: 1,
    layout: 'grid' | 'focus',
    gridColumns: 0..8,              // 0 = automático
    focusedId: string | null,
    viewGroupId: string | null,     // NOVO: grupo exibido na grade (null = todos)
    audioMode: 'focused' | 'all' | 'none', // NOVO: padrão 'focused'
    startWithWindows: false,        // fase 2: settings:update aceita (bool)
    closeBehavior: 'ask' | 'tray' | 'quit', // fase 2: fechar no X; settings:update aceita
    window: { x, y, width, height, maximized }, // rodada 6: x/y (null = centralizar)
    alerts: { enabled, sound },     // rodada 6: settings:update aceita (os dois booleanos)
    groups: [ { id, name, collapsed } ],    // NOVO: até 32; id UUID; name ≤ 30
    accounts: [ { id, name, url, groupId /* NOVO: string|null */, running, muted, fit, zoom, color } ],
  },
  status: { [accountId]: { status: 'loading'|'ok'|'offline'|'crashed'|'frozen'|'gave-up', detail } },
  paused: boolean,                  // "Pausar tudo" ativo (só na memória; ver "Pausar tudo")
}
```

Ordem das contas = ordem do array `accounts` (também a ordem de Ctrl+1…9).

### Canais (todos via `window.deck`, respostas `{ok,value}|{ok:false,error}`)

| Canal | Payload | Função `window.deck` |
|---|---|---|
| `accounts:add` | `{name, url, groupId? (string\|null)}` — `groupId` aprovado pelo mestre na rodada 2 | `addAccount(name, url, groupId?)` |
| `accounts:update` | `{id, name?, url?, running?, muted?, color?, groupId? (string\|null), fit? (bool), zoom? (0.25–3)}` | `updateAccount(patch)` |
| `accounts:move` NOVO | `{id, index}` (0 ≤ index < total) | `moveAccount(id, index)` |
| `groups:add` NOVO | `{name}` → devolve o grupo | `addGroup(name)` |
| `groups:update` NOVO | `{id, name?, collapsed?}` | `updateGroup(patch)` |
| `groups:remove` NOVO | `{id}` — contas do grupo ficam com `groupId:null`; se era o `viewGroupId`, volta a null | `removeGroup(id)` |
| `layout:viewGroup` NOVO | `{groupId: string\|null}` | `setViewGroup(groupId)` |
| `settings:update` NOVO | `{audioMode?}` | `updateSettings(patch)` |
| `app:pause` / `app:resume` | nada (ou `{}`) — "Pausar tudo" / "Retomar" | `pauseAll()` / `resumeAll()` |
| `accounts:clearData` (rodada 6) | `{id}` — confirmação nativa no main → `{cleared}` | `clearAccountData(id)` |
| `settings:export` / `settings:import` (rodada 6) | nada — diálogos de arquivo no main | `exportSettings()` / `importSettings()` |
| (demais canais da rodada 1 inalterados) | | |

### Evento main → UI `command` NOVO

`window.deck.onCommand(cb)` recebe `{type}`:
- `'open-add'` — Ctrl+N (pressionado em qualquer lugar, inclusive dentro de um jogo);
- `'edit-account', id` — item "Editar conta…" do menu de contexto.

### Comportamentos do main

- **Atalhos** (via `before-input-event` na UI e em todas as contas, para funcionar com o foco dentro do jogo):
  Ctrl+1…9 foca a N-ésima conta ligada visível; Ctrl+Tab / Ctrl+Shift+Tab próxima/anterior; F5 ou Ctrl+R
  recarrega a conta em foco; Ctrl+N envia `command open-add`; Ctrl+Shift+P pausa tudo / retoma. Função pura
  `matchShortcut(input)` testada.
- **Foco por clique**: um clique real do mouse (`input-event` mouseDown) numa conta a torna `focusedId`. O evento
  `focus` NÃO é usado: o Chromium o dispara sozinho quando uma conta carrega (bug 1 da rodada 2). Gravação adiada (500 ms).
- **Som**: `efetivo = acc.muted || audioMode==='none' || (audioMode==='focused' && id!==focusedId)`.
  Função pura `effectiveMuted(acc, config)`; reaplicada ao mudar foco, modo ou conta.
- **Zoom**: `fit` true → zoom pela largura da célula (`fitZoom`); false → `acc.zoom`.
- **Menu de contexto** (botão direito dentro do jogo): Voltar, Avançar, Recarregar, separador, Copiar endereço
  do link (se houver link), Copiar endereço da página, separador, Silenciar/Ativar som, Editar conta…,
  Limpar dados desta conta… (confirmação nativa: "apaga login e progresso local desta conta").

### UI (dev-ui)

- Sidebar agrupada: seções por grupo (recolhíveis, renomear, remover) + "Sem grupo"; clicar no título de um grupo
  filtra a grade (`layout:viewGroup`); item "Todas". Botão "+ Grupo".
- Reordenar contas arrastando na sidebar (HTML5 drag and drop) → `accounts:move`; soltar sobre um grupo muda `groupId`.
- Diálogo "Editar conta" (nome, URL, cor, grupo) reaproveitando o de "Nova conta" (que ganha campo grupo).
- Cabeçalho da célula: zoom − / + (passos 0.25–3) e botão "Ajustar" (liga/desliga `fit`), mostrando o % atual.
- Seletor de som na barra: "Som: conta em foco / todas / nenhuma".
- Grade mostra só contas ligadas do `viewGroupId` (ou todas); Foco mostra a conta em foco.
- Qualquer diálogo aberto esconde as views (mecanismo da rodada 1).

## Contrato rodada 3 — recursos por conta e otimização de memória

Pedido do usuário para a 1ª versão (teste real no pokeidle.io): RAM e CPU claros por conta; otimizar a RAM de
cada conta; limite máximo de RAM com otimização automática; depois de otimizar ou atualizar, tudo continua
como estava configurado. Mesma divisão de arquivos da rodada 2 (dev-core: `src/main/**`, `src/preload/**`,
`test/*.test.js` exceto `test/ui-*`; dev-ui: `src/renderer/**`, `src/shared/**`, `test/ui-*.test.js`).

**Sonda do mestre (Electron 45.6.2)**: `app.getAppMetrics()` dá RAM/CPU por processo; cada conta tem seu
processo (`wc.getOSProcessId()`, e `mainFrame.framesInSubtree[].osProcessId` para iframes de outro site).
Otimização leve via `wc.debugger` (CDP) `HeapProfiler.collectGarbage` + `Memory.simulatePressureNotification
{level:'critical'}`: 793 MB → 24 MB numa página de teste em ~330 ms, **sem recarregar** (estado da página intacto).

### Config (novos campos)

- Conta: `memLimitMB: null | inteiro 256–16384` (null = sem limite). Padrão: `config.defaultMemLimitMB`.
- Global: `defaultMemLimitMB: null | 256–16384` (padrão null), usado ao criar contas.
- Config de versões anteriores carrega sem perder nada (campos novos ganham padrão). Teste obrigatório com um
  `config.json` no formato da rodada 1.

### Medição (main → UI, evento `metrics`, a cada 2 s; `window.deck.onMetrics(cb)`)

```js
{
  at: number, cores: number,
  app: { ramMB, cpu },                       // todos os processos do app (inclui GPU e principal)
  accounts: { [id]: { ramMB, cpu, mainMB /* só o processo do frame principal, ou null */, limitMB /* null */, level: 'ok'|'warn'|'over' } },
}
```
- `ramMB` = soma de `memory.privateBytes` (Windows; senão `workingSetSize`) ÷ 1024 dos processos **distintos**
  da conta (frame principal + iframes). `cpu` = soma de `cpu.percentCPUUsage` ÷ `cores`, 1 casa (% da máquina).
- `level`: `warn` ≥ 80% do limite, `over` > limite; sem limite = `ok`.
- Funções puras e testadas: `aggregate(metrics, pidsById, cores, limits)`.

### Otimização

| Modo | O que faz | Interrompe o jogo? |
|---|---|---|
| `light` | anexa `wc.debugger` (só se ninguém estiver anexado), `HeapProfiler.collectGarbage` + `Memory.simulatePressureNotification` critical, desanexa. Tempo máx. 10 s | Não |
| `full` | recria a view da conta na **mesma partição** (login mantido), abre a URL atual se for do mesmo site da URL configurada, senão a configurada | Sim (alguns segundos) |

- Canal `accounts:optimize {id, mode:'light'|'full'}` → `{mode, beforeMB, afterMB}`; `window.deck.optimizeAccount(id, mode)`.
- Estado: `status[id].lastOptimization = {at, mode, reason:'manual'|'auto', beforeMB, afterMB}` e
  `status[id].autoNote` (texto curto quando a automática está esperando ou desistiu).
- Menu de contexto ganha: "Otimizar memória" (light) e "Reiniciar conta (otimização completa)" (full).

### Otimização automática (política pura `decideAuto(...)`, testada)

1. Conta com limite e **3 amostras seguidas** acima (6 s) → `light`, se a última `light` foi há ≥ 2 min.
2. Ainda acima **30 s** depois da `light` → `full`, só se não houve clique/tecla nessa conta nos últimos 2 min
   (senão `autoNote: 'aguardando você parar de usar esta conta'`) e se a última `full` foi há ≥ 10 min.
3. Logo depois de uma `full` ainda acima do limite (2 min depois) → o limite é baixo demais para o jogo:
   `autoNote: 'o jogo precisa de mais que N MB'`, sem nova `full` automática por 30 min.

Correções da auditoria da rodada 3 (`docs/auditorias/rodada-3.md`):
- **B1** — `Memory.simulatePressureNotification` atinge todos os processos: `PressureGate` única no `Optimizer`, no
  máximo 1× a cada 60 s no app inteiro (manual ou automática). A `light` sempre faz `HeapProfiler.collectGarbage` na
  conta; sem a vez da pressão, é só isso. "Otimizar todas" = coleta em cada conta + pressão uma vez.
- **B2** — a `light` e a exibição usam `ramMB` (página + iframes); a `full` automática (regra 2) e a conferência da
  regra 3 usam `mainMB` (processo do frame principal): iframe de anúncio não força reinício
  (`autoNote: 'a memória extra está em quadros de outros sites (anúncios): sem reinício automático'`). Teto de 3 `full`
  automáticas por conta em 24 h (`'limite de reinícios automáticos atingido hoje'`); mudar o limite não zera o teto.
- **B3** — intervalo mínimo entre otimizações **manuais** da mesma conta: `light` 10 s, `full` 30 s (contado do início
  da última de qualquer motivo). Erro legível `aguarde N s para otimizar/reiniciar esta conta de novo`: na célula
  (sem o prefixo "falhou") e, pelo menu de contexto, em caixa nativa (o "Reiniciar conta" avisa antes de perguntar).
- **I1** popups da conta fecham no `teardown`; **I2** `recreate` mantém o histórico de quedas; **I3** resultado/nota
  de conta removida não é gravado.

### Preservação ("continua a mesma coisa configurada")

Depois de `light`, `full`, F5, recuperação automática, reinício do app ou atualização do app, a conta mantém:
URL/página, zoom e ajuste, som (mudo e modo), grupo, ordem, limite de RAM, posição na grade (o main lembra o
último retângulo de cada conta e reaplica ao recriar a view), conta em foco e login (partição persistente,
nunca limpa por otimização). E2E obrigatório cobrindo `full` e reinício.

### UI (dev-ui)

- Cabeçalho da célula: `RAM 412 MB · CPU 3%` (âmbar em `warn`, vermelho em `over`), botão 🧹 "Otimizar memória"
  (light) com tooltip do último resultado ("liberou 120 MB há 3 min"), e `autoNote` quando houver.
- Barra lateral: RAM de cada conta abaixo do status.
- Barra de cima: total do app (`RAM 1,2 GB · CPU 8%`) e "Otimizar todas" (light em todas as ligadas).
- Diálogo de conta: campo "Limite de RAM (MB)" (vazio = sem limite; sugestões 512/768/1024/1536/2048) com a
  dica "acima disso o deck otimiza esta conta sozinho". Campo URL com sugestão `https://pokeidle.io/app`.

## Extensões (fase 3)

Código em `app/src/main/extensions/` (escrito do zero):

| Módulo | Papel | Testes |
|---|---|---|
| `crx.js` | Lê CRX3 (protobuf mínimo), verifica cada prova RSA/ECDSA com `node:crypto` sobre `"CRX3 SignedData\0" + len + signed_header_data + zip`, exige prova **válida do desenvolvedor** cuja chave gera o `crx_id`; ID = sha256(chave) → 16 bytes → 32 letras a–p | `test/extensions.test.js` |
| `zip.js` | Unzip endurecido: diretório central + cabeçalho local conferidos, sem ZIP64/criptografia/links, nomes seguros (sem `..`, absolutos, `:`/ADS, reservados do Windows, ponto/espaço no fim), sem duplicados (case-insensitive), tamanho e CRC conferidos, 5000 arquivos / 50 MB cada / 200 MB total | idem (ZIPs maliciosos) |
| `manifest.js` | Relatório: permissões, hosts, `world: MAIN`, avisos, **perigos** (confirmação dupla), página da extensão, hosts citados no código | idem |
| `package.js` | Monta o pacote pendente e instala de forma atômica em `userData/extensions/<id>/<versão>/` + `<versão>.json` (relatório + `treeHash`) | idem |
| `download.js` | Única rede própria (S26): `clients2.google.com`, redirecionamento só para `*.googleusercontent.com`/`*.gvt1.com`/`*.google.com` (https, sem credenciais, porta 443), `credentials:'omit'`, sessão em memória `multideck-download`, 60 s, 30 MB, máx. 5 saltos | fetch falso |
| `manager.js` | Electron: carga por partição, liga/desliga, bloqueio de hosts, janela da página da extensão | `e2e/extensoes.spec.js` |

**Instalação.** Loja (link `chromewebstore.google.com/detail/...`, `chrome.google.com/webstore/detail/...` ou ID): baixa,
exige ID igual ao pedido **e** a prova ECDSA da Chrome Web Store (sha256 da chave `61f7f2a6…67cf`, presente nos dois CRX
reais). Arquivo `.crx`/pasta: escolhidos no diálogo nativo do main (a UI nunca manda caminho); sem prova da loja o
relatório avisa. Pasta sem `key`: o app gera uma chave RSA por pasta (`extensions/local-keys.json`) para o ID ser
estável. Na cópia instalada: sai `_metadata/` e `update_url`, entra `key` = chave pública do desenvolvedor (o Electron
gera o mesmo ID da loja). Reanalisar mostra o relatório de novo e "Atualizar"; ver "Atualização de extensões".
Fluxo: `extensions:analyze` → `{token, report}` (vale 20 min) → usuário revisa → `extensions:install {token, confirmDanger, blockedHosts}`.

**Páginas de login do Google (S33).** Nenhuma extensão atua em `accounts.google.com`, `myaccount.google.com`,
`passwords.google.com`, `accounts.youtube.com` e `oauth2.googleapis.com` (lista fixa em `extensions/protect.js`). Como o
Electron não tem `runtime_blocked_hosts`, a proteção é feita em duas camadas: na cópia instalada (`buildPending`, depois
de verificar a assinatura do pacote original) cada content script ganha `exclude_matches` desses hosts e os padrões que
miram só eles saem do manifest; instalações antigas são reescritas por `ExtensionLibrary.ensureProtected` na carga,
depois do `verify`, com `treeHash` novo. Na sessão da conta, o único `onBeforeRequest` (que já fazia o `blockedHosts`)
cancela requisições de origem `chrome-extension://` para esses hosts. Fica de fora `chrome.scripting` dinâmico em
abas abertas nessas páginas (o relatório avisa).

**Perigos (confirmação dupla).** Hosts `<all_urls>`, `*://*/*`, `http(s)://*/*`, `file://`, `*.tld`, e as permissões
`debugger`, `cookies`, `webRequest`, `webRequestBlocking`, `proxy`, `nativeMessaging`, `management` (também em
`optional_*`). UI: marcar "Entendo os riscos" + 2º clique "Confirmar"; o main recusa sem `confirmDanger:true`.
`world: MAIN`, `tabs`, `scripting`, CSP com `unsafe-eval`, `externally_connectable` e APIs que o Electron não tem
geram avisos.

Correções da auditoria da rodada 4 (`docs/auditorias/rodada-4-extensoes.md`):
- O analisador **nunca trunca**: lista que não é lista de textos, item > 512 caracteres, > 200 itens ou > 100 content
  scripts = pacote recusado. Padrões normalizados (porta ignorada, maiúsculas ignoradas); amplos também `*.xn--…`,
  `*.<2º nível>.<país>` (`*.co.uk`, `*.com.br`) e qualquer padrão incompreensível. `mainWorld` olha todos os scripts
  (e `world` desconhecido conta como MAIN).
- **Só MV3**; `background.page`/`scripts` recusados. Mesmo assim, todo webContents `backgroundPage`/`remote` criado pelo
  Electron recebe `window.open` negado e navegação presa à própria extensão (`web-contents-created`).
- `blockedHosts` também cobre `ws://` e `wss://` (o `*://` do Chromium é só http/https).
- Navegação iniciada pelo navegador (`chrome.tabs.update({url})`) passa por `did-start-navigation` → `stop()` adiado
  um tique (o `stop()` síncrono derrubou o processo principal no Electron 45). Medido: o Electron já recusa
  `file:`/`data:`/`chrome:` vindos de `tabs.update`; a guarda fica como segunda camada.
- Atualização de extensão que veio da loja exige a prova da loja; versão menor que a instalada entra como perigo
  (confirmação dupla); contas ligadas continuam e o relatório avisa.
- Conta parada: desligar/remover tira a extensão da sessão (sem recarregar). Carga compara versão **e** `treeHash`.
  Corte de 60 s também na leitura do corpo. Pendentes: máx. 4 e 256 MB. Pasta: leitura pelo descritor com
  conferência de ino/dev/tamanho.
- Os arquivos da compatibilidade se chamam `multideck_compat_sw.js`/`multideck_compat_shim.js` (o Chromium reserva
  nomes começando com `_` e avisava no carregamento).

**Por conta.** Config: `extensions: [{ id, name, version, enabledAccounts: [uuid], blockedHosts: [host], page }]`,
saneado no carregamento (IDs/versões válidos, contas existentes, ≤ 50 extensões, ≤ 20 por conta, ≤ 32 hosts; configs
antigos ganham `[]`). Toda extensão nasce desligada. O `AccountManager` recebe `prepare(id)`: a sessão da conta recebe
`loadExtension(dir, {allowFileAccess:false})` das extensões ligadas **antes** do `loadURL` (content scripts de
`document_start` pegam o 1º carregamento). Antes de carregar, o `treeHash` é conferido (arquivo alterado = não carrega,
erro na UI). Ligar/desligar: `removeExtension`/`loadExtension` em fila por conta + recarrega a página da conta e a UI
avisa ("A página de X foi recarregada"). Remover: tira de todas as sessões, fecha janelas, apaga a pasta (o que a
extensão guardou em cada conta continua na partição). Nunca na `defaultSession` (verificado no e2e e no check-security).

**Hosts bloqueados.** Por extensão, `blockedHosts`; nas contas onde ela está ligada vale a união, via
`session.webRequest.onBeforeRequest({urls: *://host/* e *://*.host/*}) → cancel` (nunca `onBeforeSendHeaders`, S5).
Vale para a conta inteira (o MAIN world não distingue quem fez a requisição). Sugestões: `KNOWN_SUGGESTIONS` (para o
/hunt, `api.hunt-medidas.workers.dev` marcado; `pokeidleguide.io` e `pokeidle-gg.pages.dev` desmarcados) + hosts
achados no código, desmarcados. Editável no diálogo.

**Modo de compatibilidade.** Se há `background.service_worker`, a cópia instalada aponta o manifest para
`multideck_compat_sw.js`, que faz `importScripts('/multideck_compat_shim.js', '/<original>')` (ou `import` em
`type: module`). O shim só **preenche o que falta** com respostas vazias: `chrome.windows` (`getAll → []`,
`create/update/remove` sem efeito), `chrome.action` (se faltar) e `chrome.tabs.create`. Os arquivos do autor não mudam.
Sonda no Electron 45.6.2: `chrome.action` **existe** no SW (com `onClicked`, `setBadgeText` funciona, mas nada dispara o
clique); `chrome.windows` e `chrome.tabs.create` **não existem**. Para o Rotom, o `chrome.windows.getAll` fica dentro de
um `try` e o erro iria para o `catch`, que chama `chrome.tabs.create` (inexistente) → rejeição não tratada; com o shim a
chamada vira um no-op. A extensão de teste usa `chrome.windows` no topo do SW e prova que os listeners registram.

**Página da extensão ("Cockpit").** Página = `action.default_popup` → `options_ui.page`/`options_page` → a única `.html`
do pacote (é o que o `onClicked` abriria; no Rotom, `cockpit.html`) → escolhida pelo usuário no diálogo (`page`). Botão
`🧩 <nome>` na célula da conta e "Abrir <nome>" no menu de contexto abrem `chrome-extension://<id>/<página>` num
`BrowserWindow` filho (420×600 se popup, 1000×720 se página), `webPrefsForExtensionPage(conta)` = mesma partição,
sandbox, sem preload; navegação presa a `chrome-extension://<id>/` e https do site da conta
(`isExtensionPageNavigationAllowed`), `window.open` negado, uma janela por (conta, extensão), fechada ao desligar.
Sonda/e2e: `chrome.tabs.query({})` na página lista só as abas **da mesma partição** (a própria página e o jogo da conta),
`chrome.tabs.sendMessage` chega ao content script, `chrome.storage.local` é por partição. O botão de dentro do jogo do
Rotom (`OPEN_COCKPIT` → SW → `chrome.windows.create`) não abre nada no Electron: use o botão da célula.

**Atualização de extensões** (`updates.js`, lógica pura; `test/ext-atualizacao.test.js`, `e2e/ext-atualizacao.spec.js`).
- *Pasta*: instalar por pasta guarda `sourcePath` (realpath, escrito só pelo main) e `autoUpdate` no config da
  extensão (rodada 8: **desligado** por padrão, o usuário liga no diálogo; as instaladas antes mantêm o que tinham); instalações antigas acham a pasta pela chave local (`local-keys.json`). `fs.watch` recursivo por pasta +
  espera de 2 s, verificação ao abrir e tique a cada 10 min (religa observadores). Hash da árvore igual → nada. Mudou e
  `folderUpdateDecision` não vê acesso novo → `commit()` (mesmo pipeline do instalar), contas continuam ligadas, as
  abertas recarregam, aviso "Atualizada de <pasta> às HH:MM". Permissão/host novo (inclui opcionais), perigo novo,
  `world: MAIN` novo ou versão menor → **pendente** ("Atualização pendente — revise", diff no cartão, botão Atualizar;
  perigo = confirmação dupla). Pasta sumiu ou não passa na verificação → aviso, versão instalada continua.
- *Loja*: `checkStoreUpdates` em `download.js` (`response=updatecheck`, `x=id=…&v=…&uc`, sem redirecionamento, 30 s,
  256 KB). `shouldCheckStore`: opção `extensionUpdates.check` (⚙, padrão ligada), existe extensão da loja, fora da
  pausa, `lastCheck` ≥ 24 h (gravado mesmo se falhar). Versão nova → baixa o CRX, exige a prova da loja e mostra o diff
  de permissões/hosts; "Atualizar" baixa de novo e confere versão e diff antes de instalar. Nunca instala sozinho.
  Selo "🧩 Extensões (n)" na barra e "Verificar agora" no diálogo.
- IPC: `extensions:checkUpdates` (sem dados), `extensions:applyUpdate {id, confirmDanger}`, `extensions:update`
  ganha `autoUpdate`; `settings:update` ganha `extensionUpdates: {check}`. Estado: `extensions[id].{sourcePath,
  autoUpdate, update, folderNote}` e `extensionUpdates: {checking, error, lastCheck, hasStore}`.

**IPC novo** (só a UI, payload saneado): `extensions:analyze {source:'store'|'file'|'folder', input?}`,
`extensions:install {token, confirmDanger, blockedHosts}`, `extensions:discard {token}`,
`extensions:setEnabled {id, accountId, enabled}` → `{reloaded}`, `extensions:update {id, blockedHosts?, page?}`,
`extensions:remove {id}` → `{reloaded}`, `extensions:open {id, accountId}`. Estado ganha `extensions: {[id]: {permissions,
hosts, mainWorld, danger, warnings, page, pages, compat, source, storeSigned, offeredBlock, error, ...}}`.

## Decisões

| Data | Decisão | Motivo |
|---|---|---|
| 2026-12-09 | `WebContentsView` por conta, partição `persist:acct-<uuid>` | Isolamento real por conta (S6), API atual do Electron |
| 2026-12-09 | Layout calculado no renderer, aplicado no main | Simples e confirmado como eficaz no estudo |
| 2026-12-09 | Sem telemetria, sem servidor próprio | Requisito central do usuário (S1) |
| 2026-12-09 | Extensões só na fase 3, por conta, com verificação CRX3 | Maior vetor de roubo identificado no estudo |
| 2026-12-09 | Sem framework no renderer na fase 1 | Menos dependências, menos superfície de ataque |
| 2026-12-09 | Sem menu de aplicação (`Menu.setApplicationMenu(null)`) | Tira Ctrl+Shift+I/Ctrl+R padrão do Electron |
| 2026-12-09 | UA limpo (`cleanUserAgent`) para todos os jogos | S5: o jogo não sabe que é um deck |
| 2026-12-09 | "Limpar dados" destrói a view, limpa 2× e religa | O jogo grava dados ao sair da página de forma assíncrona |
| 2026-12-09 | Pasta da conta removida apagada no próximo início (`pendingDeletes`) | O Electron não apaga a pasta com a sessão aberta |
| 2026-12-09 | Popups presos ao site de origem ou a login conhecido | Evita página falsa de login sem barra de endereço |
| 2026-12-09 | Otimização leve via CDP com allowlist fechada de 2 métodos com parâmetros fixos, só em `optimizer.js` | Libera memória sem recarregar (sonda: 793 → 24 MB); superfície mínima |
| 2026-12-09 | Automática: os 30 s até a `full` contam da 1ª `light` da sequência; manual conta nos intervalos; mudar o limite zera tudo | Evita nota "piscando" e otimizações em cascata |
| 2026-12-09 | Durante a pausa de 30 min (limite baixo demais) a `light` continua; só a `full` fica bloqueada | `light` não interrompe o jogo |
| 2026-12-09 | Contas só ligam depois do `did-finish-load` da UI (máx. 5 s de espera) | Evita a UI nascer depois das views (instabilidade vista nos e2e) |
| 2026-12-09 | Só em `accounts.google.com` o UA ganha o token `IdleStack/1.0` (antes `meu-deck/1.0`) (filtro de URL no `onBeforeSendHeaders`) | Google bloqueava o login ("navegador não seguro"); confirmado pelo usuário que resolve. Jogos seguem vendo o UA limpo (S5) |
| 2026-12-09 | Textos da UI em `src/shared/*.js` (não em JSON) | CSP `connect-src 'none'` impede carregar JSON; i18n fica para a fase 2 |
| 2026-12-09 | Extensões: verificador CRX3 e unzip próprios; loja exige prova da Web Store; arquivo/pasta só avisa | Formato público; sem dependências; arquivo local pode ser de desenvolvedor |
| 2026-12-09 | Perigosas = confirmação dupla (não recusa) | Pedido do usuário; o main exige `confirmDanger` literal |
| 2026-12-09 | Compatibilidade do SW como arquivo extra no pacote instalado (não `registerPreloadScript`) | Não dá ponte do app ao SW; arquivos do autor intactos; desfaz-se reinstalando |
| 2026-12-09 | Bloqueio de hosts por `onBeforeRequest` na sessão da conta | Única forma sem mexer no código da extensão; vale para a conta inteira (documentado na UI) |
| 2026-12-09 | Estacionar as views (janela fora da tela, `showInactive`) ao minimizar **e** ao esconder | Medido: minimizada o rAF cai a ~1/s; escondida segue, mas estacionar também cobre `--hidden` (janela nunca mostrada); sem gerador de quadros (não foi preciso) |
| 2026-12-09 | Estacionada, toda conta ligada fica visível na janela de estacionamento | Fora da tela ninguém vê; o Chromium só desenha o que está visível |
| 2026-12-09 | `setLoginItemSettings` só no app empacotado | Em desenvolvimento registraria o `electron.exe` no início do Windows do usuário |
| 2026-12-09 | Ícone da bandeja gerado por código próprio (`icon.js`, PNG sem dependências) | Sem arte de terceiros; arquivo conferido por teste |
| 2026-12-09 | Pressão de memória global 1×/60 s; `full` automática pelo frame principal; teto 3/24 h; intervalo manual 10/30 s | Auditoria rodada 3 (B1, B2, B3) |
| 2026-12-09 | Sem HMAC no `treeHash` por enquanto | Detecta alteração acidental; malware local com acesso à pasta pode reescrever ambos (risco aceito) |
