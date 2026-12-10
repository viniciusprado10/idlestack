# Auditoria de segurança: rodada 3, recursos por conta e otimização de memória (2026-12-09)

Auditor: agente `seguranca`. Escopo: código novo ou alterado da rodada 3 (`src/main/optimizer.js`, `resources.js`,
`accounts.js` (recreate/teardown/bounds), `main.js`, `ipc.js`, `config.js`, `behavior.js`, `security.js`
(`isSameSite`), `src/preload/ui.cjs`, `src/renderer/app.js`, `src/shared/resources.js`). Critérios: `docs/SEGURANCA.md`.
Contrato: "Contrato rodada 3" em `docs/ARQUITETURA.md`. Não alterei nenhum código.

## Execução

| Comando (em `app/`) | Resultado |
|---|---|
| `node scripts/check-security.js` | `check-security: ok` (exit 0) |
| `npx vitest run` | 12 arquivos, 205/205 testes passando |
| E2E (Playwright) | Não executado (abre a GUI). `test-results/.last-run.json` registra **failed** no teste "menu de contexto…" de `e2e/rodada2.spec.js:571`, porque o menu ganhou os 2 itens da rodada 3. O spec foi alterado às 16:34, depois da execução das 16:33, e as linhas 624-625 já esperam os itens novos. Falta rodar de novo. |

## Requisitos Fase 1: regressões

| # | Situação | Evidência |
|---|---|---|
| S1 | **Atende** | O código novo não usa rede. `app.getAppMetrics()` (`main.js:441`) e o CDP via `wc.debugger` (`optimizer.js:32-58`) são locais e não abrem porta nem fazem requisição. Os domínios `Network`/`Fetch` não são usados. |
| S3 | **Atende** | As métricas só têm UUID local, MB e % de CPU. Não há id de máquina. |
| S5 | **Atende** | O CDP não usa `Emulation`/`Network.setUserAgentOverride`. O UA continua passando por `cleanUserAgent` (`main.js:395`). |
| S6 | **Atende** | O `recreate` usa `start()` → `webPrefsForAccount(acc.id)` (`accounts.js:62,122`), com a mesma partição e sem limpeza (`accounts.js:108-126`). |
| S11 | **Atende** | O código novo não lê cookies nem armazenamento. A única leitura da página é `wc.getURL()` (`accounts.js:116`), usada só para decidir a URL do `full`. A allowlist CDP (`optimizer.js:14-17`) não tem método de leitura. |
| S12 | **Atende** | A view recriada sai da mesma fábrica (`accounts.js:62`). Sem `webPreferences` novas. |
| S14 | **Atende** | O `loadURL` do `full` bypassa o `will-navigate`, mas a URL só pode ser http(s) do mesmo site (`security.js:85-89`) ou a configurada (já saneada). Ver B6. |
| S16 | **Atende** | `accounts:optimize` valida `id` (UUID) e `mode` ∈ {light, full} e descarta extras (`ipc.js:120-124`). `memLimitMB`/`defaultMemLimitMB` aceitam null ou número finito 256–16384, arredondado (`ipc.js:72-78`, `:170-180`). O handler confere se a conta existe (`main.js:158-161`). O remetente é verificado como antes. A repetição não tem limite (B3). |
| S17 | **Atende** | CSP inalterada (`renderer/index.html:7`, `connect-src 'none'`). |
| S18 | **Atende** | `wc.debugger` é CDP dentro do processo e não abre porta. `DEBUG_SWITCHES` está inalterado (`main.js:17-23`). |
| S22 | **Atende** | Notas, erros e dicas da otimização vão por `textContent`/`title` (`renderer/app.js:460-461,484-500`). Nada da página chega à UI. |
| S24 | **Atende** | Sem mudança. |

## Foco pedido pelo mestre: o que foi verificado e está OK

1. **CDP**
   - **Allowlist fechada.** `sendAllowed` (`optimizer.js:23-26`) só aceita chaves próprias de um objeto congelado e manda cópia dos parâmetros fixos. O único chamador itera `LIGHT_STEPS`, também congelado. Nenhum dado de IPC ou da página chega ao método nem aos parâmetros: `mode` só escolhe entre light e full.
   - **Sempre desanexa.** `finally` em `optimizer.js:52-57`, inclusive em timeout (10 s), em erro no `attach` (`attached=false`) e com a página destruída. Comandos pendentes são rejeitados no `detach` e a rejeição tardia é engolida (`:44`).
   - **Depurador ocupado.** `isAttached()` → erro claro (`:35`).
   - **Concorrência.** `busy` por conta (`optimizer.js:85-99`) impede light+light, light+full e full+full. A automática pula contas ocupadas (`:256`). Uma navegação no meio não quebra nada, porque o depurador acompanha o webContents. Com a página fechada no meio (remover, Limpar dados), o `sendCommand` rejeita e o `finally` não tenta desanexar algo destruído.
   - **Exposição à página.** Não se ativa `Runtime`, `Debugger`, `Console` nem `Network`, então os truques comuns de detecção de DevTools (getter em objeto logado, `debugger;` cronometrado) não funcionam. Não há listener de `message`. Sobra só um sinal indireto: a página percebe uma GC forçada (por exemplo, via `FinalizationRegistry`) em horários regulares. Informativo.
   - **Manipulação das medidas.** Os números vêm do sistema operacional (`privateBytes`), não da página, que só influencia alocando memória de verdade. Ver B2 sobre o uso disso para forçar reinícios.
