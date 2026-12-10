# Auditoria de segurança: rodada 4, extensões Chrome (2026-12-09)

Auditor: agente `seguranca`. Escopo: `src/main/extensions/{crx,zip,manifest,package,download,manager}.js` e as
mudanças em `config.js`, `ipc.js`, `security.js`, `accounts.js`, `behavior.js`, `main.js`, `preload/ui.cjs`,
`renderer/app.js`, `shared/extensions-ui.js` e `scripts/check-security.js`. Critérios: `docs/SEGURANCA.md` (S21, S26–S31
e regressões). Contrato: seção "Extensões (fase 3)" de `docs/ARQUITETURA.md`. Não alterei código e não abri `re/`.

## Execução

| Comando (em `app/`) | Resultado |
|---|---|
| `node scripts/check-security.js` | `check-security: ok` (exit 0) |
| `npx vitest run` | 14 arquivos, 274/274 testes passando |
| E2E (Playwright) | Não executado (abre a GUI). |
| Sonda própria (script em pasta temporária, importando só `manifest.js`/`zip.js`) | Confirmou os desvios do A1 (tabela abaixo). |

Resultado da sonda em `analyzeManifest` (`danger` deveria ser ≥ 1 em todos):

| Manifest | `danger` |
|---|---|
| `host_permissions: ['*://*:*/*']` | 0 |
| `host_permissions: ['https://*:443/*']` | 0 |
| `host_permissions: ['*://*/' + 600 × 'a']` | 0 |
| 200 × `'storage'` e depois `'cookies'` em `permissions` | 0 |
| 200 hosts comuns e depois `'<all_urls>'` | 0 |
| 100 content scripts comuns e um 101º com `<all_urls>` + `world: MAIN` | 0 (e `mainWorld: false`) |
| `*://*.xn--p1ai/*`, `*://*.co.uk/*` | 0 |

## Requisitos

