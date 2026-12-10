# Segurança do IdleX — critérios de aceite

Cada item tem um teste; o mestre só fecha uma versão com todos verdes.
Coluna **Fase** = quando o item passa a valer (ver [ROADMAP](ROADMAP.md)).

## Princípios

- **Nada sai da máquina** além do tráfego dos próprios jogos: sem telemetria, sem ID de máquina, sem contadores.
- **Credenciais e cookies ficam locais**, cifrados pelo Chromium, cada conta numa partição isolada; o backup leva só
  configurações (nunca `Partitions/`).
- **Sem portas de depuração** nem inspetor no app distribuído; nada de firewall de entrada; o UA dos jogos não
  identifica o app.
- **Extensões de terceiros** começam desligadas, por conta, com relatório de permissões e hosts bloqueados.

## Requisitos

| # | Requisito | Teste | Fase |
|---|---|---|---|
| S1 | **Zero tráfego próprio.** Com configuração padrão só saem requisições para os sites que o usuário abriu nas contas. | E2E: app aberto sem contas por 8 s com `--log-net-log` → 0 URLs; teste de controle prova que o log registra o jogo quando há conta. | 1 ✅ |
| S2 | Qualquer rede própria futura (update, alertas) é opt-in e aparece na tela "O que sai deste computador". | Unit: lista de destinos do wrapper `net` = lista exibida. | 2 |
| S3 | Nenhum identificador de máquina (MachineGuid, UUID de hardware, MAC, hashes). | Lint/grep no CI = 0 ocorrências. | 1 |
| S4 | O main nunca faz requisição com cookies de partição de conta. | Unit no wrapper de rede (`credentials: "omit"`). | 2 |
| S5 | Nenhum cabeçalho extra ou UA identificando o app enviado aos jogos. | Unit: nenhum `onBeforeSendHeaders` que adicione cabeçalhos. | 1 |
| S6 | **Uma partição `persist:acct-<uuid>` por conta**, 1:1, nunca compartilhada com outra função. | E2E: cookie gravado na conta A não aparece na conta B. | 1 |
| S7 | Cofre (se existir) = `safeStorage` + senha mestra (scrypt/Argon2id + AES-256-GCM), auto-lock, limpa a área de transferência em ≤30 s. | Unit: `vault.json` não contém a senha nem em base64. | 3 |
| S8 | Preenchimento só por clique, só https, host exato, sem enviar o formulário. | E2E com página http/outro host → recusa. | 3 |
| S9 | Senha nunca vai ao renderer nem a logs. | E2E: senha plantada, grep na pasta de dados (fora o cofre) = 0. | 3 |
| S10 | Exportação cifrada com senha do usuário, ou exporta só configurações (sem `Partitions/`). | Unit: token plantado no localStorage não aparece no arquivo. | 2 |
| S11 | O app não lê cookies/localStorage/IndexedDB das contas (exceto sondas booleanas documentadas). | Grep + revisão do agente `seguranca`; `check-security`: `debugger`/`sendCommand` só em `main/optimizer.js` (única exceção: o nome da permissão `'debugger'` na lista de perigos de `manifest.js`) e nenhuma string de método CDP de leitura (`Runtime.`, `Network.`, `Storage.`, `DOMStorage.`, `IndexedDB.`, `Page.`, `Target.`) em lugar nenhum. | 1 |
| S12 | Todas as `webPreferences`: `contextIsolation`, `sandbox`, `!nodeIntegration`, `!webviewTag`, `webSecurity`. | Unit: fábrica única de webPreferences testada; lint proíbe `new BrowserWindow` fora dela. | 1 |
| S13 | Permissões por allowlist mínima; dispositivos USB/HID/serial negados. | E2E: página pede câmera/geo → negado. | 1 |
| S14 | `setWindowOpenHandler` em todo webContents; `will-navigate` bloqueia esquemas não-http(s); a UI não navega. Popup de conta só até 5 s depois de um clique/tecla real nela e nunca com as contas estacionadas; nasce escondido, e o de `about:blank` só aparece se navegar para destino permitido em 5 s (senão fecha: `document.write` não vira tela falsa). | E2E com `window.open('file:///…')`; unit `auditoria-rodada5.test.js`; e2e `rodada5.spec.js`. | 1 / 2 ✅ |
| S15 | Downloads só com gesto do usuário; executáveis/scripts bloqueados. | Unit na regra de extensões de arquivo. | 2 |
| S16 | IPC: remetente verificado (só a janela da UI), canais por allowlist, payload validado. | Unit: chamada de outro webContents → rejeitada. | 1 |
| S17 | CSP estrita na UI: `default-src 'self'`, sem `unsafe-inline`/`unsafe-eval`, sem `connect-src` remoto. | Unit: lê o `<meta>` CSP do index.html. | 1 |
| S18 | **Nenhuma porta de depuração** no build de produção (nem por arquivo, nem por variável). "Produção" = `!DEV` (`isDevBuild`: constante `RELEASE` gravada no empacotamento + `isPackaged` + `process.defaultApp`), não só `app.isPackaged`, que muda com o nome do exe. | Grep + verificação de `app.commandLine` no E2E; `check-security` (isPackaged só em `isDevBuild`); unit `build.test.js`/`check-security.test.js`. | 1 / 2 ✅ |
| S19 | Fuses: RunAsNode off, NodeOptions off, NodeCliInspect off, CookieEncryption on, AsarIntegrity on, OnlyLoadAppFromAsar on, GrantFileProtocolExtraPrivileges off. | `npx @electron/fuses read` no build. | 2 |
| S20 | Sem regra de firewall de entrada. | Revisão do manifesto do instalador. | 2 |
| S21 | Extensões: instalação manual, CRX3 verificado (assinatura do desenvolvedor sobre os dados assinados + ID = sha256 da chave; pela loja também a prova da Web Store e ID igual ao pedido), sem auto-update, aviso de permissões, carregadas só nas partições das contas onde foram ligadas (nunca na `defaultSession`), cada uma nasce desligada. | `test/extensions.test.js` (CRX/ID/adulterado) + `e2e/extensoes.spec.js` (A roda, B não; desligar remove; reinício). | 3 ✅ |
| S26 | A única rede própria é o download da loja, por clique: `clients2.google.com` → só `*.googleusercontent.com`/`*.gvt1.com`/`*.google.com` (https, porta 443), `credentials:'omit'`, sessão em memória, 60 s, 30 MB. | Unit com fetch falso; check-security (fetch/`clients2` só em `download.js`); E2E S1 de rede zero continua passando. | 3 ✅ |
| S26b | Verificação de atualização da loja (`response=updatecheck`, só `clients2.google.com`, sem seguir redirecionamento, mesma sessão em memória sem cookies, 30 s, 256 KB): no máximo 1×/dia ou por "Verificar agora", **só se houver extensão da loja instalada**, nunca durante "Pausar tudo", desligável no ⚙. Versão nova é baixada e analisada antes de aparecer; nunca instala sozinha; aplicar exige a prova da loja (B4) e confirmação dupla se houver perigo. | Unit (parser, agenda, fetch falso); código em `download.js` (check-security sem exceção nova); E2E S1 continua passando. | 3 ✅ |
| S28 | Extensão por pasta com atualização automática: a origem é guardada pelo main (a UI nunca manda caminho); mudança sem acesso novo reinstala pelo mesmo pipeline (manifest estrito, limites, cópia atômica); permissão/host novo, perigo novo, `world: MAIN` novo ou versão menor ficam **pendentes** até o usuário confirmar. | Unit (decisão); E2E `ext-atualizacao.spec.js`. | 3 ✅ |
| S27 | Extensão sem acesso a `file://` (`allowFileAccess:false`); páginas da extensão em janela filha na partição da conta, sandbox, sem preload, navegação só `chrome-extension://<id>/` + https do site da conta, sem `window.open`. | Unit (`isExtensionPageNavigationAllowed`, prefs) + E2E (partição certa, navegação presa) + check-security. | 3 ✅ |
| S28 | Hosts amplos (`<all_urls>`, `*://*/*`, `file://`, `*.tld`) e permissões `debugger`, `cookies`, `webRequest(Blocking)`, `proxy`, `nativeMessaging`, `management` exigem confirmação dupla; `world: MAIN` mostra aviso. | Unit (manifest + IPC) + E2E (sem `confirmDanger` → recusa; UI exige caixa + 2º clique). | 3 ✅ |
| S29 | Pacote endurecido: unzip sem caminhos fora da pasta, sem links/ZIP64/criptografia/duplicados, limites de tamanho e quantidade; gravação atômica; `treeHash` conferido a cada carga. | Unit com ZIPs maliciosos e arquivo alterado. | 3 ✅ |
| S30 | Bloqueio de hosts por extensão (`blockedHosts`, ≤ 32 hostnames válidos) via `onBeforeRequest` cancel nas contas onde ela está ligada; nunca `onBeforeSendHeaders`. | Unit (saneamento) + E2E (A bloqueado, B não). | 3 ✅ |
| S31 | Camada de compatibilidade só preenche APIs ausentes, sem rede nem janelas, e não altera arquivos do autor. | Unit (shim não sobrescreve o que existe) + E2E (SW com `chrome.windows` no topo responde). | 3 ✅ |
| S22 | Nenhum conteúdo remoto vira HTML/JS executável. | Grep + revisão. | 1 |
| S23 | Atualização só com pacote assinado. | Revisão do pipeline. | 2 |
| S24 | Início com o Windows desligado por padrão; quando ligado pelo usuário (pela UI, com confirmação nativa), só `--hidden` como argumento e só no app empacotado (em desenvolvimento não mexe no registro). Janela de estacionamento nunca fica sobre uma tela (reposicionada a cada mudança de monitores). Segundo plano (bandeja, estacionamento, `powerSaveBlocker`) não faz rede nem abre porta. | Unit no default do config e em `loginItemSettings`; e2e `segundo-plano.spec.js`. | 1 / 2 ✅ |
| S32 | Backup de configurações (rodada 6) nunca leva credenciais: sem ids de conta (= nome da partição), cookies, armazenamento, tokens, logins, arquivos de extensão nem início com o Windows; URL sem usuário/senha, sem `#fragmento` e sem parâmetros com cara de credencial (`token`, `session`, `key`, `auth`…). Caminhos de arquivo só nos diálogos nativos do main (os canais `settings:export`/`settings:import` não aceitam dados); importar passa pelo `sanitizeConfig`, mostra resumo, pede confirmação nativa e dá partição nova a cada conta (login refeito). Alertas são `Notification` local, sem rede. | Unit (`test/rodada6.test.js`) + e2e `rodada6.spec.js` (arquivo exportado sem ids/`acct-`/cookie). | 2 ✅ |
| S25 | Automação (fase 4) desligada por padrão, com ritmo humano e respeito aos termos de cada jogo; nunca burla captcha/anti-bot. | Revisão do agente `seguranca`. | 4 |