2. **`full`**
   - `isSameSite` só aceita http(s), então `blob:`, `data:`, `file:` e `javascript:` voltam para a URL configurada. Hosts parecidos (`evilgame.com`, `game.com.evil.com`) não passam.
   - A página já pode navegar para qualquer http(s) com a view viva, então o `full` nunca amplia o que ela alcança. A escolha não persiste entre reinícios do app, que sempre usa `acc.url`.
   - A view antiga sai da janela, seus timers são limpos e a página é fechada com fallback de 3 s (`accounts.js:85-100`). Os listeners somem com o webContents. Callbacks tardios da view antiga são neutralizados por `runtimes.get(id) === rt` (`:314`).
   - **Retângulo e visibilidade.** Todo diálogo HTML manda `{}` (`renderer/app.js:655-666,675-688`), e `rememberBounds` marca todas as contas como invisíveis (`accounts.js:257-259`). Uma conta recriada com diálogo aberto nasce oculta. O único risco é uma janela de poucos ms entre `showModal` e a chegada do IPC, igual a antes.
3. **Métricas.** O evento `metrics` só leva `{at, cores, app:{ramMB,cpu}, accounts:{[uuid]:{ramMB,cpu,limitMB,level}}}`, sem pid, URL ou título (`resources.js:46-58`). O custo a cada 2 s é um `getAppMetrics()`, mais `framesInSubtree` por conta (cria objetos `WebFrameMain` por frame), um IPC e trocas de texto no DOM, que só mexem quando o valor muda. É desprezível com poucas contas. Com 64 contas cheias de iframes de anúncio, o custo sobe linearmente, mas fica bem abaixo de 1% de CPU. Sugestão opcional: pausar a amostragem com a janela minimizada e sem limite em nenhuma conta.
4. **IPC.** Validação correta (acima). `accountPatch` só manda `memLimitMB` quando o valor muda (`shared/ui-logic.js:207-210`), então salvar o diálogo sem mexer no limite não zera a automática.
5. **Contas só após o `did-finish-load` da UI.** Não muda nada de S1 (sem contas, nenhuma view é criada) e reduz a corrida UI × views. O efeito colateral está em B5.

## Achados

Nenhum de severidade alta.

### M1 (média): o `full` automático pode roubar o foco de teclado de outra conta ou de um diálogo

- **Onde:** `accounts.js:108-126` (`recreate` → `start` → `loadURL`); `optimizer.js:184` (a regra de ociosidade só olha a própria conta); `main.js:310-316`.
- **Contexto:** o próprio código registra que "o Chromium foca sozinho a conta que carrega/recarrega" (`main.js:309`, bug 1 da rodada 2). A correção da rodada 2 só impediu que isso mudasse o `focusedId`. O E2E `e2e/rodada2.spec.js:769-786` confere `focusedId`, não para qual webContents vai o teclado. O `hadFocus` (`accounts.js:117,123`) devolve o foco quando a conta o tinha, mas não impede o roubo quando ela não tinha.
- **Cenário (a confirmar em E2E):** a conta A está acima do limite e parada há mais de 2 min. O usuário digita a senha no login da conta B (outro jogo, outro site) ou preenche o diálogo "Nova conta". A automática dispara o `full` de A, a view nova carrega e recebe o foco do sistema, e o resto do que o usuário digita (inclusive parte da senha de B) vai para a página de A. Isso vaza entre contas e sites, sem nenhum gesto do usuário. Antes só acontecia com crash, F5 ou erro de rede. Agora há um gatilho periódico (a cada ≥ 10 min por conta).
- **Correção:**
  - Guardar `webContents.getFocusedWebContents()` antes do `recreate`. Durante o carregamento da view nova, se ela receber `focus` sem `mouseDown` real (o mesmo critério do B2 da rodada 2), devolver o foco a quem o tinha (UI ou outra conta).
  - Deixar a regra de ociosidade do `full` automático global: sem clique ou tecla em qualquer conta e na UI há 2 min (`noteInput` também no `before-input-event` da UI), e nunca com diálogo aberto.
  - E2E: com o cursor num `<input>` da conta B, disparar `optimizeAccount(A,'full')` e conferir que as teclas enviadas em seguida chegam a B.

### M2 (média, integridade): no `full`, a instância antiga e a nova do jogo rodam juntas na mesma partição

- **Onde:** `accounts.js:121-122` ("a nova view nasce antes de a antiga terminar de fechar").
- **Cenário:** é a mesma lição do M3 da rodada 2. O jogo grava o progresso no `pagehide`/`beforeunload` de forma assíncrona. A página nova lê o `localStorage`/IndexedDB antes de a antiga terminar a gravação final. Ela carrega um save mais velho e, no autosave seguinte, sobrescreve o save mais novo, e o progresso recua. Também há jogos com trava de "aberto em outra aba" (BroadcastChannel/Web Locks) ou servidores que derrubam a sessão duplicada: a página nova pode nascer bloqueada, ou o servidor pode ver dois clientes da mesma conta, o que é sinal de multi-cliente para anti-cheat. Isso contraria "depois de otimizar tudo continua como estava".
- **Correção:** `await teardown(rt)` (destroyed ou 3 s) antes de `start`, mostrando o status "reiniciando" (a célula continua na grade, então a conta não "parece desligada"). E2E: página que grava um contador no `pagehide` e o lê ao carregar. Depois do `full`, o contador não pode recuar.