| # | Situação | Evidência |
|---|---|---|
| S21 | **Atende**, com ressalvas (A1, B2) | O CRX3 é verificado: a prova válida do desenvolvedor precisa ter chave com sha256 igual ao `crx_id` (`crx.js:141-158`). A mensagem assinada cobre `signed_header_data` e o ZIP (`crx.js:137-139`). O `expectedId` é conferido (`crx.js:159`), e na loja a prova da Web Store também (`package.js:166-167`, `manager.js:175`). O `pending.id` é conferido de novo (`package.js:177`). `update_url` sai (`package.js:132`). A extensão nasce com `enabledAccounts: []` (`manager.js:242`). O aviso de permissões pode ser contornado (A1). Desligar numa conta parada não descarrega a extensão (B2). |
| S26 | **Atende** | A URL fixa é `clients2.google.com` (`download.js:305-310`). Cada salto é conferido: https, sem credenciais na URL, porta 443 e sufixos do Google (`download.js:313-323`). A requisição usa `credentials:'omit'` e `useSessionCookies:false` na partição em memória `multideck-download` (`download.js:258`, `manager.js:16,173`), com teto de 60 s, 30 MB e 5 saltos (`download.js:245,329-385`). O `.crx` vindo de arquivo também tem teto de 30 MB (`manager.js:180`). O check-security limita `fetch`/`net.request`/`clients2` a `download.js`. Os hosts permitidos só afetam a privacidade: o pacote é aceito só com prova da loja e ID igual ao pedido. |
| S27 | **Atende** | A carga usa `allowFileAccess:false` (`manager.js:121`). `webPrefsForExtensionPage` = BASE_PREFS + partição da conta, sem preload (`security.js:37-39`). A navegação fica presa a `chrome-extension://<id>/` e ao https do site da conta, em `will-navigate`/`will-redirect`/`will-frame-navigate` (main frame), com `window.open` negado (`security.js:45-71`). Há uma janela por (conta, extensão), fechada ao desligar, remover ou remover a conta (`manager.js:269,298`, `main.js:155`). A `defaultSession` nunca recebe extensão (check-security S27 + `e2e/extensoes.spec.js:132`). |
| S28 | **Não atende** | A confirmação dupla existe na UI (`renderer/app.js:1039-1058`) e no main (`manager.js:229`). Mas o relatório que decide se há perigo pode ser contornado de várias formas (A1). |
| S29 | **Atende** | Diretório central + cabeçalho local com o mesmo nome (`zip.js:107-110`). Recusa ZIP64, vários volumes, criptografia, links unix, duplicados sem diferença de maiúsculas, `..`, caminhos absolutos, `\`, `:`/ADS, nomes reservados e ponto/espaço no fim (`zip.js:27-39,63-97`). Confere tamanho declarado, `maxOutputLength` e CRC (`zip.js:113-127`) e aplica os limites de 5000 arquivos, 50 MB por arquivo e 200 MB no total. A gravação usa pasta temporária aleatória, `wx` (nunca sobrescreve) e confere o prefixo (`package.js:263-283`). O `treeHash` é conferido antes de cada carga (`manager.js:116`). Mesmo um link que passasse viraria arquivo comum, porque a gravação não cria links. |
| S30 | **Parcial** (B1) | O bloqueio só cancela em `onBeforeRequest` (`manager.js:136-143`), a lista é saneada (`config.js:109-124`, `ipc.js:233-237`) e não há `onBeforeSendHeaders` novo. Falta confirmar que os padrões `*://host/*` pegam `ws://`/`wss://`. |
| S31 | **Atende** | O shim só preenche o que não existe (`package.js:42-73`) e não faz rede nem abre janelas. O worker gerado usa `JSON.stringify` do caminho (sem injeção). O caminho vem de `safeRelPath` e precisa existir no pacote (`manifest.js:184-186`, `package.js:129`). Nomes reservados no pacote são recusados (`package.js:128`). Uma colisão só de maiúsculas no Windows termina em `EEXIST` por causa do `wx`, sem sobrescrever. O `importScripts` só alcança a origem da própria extensão, que já é código do autor, então não dá privilégio novo. |
| S1 | **Atende** (estático) | A única rede nova é a de S26, por clique. O E2E de rede zero não foi rodado nesta auditoria. |
| S5 | **Atende** | Só há `onBeforeRequest`/cancel. O UA da sessão de download vem de `app.userAgentFallback`, já limpo (`main.js:458`). A exceção do login Google vem da rodada 3 e não mudou. |
| S11 | **Atende** | O app não lê dados da conta. A extensão com `cookies` passa pela confirmação dupla (sujeita ao A1). |
| S12 | **Atende** | A nova janela usa a fábrica (`manager.js:352`). A regra S12 do check-security liberou `manager.js` por motivo justificado. |
| S14 | **Parcial** (M1, B3) | Página de extensão e popups estão cobertos. O webContents de página de fundo MV2 não tem handler. |
| S16 | **Atende** | Os 7 canais novos estão na allowlist com validação: token hex de 32, `confirmDanger === true`, hosts saneados, `page` saneada e conferida contra `report.pages` (`ipc.js:189-237`, `manager.js:277-280`). Nenhum caminho de arquivo vem da UI: arquivo e pasta saem de `dialog.showOpenDialog` no main (`manager.js:177-185,212-216`). |
| S17 | **Atende** | CSP inalterada (`renderer/index.html:5-8`). |
| S18 | **Atende** | Nada novo. `DEBUG_SWITCHES` está inalterado. |
| S22 | **Atende** | A UI de extensões monta tudo com `el()`/`textContent`/`replaceChildren` (`renderer/app.js:66-75,966-1030`). Não há `innerHTML`. O nome da extensão aparece só como texto, no título da janela e num item de menu. |

## Achados

### A1 (alta): a confirmação dupla (S28) pode ser contornada com manifests válidos