### B1 (baixa): `Memory.simulatePressureNotification` atinge todos os processos, não só a conta

- **Onde:** `optimizer.js:16,18`.
- **Detalhe:** a documentação do protocolo descreve o comando como "Simulate a memory pressure notification in all processes". Uma `light` numa conta força pressão crítica no processo principal, na GPU, na UI e em todas as outras contas, que descartam caches de imagem, fonte e recurso e sofrem um engasgo. "Otimizar todas" repete isso N vezes seguidas (`renderer/app.js:598-620`), e uma página acima do limite provoca isso a cada 2 min (B2). Parte do "liberou X MB" pode ser efeito global. O contrato diz que a otimização é "da conta".
- **Correção:**
  - Pressão crítica no máximo 1× por janela global (ex.: 60 s): o "Otimizar todas" manda `collectGarbage` em cada conta e a pressão uma vez só.
  - Ou trocar por `HeapProfiler.collectGarbage` + `Memory.forciblyPurgeJavaScriptMemory`, que é por alvo, depois de medir se o ganho se mantém.
  - Documentar a decisão na ARQUITETURA.

### B2 (baixa): iframe de terceiros (anúncio) consegue forçar reinícios periódicos do jogo

- **Onde:** `resources.js:64-77` (a RAM da conta soma os processos dos iframes de outros sites); `optimizer.js:144-205`.
- **Cenário:** um iframe de anúncio de outro site, que normalmente não consegue navegar o topo sem gesto do usuário, aloca 1–2 GB. A conta passa do limite e a automática faz uma `light` a cada 2 min e, com o usuário parado na conta, um `full` a cada 10 min. Se o anúncio liberar a memória antes da conferência de 2 min (`optimizer.js:167-177`), a pausa de 30 min nunca entra, e o ciclo se repete indefinidamente. O jogo perde o progresso não salvo a cada recriação, e o anúncio ganha novas impressões. A própria página do jogo também pode fazer isso, mas ela já conseguiria se recarregar sozinha, então isso não é escalada.
- **Correção:**
  - Decidir o `full` pela RAM do processo do frame principal. Os iframes contam só para a `light` e para a exibição.
  - Teto de `full` automáticos (ex.: 3 por 24 h por conta, depois disso só com ação do usuário e com nota) e recuo exponencial.
  - Testes de `decideAuto` com memória oscilando em volta do limite.

### B3 (baixa): otimização manual sem intervalo mínimo

- **Onde:** `optimizer.js:83-101`; `main.js:158-161,295-296`.
- **Cenário:** `busy` impede a sobreposição, mas não a repetição em sequência. Um renderer comprometido, um bug de UI em laço ou o menu "Reiniciar conta" clicado várias vezes recriam a conta em loop (cada uma com o M1/M2) ou mandam pressão global seguida (B1). O IPC só aceita a UI, então o impacto é limitado.
- **Correção:** intervalo mínimo por conta em `Optimizer.run`, também para `manual` (ex.: light 10 s, full 30 s), devolvendo um `OptimizeError` legível. O menu "Reiniciar conta" deve pedir confirmação nativa, como "Limpar dados", porque interrompe o jogo.

### B4 (baixa): a guarda estática do CDP pode ser contornada e o check-security não cobre o depurador

- **Onde:** `test/optimizer.test.js:120-125` (regex `/\.debugger\b|\.sendCommand\s*\(/`); `scripts/check-security.js:8-21`.
- **Detalhe:** `wc['debugger']`, `const { debugger: d } = wc` ou `Reflect.get(wc, 'debugger')` passam na regex. O `check-security.js`, que é o critério do CI, não tem regra para o CDP, e os métodos que leem dados (`Runtime.evaluate`, `Network.getCookies`, `Storage.*`, `DOMStorage.*`) quebram o S11 por completo.
- **Correção:** regra no `check-security.js` (S11): `/\bdebugger\b|sendCommand|['"](Runtime|Network|Storage|DOMStorage|IndexedDB|Page|Target)\./` fora de `main/optimizer.js`. No `optimizer.js`, proibir strings de método fora de `CDP_ALLOWLIST`.

### B5 (baixa): timers de início das contas não são cancelados ao fechar ou sair

- **Onde:** `main.js:407-421` (fallback de 5 s e `setTimeout` com `i × 1,5 s`); `accounts.js:62-65`.
- **Cenário:** o usuário fecha a janela nos primeiros segundos, ou `before-quit` → `stopAll()` (`main.js:453-457`), e os timers pendentes ainda chamam `accounts.start`. Com a janela destruída, `win.contentView.addChildView` lança uma exceção no processo principal, e o Electron mostra a caixa de erro de JavaScript. Com a janela viva no meio do `quit`, views novas nascem depois do `stopAll`. A espera pelo `did-finish-load` aumentou essa janela (até 5 s + N × 1,5 s).
- **Correção:**
  - Guardar os ids dos timers e limpar no `closed` da janela e no `before-quit`.
  - Flag `quitting` checada em `startAccounts` e em `AccountManager.start` (`if (this.win.isDestroyed()) return`).

### B6 (baixa): a URL reaberta no `full` não passa por `sanitizeUrl` e `isSameSite` aceita o domínio pai

- **Onde:** `accounts.js:116,120`; `security.js:76-78,85-89`.
- **Detalhe:**
  - `wc.getURL()` pode ter até ~2 MB, credenciais embutidas (`https://u:p@sub.jogo.com`) ou um GET com efeito, como o retorno de OAuth `?code=` ou `/claim?…`, que é reexecutado.
  - `related()` aceita os dois sentidos. Com a URL configurada em `x.netlify.app`/`x.github.io`, uma página em `netlify.app`/`github.io` (sufixo público) conta como "mesmo site".
  - O impacto é pequeno porque a página já estava nessa URL.
- **Correção:** `sanitizeUrl(current)` (≤ 2048, sem credenciais, senão a configurada). Aceitar só o mesmo host ou um subdomínio da URL configurada, não o domínio pai. Opcional: descartar a query quando ela tiver `code`/`token`/`state`.

### B7 (baixa, bloqueia o fechamento pelo contrato): falta o E2E da rodada 3

- O contrato exige "E2E obrigatório cobrindo `full` e reinício". Nenhum spec em `e2e/` chama `optimizeAccount` nem confere a preservação (URL, zoom, som, grupo, ordem, limite, retângulo, foco, login) depois do `full` e de reiniciar o app.
- O último resultado gravado do Playwright é **failed** (ver Execução).
- Faltam também os E2E do M1 (teclado), do M2 (save no `pagehide`) e um E2E que confirme que o depurador fica desanexado depois de uma `light` com timeout.

### Informativos

- **I1:** popups abertos pela view antiga (login) continuam abertos depois do `full`/`stop`, órfãos na mesma partição e fora da medição de RAM. Isso já valia para o `stop`. Sugestão: fechar os filhos (`did-create-window` → guardar → `close()` no `teardown`).
- **I2:** o `recreate` zera o histórico de crashes e o recuo (`accounts.js:66`). Como o `full` automático tem intervalo de 10 min, isso não anula o "desistir após 5 quedas" na prática, mas um `full` manual em laço (B3) sim.
- **I3:** uma `run` automática pendente pode gravar `extras`/`errors` de uma conta já removida (`optimizer.js:266-275`, `accounts.js:146-151`). É um vazamento de memória ínfimo. Basta conferir se a conta existe em `setOptimization`/`setAutoNote`.
- **I4:** os GBs de textura WebGL ficam no processo da GPU e não entram na RAM da conta. Um jogo pesado em GPU pode parecer leve. Não é questão de segurança, mas vale documentar na UI ("RAM do processo da conta").

## Situação das correções (mestre, 2026-12-09)

| Achado | Situação |
|---|---|
| M1 teclado roubado no `full` | **Corrigido**: `recreate` guarda quem tinha o foco; se a view nova o pegar sem clique real nos primeiros 15 s, ele volta (`accounts.js guardFocus`). Falta E2E específico. |
| M2 duas instâncias juntas | **Corrigido**: `recreate` aguarda a destruição da página antiga antes de abrir a nova; status "reiniciando…" no meio. Teste unitário confere a ordem. |
| B3 confirmação e intervalo | **Corrigido**: "Reiniciar conta" pede confirmação nativa; `Optimizer.run` recusa otimização manual da mesma conta antes de 10 s (`light`) / 30 s (`full`) com `aguarde N s para otimizar/reiniciar esta conta de novo` (célula sem "falhou"; menu de contexto em caixa nativa, e o "Reiniciar conta" avisa antes de perguntar). Testes em `test/optimizer.test.js` (B3). |
| B6 URL reaberta | **Corrigido**: `recreateUrl` (≤ 2048, sem credenciais, mesmo host/subdomínio, sem query de login) com testes. |
| B1 pressão global | **Corrigido**: `PressureGate` única no `Optimizer`: `Memory.simulatePressureNotification` no máximo 1× por 60 s no app inteiro (manual e automática); a `light` sempre faz `collectGarbage` na conta. Teste: "Otimizar todas" em 3 contas = 3 coletas + 1 pressão. Documentado na ARQUITETURA. |
| B2 iframe forçando reinícios | **Corrigido**: métricas ganham `mainMB` (processo do frame principal); a `full` automática e a conferência da regra 3 decidem por ele (iframes só contam para `light` e exibição, com nota). Teto de 3 `full` automáticas por conta em 24 h com nota "limite de reinícios automáticos atingido hoje". Testes com memória oscilando (iframe e página). |
| B4 guarda do CDP | **Corrigido**: `check-security.js` S11 recusa `debugger`/`sendCommand` fora de `main/optimizer.js` (exceção só para a linha `'debugger',` da lista de permissões perigosas em `manifest.js`) e strings `Runtime.`/`Network.`/`Storage.`/`DOMStorage.`/`IndexedDB.`/`Page.`/`Target.` em qualquer arquivo, inclusive `optimizer.js`. Provado com arquivo-sonda temporário (`wc['debugger']`, `{ debugger: d }`, `Reflect.get(wc, 'debugger')`, `sendCommand`, 3 métodos de leitura → 7 achados, exit 1) e com uma string `Storage.getCookies` no `optimizer.js` (exit 1); sondas apagadas. `sendCommand` do main (evento para a UI) virou `sendUiCommand`. |
| B5 timers de início | **Corrigido**: inícios escalonados e o fallback de 5 s são timers guardados e cancelados no `closed` da janela e no `before-quit`; flag `quitting`; `AccountManager.close()` + `start()` ignora janela destruída ou app saindo. Testes em `test/segundo-plano.test.js`. |
| I1 popups órfãos | **Corrigido**: `did-create-window` guarda os popups da conta; `teardown` (desligar, remover, `full`, limpar dados) fecha todos. |
| I2 histórico de quedas | **Corrigido**: `recreate` passa o histórico para a view nova ("desistir após 5 quedas" continua valendo). |
| I3 extras de conta removida | **Corrigido**: `setOptimization`/`setAutoNote` ignoram conta que não está mais no config. |
| I4 GPU fora da RAM da conta | Pendente (informativo, texto de UI). |
| M1 E2E de teclado, B7 E2E restantes | Sem mudança nesta entrega. |