- **Onde:** `src/main/extensions/manifest.js:59-61` (`strList` descarta itens com mais de 512 caracteres e corta a lista em 200), `:151` (`content_scripts.slice(0, 100)`), `:46-57` (`isBroadHostPattern`).
- **Cenário:** uma extensão maliciosa (na loja ou num `.crx`) declara `*://*:*/*` ou `https://*:443/*` (porta no padrão), ou `*://*/` com caminho de 600 caracteres, ou coloca `cookies`/`debugger`/`<all_urls>` depois de 200 entradas inócuas, ou põe o content script `<all_urls>` + `world: MAIN` como 101º item. O relatório mostra "sem perigo" e não pede confirmação, e o `install` aceita sem `confirmDanger` (`manager.js:229`). O manifest regravado (`package.js:131,140`) mantém tudo isso, e o Chromium respeita as entradas que o relatório não viu. A extensão roda então em todas as páginas da conta, inclusive no login do Google, e pode ler cookies sem que o usuário tenha visto o aviso. Também escapam `*.xn--…` (TLD IDN) e sufixos de 2 níveis (`*.co.uk`, `*.com.br`).
- **Correção:**
  1. Não truncar. Se `permissions`, `host_permissions`, `optional_*`, `content_scripts` ou `matches` passarem do limite, ou se algum item não for string ou for longo demais, recusar o pacote (`ManifestError`) ou marcar como perigo.
  2. Em `isBroadHostPattern`, analisar o padrão como o Chromium: tirar `:porta` / `:*` do host antes de comparar e aceitar `<all_urls>` sem diferenciar maiúsculas. Tratar como amplo `*`, `*.` + TLD com letras, dígitos e hífens (inclusive `xn--`) e `*.` + sufixo público de 2 níveis (lista curta embutida: `co.uk`, `com.br`, `com.au`, …, ou a regra "2º nível ∈ {co, com, net, org, gov, edu, ac}").
  3. Calcular `mainWorld`/`allFrames` sobre todos os content scripts.
  4. Testes com cada caso da tabela da sonda.

### M1 (média): página de fundo MV2 sem `setWindowOpenHandler`/`will-navigate` (S14)

- **Onde:** `src/main/main.js:426-428`. O `web-contents-created` só bloqueia `<webview>`. O MV2 só gera aviso (`manifest.js:179,187`).
- **Cenário:** uma extensão MV2 com `background.page`/`scripts` roda num webContents do tipo `backgroundPage`, criado pelo Electron, que não passa por nenhum `harden*`. Um `window.open('https://site-falso/login')` vindo da página de fundo abre um `BrowserWindow` com as opções padrão, na partição da conta, sem barra de endereço e sem trava de navegação. Isso dá uma página de login falsa com o jeito de janela do app, que é o problema já tratado no M2 da rodada 2 para os popups das contas.
- **Correção:** no `web-contents-created`, para todo `wc` que o app não criou (`wc.getType()` ∈ {`backgroundPage`, `remote`} ou URL `chrome-extension:`), aplicar `setWindowOpenHandler(() => ({action:'deny'}))` e `will-navigate`/`will-redirect` presos a `chrome-extension://<id>/`. A alternativa é recusar MV2 com página de fundo. Teste E2E com MV2 que chama `window.open`.

### B1 (baixa, a confirmar; média se confirmado): `blockedHosts` pode não pegar WebSocket

- **Onde:** `src/main/security.js:74-76` (`*://host/*`).
- **Cenário:** no `URLPattern` do Chromium, o esquema `*` vale só para http/https. Uma telemetria por `wss://api.hunt-medidas.workers.dev` passaria pelo bloqueio.
- **Correção:** acrescentar `ws://host/*`, `wss://host/*` e as variantes `*.host` em `blockedHostPatterns`, com um teste E2E que abre um WebSocket para um host bloqueado.

### B2 (baixa): desligar ou atualizar numa conta parada deixa a extensão carregada na sessão

- **Onde:** `src/main/extensions/manager.js:146-150` (`reapply` pula contas paradas) e `:259-271`.
- **Cenário:** a conta A rodou com a extensão, foi desligada, e depois o usuário desligou a extensão em A. A sessão `persist:acct-A` continua com a extensão (e com o service worker dela, que pode acordar por evento) até A ser ligada de novo. A UI mostra "desligada".
- **Correção:** em `setEnabled(false)` e `remove`, chamar `apply(accountId)` mesmo com a conta parada (só a sessão, sem recarregar). Em `accounts.stop`, considerar também `removeExtension` de todas.

### B3 (baixa, a confirmar): navegação feita pela extensão (`chrome.tabs.update({url})`) não passa por `will-navigate`

- **Onde:** `src/main/security.js:225-230`.
- **Cenário:** navegações iniciadas pelo navegador não disparam `will-navigate`. Uma extensão com `tabs` poderia levar a view da conta a qualquer URL.
- **Correção:** guarda em `did-start-navigation` (main frame), que para a navegação com `wc.stop()` e volta para a URL da conta se o esquema não for http(s). Teste E2E com `chrome.tabs.update`.