## Rodada 5 — segundo plano (2026-12-09)

Auditor: agente `seguranca`. Escopo: `src/main/background.js`, `icon.js`, `quiet.js` e as mudanças em `main.js`,
`accounts.js` (park/unpark, B5, I1–I3), `optimizer.js`, `resources.js`, `config.js` (`closeBehavior`,
`startWithWindows`), `ipc.js` (`settings:update`), o diálogo ⚙ Configurações (`renderer/app.js:893-914`) e
`scripts/check-security.js`. Critérios: `docs/SEGURANCA.md`. Contrato: "Segundo plano" e "Modo de teste e2e quieto"
em `docs/ARQUITETURA.md`. Não alterei nenhum código e não abri a GUI.

### Execução

| Comando (em `app/`) | Resultado |
|---|---|
| `node scripts/check-security.js` | `check-security: ok` (exit 0) |
| `npx vitest run` | 19 arquivos, 356/356 testes passando |
| E2E (Playwright) | Não executado (abre a GUI). |

### Regressões

| # | Situação | Evidência |
|---|---|---|
| S1 / S24 | **Atende** | `Tray`, `BaseWindow`, `powerSaveBlocker` e `setLoginItemSettings` são locais. `icon.js` só usa `zlib`. Nenhuma rede nova. |
| S5 | **Atende** | Sem mudança. A exceção do UA no login do Google continua restrita a `GOOGLE_LOGIN_URLS` (`security.js:262-265`). |
| S12 | **Atende** | A janela de estacionamento é uma `BaseWindow` (sem `webPreferences`) e só fica em `main.js` (`main.js:169-190`), que o check-security permite. As views continuam saindo de `webPrefsForAccount` (`accounts.js:92`). |
| S14 | **Atende, com ressalva** | A UI e os popups continuam iguais. Ver M2: um popup sem gesto aparece por cima do resto. |
| S16 | **Atende** | `settings:update` aceita só `closeBehavior` ∈ `CLOSE_BEHAVIORS` e `startWithWindows` booleano (`ipc.js:186-191`). O remetente é verificado como antes (`ipc.js:255-257`). As ações da bandeja chamam o handler direto, mas com valores fixos (`main.js:133-134`). |
| S17 | **Atende** | CSP inalterada (`renderer/index.html:7`, `connect-src 'none'`). |
| S18 | **Atende no código, contornável** | `DEBUG_SWITCHES` está inalterado (`main.js:35-41`). Mas a guarda depende só de `app.isPackaged` (ver M3). |
| S22 | **Atende** | O diálogo de Configurações usa só `.value`/`.checked` (`renderer/app.js:899-909`). Os rótulos da bandeja são texto de `Menu`, com `&` escapado (`background.js:75-77`). |
| check-security | **Não afrouxou** | As regras S1/S3/S5/S11/S12/S18/S22/S26/S27 continuam lá. Duas regras novas para o modo quieto (`check-security.js:37-38,76-87`). Ver B5. |

### Rodada 3: confirmação das correções

| Achado | Situação | Evidência |
|---|---|---|
| B1 pressão global | **Fechado** | `PressureGate`, 60 s (`optimizer.js:20-24,37`). |
| B2 iframe forçando reinício | **Fechado** | `mainMB` vem do processo do frame principal (`resources.js:45-59`), `decideAuto` usa esse valor (`optimizer.js:216-226`) e há teto diário (`optimizer.js:181`). |
| B3 intervalo manual | **Fechado** | `MANUAL_GAP_MS` e `manualWait` (`optimizer.js:26,124-143`). Confirmação nativa em `main.js:486-505`. |
| B4 guarda do CDP | **Fechado** | `check-security.js:28-35`. Nenhum `debugger`/`sendCommand` fora de `optimizer.js`, e o check passa. |
| B5 timers de início | **Fechado** | `startTimers`, `quitting` e `clearStartTimers` em `closed` e `before-quit` (`main.js:84,202-218,619-625,750-758`). `AccountManager.close()`/`winAlive()` (`accounts.js:50-56,90`). O `recreate` e o `clearData` passam pelo `start()` guardado (`accounts.js:191,274`). |
| I1 popups órfãos | **Fechado** | `accounts.js:104,145-150,514-517`. |
| I2 histórico de quedas | **Fechado** | `accounts.js:102,192`. |
| I3 extras de conta removida | **Fechado** | `knows()` (`accounts.js:64-67,233,240`). |

### Respostas ao foco pedido

1. **Janela de estacionamento.**
   - Ela tem `focusable:false`, `skipTaskbar`, sem moldura, `setIgnoreMouseEvents(true)` e `showInactive()` (`main.js:169-190`, `accounts.js:405`). Assim não recebe teclado nem mouse e não aparece no Alt+Tab. A conta que tinha o foco só o recebe de volta no `unpark` (`accounts.js:313-316,427-430`).
   - Há dois furos: a posição não acompanha mudanças de monitor (M1), e os popups das contas não passam pela janela de estacionamento (M2).
   - Fullscreen: a permissão `fullscreen` é liberada (`security.js:122`), e o Blink exige ativação do usuário. Mesmo assim, uma página que recebeu um clique e chama `requestFullscreen()` logo depois de o usuário minimizar levaria a janela de estacionamento para tela cheia no monitor mais próximo (I-a).
2. **Modo quieto no app empacotado.** O desenho está certo: `isPackaged === false` e a variável de ambiente (`quiet.js:9-11`), a única chamada fica dentro de `if (QUIET_E2E)` (`main.js:661-665`) e há a regra estática. Mas `app.isPackaged` do Electron é calculado pelo **nome do executável** (no Windows, `!== 'electron.exe'`). Então não é "impossível" (M3).
3. **`--hidden` e bandeja.**
   - `--hidden` só esconde a janela (`main.js:32,593,679`). Não abre porta nem muda permissão.
   - A 2ª instância ignora o argv e só mostra a janela (`main.js:636`).
   - O menu da bandeja só responde ao clique local, com ações e argumentos fixos vindos do próprio config (`background.js:97-120`, `main.js:114-136`).
   - O item de login sempre tem `args:['--hidden']`, só no app empacotado (`background.js:60-62`, `main.js:220-225`).
   - Nada controlável de fora, a não ser por quem já escreve no registro `Run` do usuário.
4. **`closeBehavior`.**
   - O `ask` é o padrão (`config.js:39`), o diálogo explica que as contas continuam rodando, e Cancelar não faz nada.
   - Riscos: o `tray` lembrado esconde a janela sem aviso, e o PC deixa de entrar em suspensão (B1). Sair não espera as páginas gravarem (B2). Com a janela minimizada, o diálogo pode ficar escondido (B3).

### Achados

Nenhum de severidade alta.

#### M1 (média): a janela de estacionamento pode aparecer numa tela depois de mudar a configuração de monitores

- **Onde:** `main.js:169-190` (posição calculada uma vez, no `park`); `background.js:65-72`. Não há listener de `screen` em lugar nenhum.
- **Cenário:** as contas estão estacionadas (janela minimizada ou na bandeja) em x = borda direita + 400. O usuário liga um 2º monitor à direita, conecta um projetor ou muda a resolução e o arranjo. Também pode acontecer de o Windows reposicionar janelas fora de todas as telas depois de uma mudança de topologia. A janela de estacionamento fica visível: os jogos aparecem numa janela sem moldura, fora da barra de tarefas, que não fecha, não foca e deixa o clique passar. Para o usuário, parece um "fantasma" por cima da área de trabalho, mostrando o conteúdo das contas (inclusive em projetor ou compartilhamento de tela).
- **Correção:**
  - `screen.on('display-added' | 'display-removed' | 'display-metrics-changed')` → reposicionar o `parkWin` com `offscreenPosition`.
  - Conferência leve no `park` e a cada evento: `screen.getDisplayMatching(parkWin.getBounds())` não pode cruzar nenhuma tela.
  - Teste unitário com a lista de telas mudando.
  - Opcional: `setOpacity(0)` não serve (o compositor pode parar). Prefira só a posição.

#### M2 (média, já existia, mas o estacionamento amplia): popup sem gesto do usuário aparece por cima e pega o teclado; `about:blank` contorna a trava de navegação do popup

- **Onde:** `security.js:208-216` (`about:blank` → sempre `popup`; o opener é a URL do **topo**, e não do frame que chamou) e `security.js:275-291`.
- **Cenário (a confirmar em E2E):**
  - O Electron não tem bloqueador de popups. Uma página estacionada, ou um iframe de anúncio dentro dela, chama `window.open('about:blank')` a qualquer hora. Abre uma `BrowserWindow` normal, focável, na tela, que pode tomar o foco do que o usuário estiver digitando em outro programa, justamente quando o MultiDeck está "invisível".
  - O opener escreve no popup `about:blank` com `document.write` (mesma origem do frame que abriu), então nenhum `will-navigate` acontece. Resultado: uma tela de login falsa sem barra de endereço, contornando o M2 da rodada 2.