### B4 (baixa): atualização por `.crx` de arquivo substitui extensão da loja sem prova da loja e sem checar versão

- **Onde:** `src/main/extensions/manager.js:192-195`: só a mudança `folder` ↔ não-folder é bloqueada. Também `:233-247`.
- **Cenário:** uma extensão veio da loja e está ligada em contas. Um `.crx` assinado pela chave do desenvolvedor (chave vazada ou build fora da loja), ou uma versão antiga e vulnerável, entra por "Atualizar", mantém as contas ligadas e recarrega todas na hora. O único sinal é o texto "sem assinatura da loja".
- **Correção:** se a origem instalada é `store`, exigir `storeSigned` na atualização, ou pedir a confirmação dupla com aviso explícito ("perde a verificação da loja"). Recusar ou avisar quando a versão é menor que a instalada.

### B5 (baixa): o check-security tem brechas (não foi afrouxado indevidamente)

- **Onde:** `scripts/check-security.js:20-29`.
- **Detalhe:** as liberações novas (S12 para `manager.js`, S26/S1 para `download.js`) são estreitas e justificadas. Ainda assim:
  - a regra S1 não pega `https.get(`, `http2.connect`, `tls.connect`/`net.connect`, `dgram`, `XMLHttpRequest`, `EventSource`, `sendBeacon` nem `WebSocket` por import;
  - a regra S27 não pega `session.fromPartition('')`, que é a `defaultSession`;
  - a regra S12 libera qualquer `new BrowserWindow` em `manager.js`, sem exigir `webPrefsForExtensionPage`;
  - o B4 da rodada 3 (regra CDP) continua pendente.
- **Correção:** ampliar a regex S1. S27: `/fromPartition\(\s*['"]{2}\s*\)/`. Exigir `webPrefsForExtensionPage` na mesma chamada em `manager.js`. Incluir a regra CDP.

### B6 (baixa, a confirmar): o download pode travar se o corte de 60 s chegar depois da resposta

- **Onde:** `src/main/extensions/download.js:256-280` e `:366-385`.
- **Cenário:** depois de `resolve` na resposta, o abort chama `req.abort()`. Se o `IncomingMessage` do Electron só emitir `aborted`, sem destruir o stream, o `it.next()` não termina e a análise fica pendurada para sempre. É negação de serviço local.
- **Correção:** em `readLimited`, fazer `Promise.race` de cada `read()` com uma promessa que rejeita no `abort`, e chamar `res.destroy()`.

### B7 (baixa): troca de arquivo entre `lstat` e leitura na instalação por pasta

- **Onde:** `src/main/extensions/package.js:191-202`.
- **Cenário:** um processo com escrita na pasta troca o arquivo por um link entre o `lstat` e o `readFileSync`. Um arquivo do usuário passa a fazer parte do pacote, e a extensão poderia enviá-lo para fora.
- **Correção:** abrir com `fs.openSync`, conferir que `fstat` tem o mesmo `ino`/`dev` do `lstat` e ler pelo descritor.

### B8 (baixa): memória e consistência

- **Onde:** `manager.js:199`: até 4 análises pendentes de até 200 MB cada ficam na memória. Também `manager.js:108-110`.
- **Detalhe:** reinstalar a mesma versão com arquivos novos (pasta) não recarrega nas sessões abertas, porque a comparação é só por versão. O disco fica novo e a sessão fica com a versão antiga até reiniciar.
- **Correção:** `MAX_PENDING` com teto em bytes. Em `apply`, comparar também o `treeHash`.

### I1 (informativo): leitura do protobuf CRX

`crx.js:125,127` usa o primeiro campo repetido, enquanto o protobuf diz que vale o último. Não há impacto: a
assinatura é conferida sobre os mesmos bytes que viram ID e conteúdo, e o Chromium nunca recebe o CRX, só a pasta
já extraída com manifest regravado. Nenhum caminho foi encontrado para instalar CRX forjado, ID trocado ou pacote da
loja sem a prova da Web Store.

## Resumo

| Severidade | Itens |
|---|---|
| Alta | A1 (S28 contornável) |
| Média | M1 (página de fundo MV2 sem trava, S14) |
| Baixa | B1 (ws/wss, a confirmar), B2, B3 (a confirmar), B4, B5, B6 (a confirmar), B7, B8 |
| Info | I1 |

## Situação das correções (dev-extensoes, 2026-12-09)