- **Correção:**
  - Só permitir popup com input real recente na conta (`mouseDown`/`keyDown` nos últimos 5 s, que o `wireAccountContents` já observa) e nunca com `accounts.parked`.
  - `about:blank` só com essa mesma condição.
  - Popups nascem com `show:false` e aparecem com `showInactive()` quando não houve gesto.
  - E2E: página estacionada chama `window.open` → nenhuma janela nova. Iframe de outro site abre `about:blank` → negado.

#### M3 (média): `app.isPackaged` depende do nome do executável, então o modo de teste e a guarda S18 podem ser religados no app instalado

- **Onde:** `main.js:30` (QUIET_E2E), `main.js:36-41` (S18), `main.js:58` (`MEU_DECK_USER_DATA`), `main.js:682` (`globalThis.__multideck*`); `quiet.js:9-11`.
- **Cenário:** copiar ou renomear `MultiDeck.exe` para `electron.exe` faz o mesmo `app.asar` (fuse `OnlyLoadAppFromAsar` não impede) carregar com `isPackaged === false`. Isso tem três efeitos:
  - `--remote-debugging-port` deixa de ser recusado (S18), com acesso CDP às partições de todas as contas no `%APPDATA%\MultiDeck` real.
  - `MULTIDECK_E2E_HIDDEN=1` deixa o app inteiro fora da tela, sem janela visível.
  - `MEU_DECK_USER_DATA` vale.
  
  Exige execução local como o usuário, que já teria outros meios. Ainda assim, contradiz "nem por arquivo, nem por variável" (S18) e o "nunca liga no empacotado" do contrato.
- **Correção:**
  - Usar uma constante de build em vez de `isPackaged`, por exemplo `src/main/build-flags.js` gerado pelo empacotamento com `RELEASE = true` (ou `extraMetadata` no `package.json` do asar). Dev = `!RELEASE && !app.isPackaged`.
  - A recusa de depuração vale com `RELEASE || app.isPackaged`.
  - Teste unitário e regra no check-security: nenhum uso de `app.isPackaged` sozinho como guarda.

#### B1 (baixa): com `tray` lembrado, o X esconde tudo sem aviso e o PC deixa de entrar em suspensão

- **Onde:** `main.js:228-235`; `main.js:85-88,104` (`prevent-app-suspension` enquanto houver conta ligada).
- **Cenário:**
  - Depois de "Lembrar minha escolha", o X só esconde a janela.
  - No Windows 11, ícones novos ficam escondidos no menu de ícones ocultos. O usuário pensa que fechou, mas os jogos seguem rodando (com rede e sessão logada).
  - O bloqueio de suspensão impede o notebook de dormir por inatividade.
- **Correção:**
  - Na 1ª vez que o X esconde a janela em cada sessão, `tray.displayBalloon` (ou `Notification` local): "MultiDeck continua com N contas ligadas na bandeja".
  - Mencionar a não suspensão no diálogo do `ask` e no ⚙. Opcional: uma opção para não bloquear a suspensão.

#### B2 (baixa): sair não espera as páginas gravarem, e o desligamento do Windows não grava o config

- **Onde:** `main.js:750-760` (`stopAll()` sem `await` no `before-quit`); não há `session-end`.
- **Cenário:**
  - "Sair e desligar as contas", Sair da bandeja ou o modo `quit` fecham o processo enquanto o `pagehide`/IndexedDB dos jogos ainda grava, e o progresso dos últimos segundos se perde. A lição do M2 da rodada 3 não foi aplicada à saída.
  - No desligamento ou logoff do Windows, o `before-quit` não é emitido. Com o início junto com o Windows isso vira rotina: gravações adiadas (`focusedId`, janela) e o `flush` se perdem.
- **Correção:**
  - No 1º `before-quit`: `event.preventDefault()`, `await Promise.race([accounts.stopAll(), 3 s])` e depois `app.quit()` de novo.
  - `win.on('session-end' | 'query-session-end', () => store.flush())`.

#### B3 (baixa): o diálogo "Fechar" com a janela minimizada pode ficar escondido

- **Onde:** `main.js:237-241`.
- **Cenário:** "Fechar janela" pela miniatura da barra de tarefas com a janela minimizada abre um diálogo modal de uma janela minimizada, e o Windows esconde as janelas filhas. Parece que o X "não faz nada".
- **Correção:** `if (win.isMinimized()) win.restore()` (ou `showWindow()`) antes do `showMessageBox`.

#### B4 (baixa): a UI liga o início com o Windows sem confirmação nativa

- **Onde:** `main.js:419-424`; `ipc.js:191`.
- **Cenário:** um renderer de UI comprometido, que é o modelo de ameaça do S16, consegue persistência no logon com `settings:update {startWithWindows:true}`, sem gesto. O impacto é baixo, porque só o próprio app sobe e com `--hidden`.
- **Correção:** ao mudar de `false` para `true` vindo do IPC, `dialog.showMessageBox` nativo de confirmação. O item da bandeja já é um gesto nativo.

#### B5 (baixa): as regras novas do check-security são por linha e fáceis de contornar sem querer

- **Onde:** `check-security.js:37-38`.
- **Detalhe:**
  - Qualquer linha que contenha o texto `isPackaged === false` (até um comentário) libera `MULTIDECK_E2E_HIDDEN`.
  - `quiet.js` inteiro pode chamar `enableQuietWindows(`.
- **Correção:**
  - Exigir que `MULTIDECK_E2E_HIDDEN` apareça só em `main/quiet.js` (allow por arquivo) e exatamente na expressão de `quietModeEnabled`.
  - Em `quiet.js`, aceitar só a linha da declaração `export function enableQuietWindows(`.

#### Informativos

- **I-a:** a janela de estacionamento deveria ter `fullscreenable:false`, e o `enter-html-full-screen` das contas com `accounts.parked` deveria ser recusado (sair do fullscreen na hora). E2E: clique na conta, minimizar e `requestFullscreen()` em 1 s → a janela de estacionamento continua fora da tela.
- **I-b:** `CLOSE_BEHAVIORS` (`config.js:11`) é um array mutável exportado e usado como allowlist no IPC. Congelar com `Object.freeze`, como `OPTIMIZE_MODES`.
- **I-c:** as ações da bandeja chamam `handlers['settings:update']` sem passar por `validate()` (`main.js:133-134,243`). Hoje os valores são fixos. Para defesa em profundidade, chamar `validate('settings:update', patch)` antes.
- **I-d:** "Sair e desligar as contas" não muda `running`, e as contas voltam no próximo início. Isso está certo, mas o rótulo pode sugerir o contrário. Talvez "Sair (as contas voltam ao abrir)".

### Situação das correções da rodada 5 (dev-core, 2026-12-09)

| Achado | Situação |
|---|---|
| M1 estacionamento visível após mudar monitores | **Corrigido**: `parkCorrection`/`overlapsAnyDisplay` (`background.js`, folga 50 px); `fixParkWindow` no `move` da janela e em `display-added`/`display-removed`/`display-metrics-changed` (+1 s); `fullscreenable:false`. Unit (`background.test.js`, 200 arranjos aleatórios) + e2e `rodada5.spec.js` (janela levada para a tela volta; evento de telas corrige). |
| M2 popup sem gesto / `about:blank` + `document.write` | **Corrigido**: `popupAllowed` (clique/tecla real na conta há ≤ 5 s, nunca estacionada), `hardenAccountContents(wc, { mayOpenPopup })`; popups nascem `show:false`; `holdBlankPopup` só mostra o `about:blank` depois de navegar para http(s) permitido e fecha em 5 s se não navegar. Unit `auditoria-rodada5.test.js` + e2e (sem gesto, iframe de outro site, `document.write`, `about:blank`→mesmo site, estacionada). |
| M3 `app.isPackaged` pelo nome do exe | **Corrigido**: `DEV = isDevBuild({ release: RELEASE, isPackaged, defaultApp })` (`build.js`, `build-flags.js`, `scripts/build-flags.js release|dev`). S18, modo quieto, `MEU_DECK_USER_DATA`, item de login e ganchos usam `DEV`. `check-security`: `isPackaged`/`defaultApp` só em `isDevBuild`, `MEU_DECK_USER_DATA` só no bloco `if (DEV && …)`, `build-flags.js` igual ao gerado. Unit `build.test.js`, `quiet.test.js` (exe renomeado), `check-security.test.js`. |
| B1 bandeja sem aviso / suspensão | **Corrigido**: balão `trayHiddenNotice` na 1ª ida para a bandeja pelo X em cada sessão; o diálogo de fechar avisa do bloqueio de suspensão. Unit + e2e (`trayNotices` = 1 depois de duas idas). Opção de não bloquear a suspensão: não feita. |
| B2 sair sem esperar as páginas; fim de sessão do Windows | **Corrigido**: 1º `before-quit` espera `stopAll()` (≤ 3 s) e sai de novo; a página fecha com `waitForBeforeUnload` (o `pagehide` roda — antes não rodava); `query-session-end`/`session-end` → `store.flush()`. Unit + e2e (cookie e beacon do `pagehide` das duas contas; foco gravado no disco no `session-end`). |
| B3 diálogo escondido com a janela minimizada | **Corrigido**: `askClose` restaura/mostra a janela antes. E2E (diálogo chamado com a janela não minimizada). |
| B4 início com o Windows sem confirmação | **Corrigido**: `settings:update` de false→true pede `LOGIN_CONFIRM` nativo; recusado → erro "início com o Windows não confirmado", nada muda. Bandeja (gesto nativo) não pergunta. Unit + e2e. |
| B5 regras do check-security satisfeitas por comentário | **Corrigido**: exceções são linhas de código exatas; checagens de bloco sobre o código sem comentários; `MULTIDECK_E2E_HIDDEN` só na expressão de `quietModeEnabled`; em `quiet.js` só a declaração de `enableQuietWindows(`. `check-security.js` exporta `checkSources` e `test/check-security.test.js` prova com sondas. |
| I-a tela cheia estacionada | **Corrigido**: `fullscreenable:false` e a sessão das contas recusa `fullscreen` enquanto estacionada (sem isso a janela principal minimizada voltava à tela — visto no e2e). E2E + unit. |
| I-b `CLOSE_BEHAVIORS` mutável | **Corrigido**: `Object.freeze`. Unit. |
| I-c bandeja sem `validate` | **Corrigido**: som, login e "lembrar" do diálogo passam por `validate('settings:update', …)`. |
| I-d rótulo de sair | **Corrigido**: "Sair (as contas voltam ao abrir de novo)" no diálogo e na bandeja. Unit. |