| Achado | Situação | O que mudou | Teste |
|---|---|---|---|
| A1 | **Corrigido** | `manifest.js`: `strictList` recusa o pacote (`ManifestError`) se a lista não for de textos, se algum item tiver mais de 512 caracteres ou se houver mais de 200 itens. Mais de 100 content scripts também recusa. Nada é truncado. `isBroadHostPattern` passou a ignorar a porta e as maiúsculas (`<ALL_URLS>`). Agora são amplos: `*`, `*.<rótulo único>` (TLD, `xn--`, números), `*.<2º nível>.<país>` (`co.uk`, `com.br`, `gov.au`…), esquemas estranhos, `file:` e qualquer padrão que não dê para interpretar. `mainWorld`/perigos olham todos os scripts, e um `world` desconhecido conta como MAIN. | `test/auditoria-rodada4.test.js` "A1" (todos os casos da sonda + extras) |
| M1 | **Corrigido (as duas medidas)** | Só MV3: `background.page`/`scripts` são recusados. `security.js`: `isExtensionBackgroundContents` + `hardenExtensionBackground`, aplicados em `web-contents-created` a todo webContents `backgroundPage`/`remote`, negam `window.open` e prendem a navegação a `chrome-extension://<mesmo id>/`. | unit "M1" + e2e "auditoria rodada 4" (MV2 recusado) |
| B1 | **Corrigido** | `blockedHostPatterns` inclui `ws://` e `wss://`, cada um com a variante `*.`. | e2e "hosts bloqueados": WebSocket para host bloqueado falha em A e abre em B |
| B2 | **Corrigido** | `reapply` em conta parada roda `apply(id, {load:false})`, que só descarrega o que saiu. | e2e "auditoria rodada 4" (conta parada → 0 extensões na sessão) |
| B3 | **Corrigido (defesa extra)** | Medido: o Electron 45 já recusa `chrome.tabs.update({url})` para `file:`/`data:`/`chrome:`, e o e2e passa mesmo sem a guarda. Mesmo assim entrou `stopDisallowedNavigations` (`did-start-navigation` → `stop()` adiado um tique) nas contas, popups e janelas de extensão. O `stop()` síncrono dentro do evento derrubou o processo principal. | unit "B3" + e2e (`tabs.update` para o mesmo site funciona; `file:`/`data:`/`chrome:` não saem da página) |
| B4 | **Corrigido** | Atualização de extensão instalada pela loja exige `storeSigned`. Versão menor que a instalada entra em `danger`, o que exige a confirmação dupla. As contas ligadas continuam, e o relatório avisa "Continua ligada em N conta(s)…". | unit "B4/B8" (gerenciador com Electron falso) |
| B5 | **Corrigido** | `check-security`: S26 para `http(s).get/request`, `http2.connect`, `tls.connect`, `net.connect/createConnection`, `dgram`, `XMLHttpRequest`, `EventSource`, `sendBeacon` fora de `download.js`. S27 para `fromPartition('')`/`fromPartition()`/`defaultSession.loadExtension`. S18 para CDP fora de `optimizer.js` (B4 da rodada 3). Em `manager.js`, cada `new BrowserWindow` precisa de `webPreferences: webPrefsForExtensionPage(`. | `node scripts/check-security.js` |
| B6 | **Corrigido** | `readLimited` faz `Promise.race` de cada leitura com o corte. O `sessionFetcher` destrói a resposta no abort. | unit "B6" (corpo que nunca termina) |
| B7 | **Corrigido** | `readSameFile`: lê pelo descritor e confere `ino`/`dev`/tamanho do `fstat` contra o `lstat`. | unit "B7" |
| B8 | **Corrigido** | Pendentes: no máximo 4 e 256 MB, saem as mais antigas. A sessão guarda "versão#treeHash"; reinstalar a mesma versão com outros arquivos recarrega. | unit "B8" (teto de pendentes) |
| I1 | Documentado | Sem impacto (assinatura sobre os mesmos bytes; o Chromium recebe só a pasta). | — |

Extra encontrado no e2e: o Chromium reserva nomes de arquivo que começam com `_` e avisava ao carregar
`__multideck_compat_shim.js`. Os arquivos da compatibilidade passaram a se chamar `multideck_compat_sw.js` e `multideck_compat_shim.js`.
