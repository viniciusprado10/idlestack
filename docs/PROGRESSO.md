# Progresso — quadro do agente mestre

## Versão 1.3.8 — 2026-12-23 (anúncios no registro; "offline (reprise)")

**Pedido**: a 1.3.7 parecia não ter resolvido as lives de Digimon; suspeita dos anúncios.

**O que o registro mostrou**: em 2h20 a z_mtp travou uma vez e voltou sozinha depois da recarga; lo8pzera e
starkrevenger estavam offline (conferido nas páginas). A Twitch toca a gravação do dia anterior no canal offline, o
que parece ao vivo. O registro não dizia nada sobre anúncios.

**Feito**
1. Sonda: `ad` = existe o selo de anúncio do player da Twitch (só a existência do elemento).
2. Registro: "anúncio na tela" / "anúncio acabou (cerca de N s)"; a linha de travada diz se foi durante um anúncio
   ou quanto tempo depois dele (até 2 min). Precisão de 15 s; anúncio de reprise não entra.
3. Janela Lives: "offline" e "offline (reprise)" no lugar de "encerrada" quando a página diz que o canal está offline.
4. Testes: `test/lives.test.js`, `test/live.test.js`, `e2e/lives-janela.spec.js`.

## Versão 1.3.7 — 2026-12-22 (lives "encerradas" com o canal no ar)

**Pedido**: as lives continuam aparecendo como encerradas sem ter acabado; fechando e abrindo à mão, a live está no ar.

**O que o registro mostrou**: lives diferentes paravam no mesmo instante, muitas vezes logo depois de o jogo carregar
ou recarregar, com o vídeo existindo mas sem dados decodificados. O processo de GPU do app passava de 100% de um
núcleo.

**Causa (reproduzida)**: o vídeo era decodificado no processo de GPU, um só para o app inteiro. Com 5 páginas
desenhando pesado, 3 lives reais da Twitch pararam em ~5 s e não voltaram, nem depois de recarregar. Esconder as
lives não resolve. Com a decodificação dentro da página, as mesmas 3 lives andaram sem parar sob a mesma carga.

**Feito**
1. `main.js`: `disable-accelerated-video-decode` (o vídeo é decodificado no processo da própria página). Vale para
   todas as páginas do app; custa um pouco de CPU por live.
2. Sonda (`live.js`): `air` = a página da Twitch mostra o canal no ar, offline, ou não dá para saber (na Kick, sempre
   "não sei"). Só a existência do elemento, nenhum texto.
3. `LiveWatch`: canal no ar com o player parado nunca é encerrado (recarrega de novo com espera crescente, até 4 min);
   canal offline encerra sem recarregar e não conta como "ao vivo" quando a Twitch reprisa um vídeo antigo.
4. Testes: `test/lives.test.js`, `test/live.test.js` e `e2e/lives-janela.spec.js` (player parado no ar, reprise).

## Versão 1.3.6 — 2026-12-18 (o jogo recarregou sozinho: aviso; Evo Assistente 1.0)

**Pedido**: a extensão do Digimon "não funciona pra nada"; quando o jogo recarrega, ele sai da Tela de descanso.
Queria que ela voltasse para uma caçada e ligasse o Descansar. Voltar à caçada sozinho (trocar de zona e ligar o
Auto-Farm sem clique) vai contra os termos do jogo (bots, seção 10); o usuário escolheu ficar só com o descanso e
que o IdleStack avise a desconexão.

**Feito**
1. `accounts.js`: `selfReload` — carregamento da página sem o IdleStack pedir (`rt.expectNav` marcado ao abrir,
   Recarregar, tentar de novo, reabrir após queda, trocar o endereço, voltar/avançar) e sem clique/tecla nos
   últimos 5 s = o jogo recarregou sozinho → evento `recarregou-sozinha` no registro.
2. `alerts.js`: `noteEvent(id, 'reloaded')` (acontecimento pontual: não muda o estado, não gera "voltou", repete
   respeitando o intervalo); aviso "<conta>: o jogo recarregou sozinho". `notify-ntfy.js`: chave `reloaded` no
   celular (ligada por padrão; formulário antigo sem a chave continua válido).
3. Extensão `extensoes/evo-assistente` 1.0.0 reescrita: um arquivo (`src/descanso.js`), sem permissões. O jogo
   publica `window.__eiwVideo.descanso()` no seu modo `?video` (a mesma função do botão Descansar; o modo não muda
   mais nada — conferido no código público do jogo). A extensão põe `?video` no endereço sem recarregar e chama
   `descanso(true)` 8 s depois de o mundo carregar, uma vez por carregamento, e não se houve clique/tecla real nos
   últimos 2 min. Painel, caçadas, mercado e wiki saíram (com os testes deles).
4. Testes: `test/recarga-sozinha.test.js`, `test/ext-evo-descanso.test.js`, `e2e/ext-evo-descanso.spec.js`
   (jogo falso: descanso liga, recarga do jogo avisa, Recarregar do IdleStack não).


## Versão 1.3.5 — 2026-12-17 (contador de lives por conta)

**Pedido**: ver, sem abrir a janela Lives, quantas lives cada jogo tem configuradas, abertas e de fato ao vivo
("6/4/2"). As notas de estudo do outro app (docs/re, só comportamento) não registram o formato do contador; a
ideia e o formato são do usuário. As lives já rodavam sem a janela aberta (janela fora da tela desde a 1.2.0).

**Feito**
1. `shared/lives.js`: `tallyLives(snapshot)` → por conta e total { configuradas, abertas, ao vivo } e a aba da
   plataforma com mais lives ao vivo/abertas; `liveTallyText` → "6/4/2" e a explicação.
2. `main.js`: `livesTally` no estado da UI; `app:openLives` aceita `{ accountId }` (validado em `ipc.js`) e abre a
   janela Lives nessa conta e aba.
3. UI: selo `📺 6/4/2` na conta (verde com alguma ao vivo, dica com a explicação, clique abre as lives da conta);
   botão "📺 Lives 6/4/2" com o total.
4. Testes: `test/lives.test.js` (contagem, textos, validação) e `e2e/lives-janela.spec.js` (selo, botão, clique).


## Versão 1.3.4 — 2026-12-17 (live travada não vira "encerrada"; lives no registro)

**Problema**: lives da Twitch travavam e o IdleStack as dava como encerradas estando no ar (4 amostras de 15 s sem
o vídeo andar = encerrada, descarregada por 5 min). Conferido no navegador: na Twitch atual a sonda acha o vídeo e o
tempo dele anda; o que faltava era tratar o player travado. Não havia registro das lives.

**Feito**
1. `shared/lives.js` `LiveWatch`: N amostras paradas → recarrega a página uma vez (`reload`); só depois de mais N
   paradas é encerrada; voltar a andar renova a chance. `sampleIssue(raw)`: motivo legível.
2. `main/live.js` sonda: prefere o maior vídeo tocando (um vídeo parado maior — prévia/anúncio — não engana).
3. `main/lives.js`: recarrega quando o `LiveWatch` pede; `onEvent` registra na conta de jogo aberta, ao vivo,
   travou, recarregando (com o motivo), encerrada, volta de raid, página caída e recarga por RAM (tipo "live").
4. Testes: `test/lives.test.js`, `test/live.test.js` (sonda com document falso) e `e2e/lives-janela.spec.js`.


## Versão 1.3.3 — 2026-12-15 (Modo jogo para de congelar conta cuja conexão cai)

**Causa achada com o registro da 1.3.2**: com o Modo jogo ligado, a conexão socket.io do Evolution Idle World caía
e reabria a cada 3–6 s (cerca de 75 vezes em 4 min) até o jogo recarregar na tela de login; com o modo desligado, uma
conexão só durou mais de meia hora. O servidor desiste da página congelada (2 s de cada 3).

**Feito**
1. `gamemode.js`: `countReconnect` (4 conexões em 60 s; abertas a menos de 1 s uma da outra contam uma vez) e
   `GameModeController.noteConnection(id)`: só conta com a conta no ciclo; no limite, a conta entra em `exempt`,
   retoma na hora, solta o depurador e não congela mais até fechar o app (sem desenhar e prioridade baixa
   continuam; `planTarget` ganhou `exempt`). `cycling()`/`info().cycling` não contam a conta liberada.
   `forget(id)` ao remover a conta.
2. `main.js`: as conexões/erros de conexão do registro de eventos vão para `noteConnection`; a liberação vira um
   evento "modo-jogo" na conta com quantas quedas e em quantos segundos.
3. Testes: 3 novos em `test/gamemode.test.js`; e2e em `e2e/registro-eventos.spec.js` (servidor que derruba o
   WebSocket: a conta sai do congelamento e o registro explica).


## Versão 1.3.2 — 2026-12-14 (registro de eventos por conta)

**Problema**: o Evolution Idle World desconecta e volta para a tela de login sem dar para saber a causa (o token do
jogo fica no localStorage, então um reinício sozinho não deveria deslogar). Não havia nenhum registro.

**Feito**
1. `src/main/eventlog.js`: `EventLog` em memória (300 por conta, 200 gerais) + `userData/eventos.log` (JSONL, gira
   acima de 1 MB para `.1`, recarregado ao abrir), repetições em até 2 s agrupadas (×N), `safeUrl` sem consulta,
   fragmento e usuário/senha, `formatEvents` para copiar.
2. `accounts.js` (`onEvent`): ligada, desligada, carregou (com HTTP ≥ 400), rota (SPA, só se o caminho muda),
   falha ao carregar, caiu (motivo/código), desistiu, travou/voltou, recarregar, reiniciada, e conexões WebSocket
   da página da conta (`webRequest.onCompleted`/`onErrorOccurred`, só observam; filtradas pelo `webContentsId`).
3. `main.js`: otimização (leve/reinício, manual/automática, MB antes→depois), dados limpos, Modo jogo e Pausar tudo
   (pela mudança de estado), `powerMonitor` (suspensão, bloqueio de tela), app aberto/fechado.
4. UI: "📜 Registro de eventos" no ⋯ da conta; diálogo com lista colorida (quedas em vermelho, recargas em
   laranja, conexões em verde, gerais em roxo), filtro "só desta conta", Atualizar, Copiar tudo, Abrir pasta.
5. Testes: `test/eventlog.test.js` e `e2e/registro-eventos.spec.js` (servidor WebSocket que derruba a conexão).

## Versão 1.3.1 — 2026-12-14 (link de live no jogo → Lives da conta)

**Problema**: clicar numa live da Twitch/Kick dentro de um jogo não fazia nada (popup para outro site é negado);
para ganhar pontos era preciso copiar o canal para a janela Lives à mão.

**Feito**
1. `shared/lives.js`: `liveFromUrl` (twitch.tv, www./m.twitch.tv, `player.twitch.tv/?channel=`, kick.com,
   www.kick.com, `player.kick.com/<canal>`; só https sem porta/usuário; caminhos reservados recusados; nos e2e só as
   bases locais), `isLiveSite`, `addLiveFromLink` (entra ligada e sem som / religa / já estava / limite de 30) e
   `liveLinkNote`.
2. `security.js` `hardenAccountContents({ onLiveLink })`: no `setWindowOpenHandler` e no `will-navigate` do quadro
   principal, com gesto real recente (mesma trava M2 dos popups), o link é entregue ao main e negado/cancelado: o
   jogo fica onde está. Subquadros e sem gesto: nada muda.
3. `main.js` `onGameLiveLink`: ignora contas navegando na própria Twitch/Kick e contas "Live (Kick)" antigas; grava
   na lista da conta, replaneja e abre a janela Lives na conta/aba/live (`lives-focus`; janela nova pega o pedido em
   `lives:state`). A live roda na partição da conta (login e pontos dela). Nenhum canal novo do renderer para o main.
4. Janela Lives: aviso em `#lv-note` (15 s).
5. Testes: `test/live-link.test.js` (34) e `e2e/live-link.spec.js` (sem clique não entra; popup → Twitch; navegação →
   Kick com a janela já aberta em outra conta; repetido não duplica; jogo continua em `/jogo`; partição da conta).

**Validação**: vitest 635/635, check-security ok, e2e lives/rodada5/live-link ok.

## Versão 1.3.0 — 2026-12-12 (🎮 Modo jogo)

**Problema**: com o IdleStack minimizado os jogos seguiam a todo vapor (throttling desligado de propósito +
estacionamento fora da tela) e deixavam outro jogo pesado mais lento (CPU e placa de vídeo).

**Feito**
1. Botão **🎮 Modo jogo** na barra (estado ligado/desligado) com dica ⓘ (title + `aria-describedby`, abre por clique,
   foco ou teclado e tira as views da frente enquanto aberta), **Ctrl+Shift+G** e item na bandeja.
2. ⚙: ligar sozinho ao minimizar/ir para a bandeja e desligar ao voltar (padrão ligado); ciclo congelado/rodando
   (padrão 2 s / 1 s; 1–10 s e 0,5–5 s). Por conta: "Rodar sempre normal (fora do Modo jogo)" no diálogo e no menu.
3. Mecânica (`src/main/gamemode.js`, CDP em `optimizer.js`):
   - CPU: `Page.setWebLifecycleState` frozen/active em ciclos desencontrados. **Medido no Electron 45.6.2: com
     `backgroundThrottling:false` o Chromium ignora o congelamento** (CPU igual); a saída é ligar
     `setBackgroundThrottling(true)` só durante o congelamento e desligar logo depois de retomar (timers normais no
     ciclo rodando, sem o estrangulamento intenso de página escondida). O congelamento também esconde a página para o
     compositor: a view à vista é escondida/mostrada ao retomar para voltar a desenhar.
   - Placa de vídeo: estacionadas e no modo, as views das contas ficam invisíveis (`setVisible(false)`: rAF ~1–2/s,
     timers normais). Esconder a janela de estacionamento **não** corta quadros (medido: rAF segue ~80/s);
     `webContents.stopPainting` só vale para renderização offscreen.
   - Prioridade: pids da página e iframes → `PRIORITY_BELOW_NORMAL`; restaurada ao sair.
   - Lives: sem congelar e sem parar de desenhar (vídeo/pontos), só prioridade baixa. Contas "Rodar sempre normal":
     nada muda.
   - Segurança no fechamento: desligar, pausar, recriar, sair → página retomada antes (`beforeClose`, ≤ 1 s);
     otimização segura a conta (`hold`); depurador ocupado/DevTools → a conta fica fora do ciclo.
   - Detectores: "travou" (`unresponsive`) ignorado e otimização automática pulada nas contas em ciclo.
4. Medição (`e2e/modo-jogo.spec.js`, página com loop de CPU + rAF): por conta de jogo **~64% → ~22% de um núcleo
   (queda de ~65%)**, conta "normal" ~64% → ~64%; relógio por `Date.now` = tempo real (12 598 ms em 12 605 ms);
   minimizado com o modo, rAF ~2/s; depois de sair: depurador solto, prioridade normal, `freeze` = `resume`, CPU e
   rAF de volta. O Playwright liga a emulação de foco do DevTools em toda página e com ela **nada congela**: a
   medição sobe o Electron sem Playwright e fala com o main pelo inspetor do Node (só em desenvolvimento).
5. Segurança: S38 e exceção estreita em S11; `check-security` com a linha exata do método e de `setPriority`.
6. Testes: `test/gamemode.test.js` (28), e2e `modo-jogo.spec.js` (3); `segundo-plano.spec.js` mede o segundo plano
   com o "ligar sozinho" desligado.

**Pendente**: medir com um jogo real e com GPU (contador da placa de vídeo do Windows) num PC com outro jogo aberto;
GPU process compartilhado do Electron não tem a prioridade alterada (afetaria a UI); release 1.3.0.

## Versão 1.3.0 — visual novo e "Verificar atualizações"

- Ícone novo: pilha de placas em diagonal (roxo, verde-lima, fundo quase preto), gerado por `src/main/icon.js` para app, instalador, bandeja e site.
- Paleta preto/roxo/verde-lima com detalhes brancos no app, na janela Lives e no site.
- Barra lateral: grupos em caixas com a cor do grupo, contas em linhas compactas com estado colorido, botão "⋯" em
  grupos e contas (focar, ligar/desligar, recarregar, otimizar, editar, remover; no grupo: mostrar só ele, ligar/desligar
  as contas, renomear, remover), com teclado (setas, Home/End, Esc). O menu do botão direito continua.
- Configurações: botão "🔄 Verificar atualizações agora" (consulta na hora, no máximo 1×/10 s, nunca pausado).
- Referências a IdleX que ficam por compatibilidade: cópia IdleX-Setup.exe na release (1.0.x), migração da pasta
  antiga, limpeza do item antigo de iniciar com o Windows e o filtro do user-agent.

## Versão 1.2.1 — 2026-12-12 (Otimizar de verdade)

- O botão 🧹 de cada conta e o "Otimizar todas" passam a reiniciar a conta num processo novo (modo completo), que
  libera a memória acumulada pelo jogo; a limpeza leve liberava só ~20 MB. Confirmação nativa com "Não perguntar de
  novo" (`optimizeNoAsk`); em "Otimizar todas" a conta em foco é a última. A leve continua no modo automático e na API.
- Testes: 572 unitários; e2e novo do botão (cancelar, confirmar, não perguntar de novo) e "Otimizar todas" em modo completo.

## Versão 1.2.0 — 2026-12-11 (lives da Twitch e janela de Lives)

**Feito** (pesquisa e decisões em `docs/plano-lives.md`)
1. Termos da Twitch lidos (ToS: sem acesso por meios automatizados; Diretrizes: sem viewbotting nem trapaça de
   Drops/pontos de canal) → mesma decisão da Kick: só assistir com a página aberta, nada clicado sozinho.
2. Janela própria **📺 Lives** (`src/renderer/lives.*`, preload mínimo `src/preload/lives.cjs`, allowlist
   `LIVES_VALIDATORS`): conta de jogo, abas Twitch | Kick com contadores, Ligar/Desligar tudo por aba, lista com
   estado/RAM/liga-desliga/remover/arrastar, Ordem e reserva, "Lives abertas/total", barra (recarregar, som,
   endereço, estado explicado, pontos, login, abrir no navegador), rodapé (adicionar, copiar lista, consumo).
3. `src/shared/lives.js` (validação por plataforma, plano de abertas com limite global/por conta, reserva,
   encerradas) e `src/main/lives.js` (`LiveManager`: views na partição da conta, janela fora da tela, sonda,
   raid, RAM, pausa). Sonda ampliada: saldo de pontos e "logado" (S37).
4. Migração: contas "Live (Kick)" antigas seguem funcionando; botão para trazer os canais para uma conta de jogo.
5. Segurança: S16/S37 atualizados; `check-security` com regras novas para `main/lives.js` e `webPreferences` do main.
6. Testes: `test/lives.test.js` (34) e `e2e/lives-janela.spec.js` (Twitch/Kick falsas locais).

**Pendente**: teste manual em twitch.tv/kick.com reais (seletores de pontos/login da Kick), backup das listas de
lives, qualidade mínima de vídeo, release 1.2.0.

## Rodada 11 — 2026-12-10 (lives da Kick)

**Feito** (plano e pesquisa em `docs/plano-lives.md`)
1. Termos da Kick lidos: ToS 1.4(b) proíbe acesso por "sistema automatizado" e as Diretrizes da Comunidade proíbem
   bots e inflar métricas/pontos → **sem clique automático do bônus e sem a extensão Live Assistente**.
2. Conta "Live (Kick)" (`src/shared/live.js`, `src/main/live.js`): diálogo com tipo Jogo/Live e lista de canais,
   validação na UI/IPC/config, URL montada no main, sem som por padrão, troca de canal offline (sonda fixa em mundo
   isolado: vídeo existe/tocando/tempo andando), todos offline → `about:blank` e reconfere em 5 min, volta ao canal
   após raid (sem entrada do usuário há 2 min), reserva há 15 min → tenta o primeiro. Célula: canal e estado.
3. Segurança: S37; `check-security` limita `executeJavaScript*` à linha da sonda e `IDLEX_E2E_KICK_SERVER` à guarda DEV.
4. Testes: `test/live.test.js` (13) e `e2e/lives.spec.js` (canal falso local; troca, estado, Pausar tudo).

**Pendente**: qualidade mínima de vídeo; pontos/tempo assistido no painel; teste manual em kick.com real; release.

## Rodada 10 — 2026-12-10 (nome novo: IdleStack, versão 1.1.0)

**Feito** (plano em `docs/plano-idlestack.md`)
1. Troca IdleX → **IdleStack** em app (productName, executável, atalho, appId e AppUserModelID "IdleStack"), UI,
   bandeja, notificações, título do ntfy, backup, instalador `IdleStack-Setup.exe` (dist.js, release.yml), site,
   README, SECURITY.md, LICENSE e docs. UA do login Google: `IdleStack/1.0` (e `cleanUserAgent` tira `IdleStack/x`).
2. Migração: `IdleX` entra no topo de `LEGACY_DATA_DIRS` (mesmas regras: só pasta com `config.json` do app);
   "IdleX" em `LEGACY_LOGIN_ITEM_NAMES` (removido só se o exe estiver na pasta deste app).
3. Instalador: `nsis.guid` fixo no GUID do appId antigo "IdleX" → a 1.1.0 instala por cima da 1.0.x (mesma pasta,
   uma só entrada em "Aplicativos") em vez de criar um segundo app.
4. Transição do atualizador: o release.yml publica também `IdleX-Setup.exe` (cópia, `.sha256` com o nome antigo)
   para o aviso "Atualizar agora" da 1.0.x continuar funcionando.
5. Ícone novo (`src/main/icon.js`, `npm run icons`): 4 janelas em cascata e "zZ"; `site/icon.svg` e `favicon.png`.
6. Identificadores internos mantidos (partições `idlex-update`/`idlex-ntfy`/`multideck-download`, formato de backup,
   variáveis de teste): não aparecem para o usuário e trocar quebraria compatibilidade.

**Pendente**: renomear o repositório, testar o redirecionamento da API e dos downloads (ver o plano), release 1.1.0.

## Rodada 9 — 2026-12-10 (atualização com pergunta, avisos no celular, Pix com QR)

**Feito**
1. **Atualizar agora** (S34 ampliada, `src/main/app-download.js`): aviso "IdleX X disponível" com Atualizar agora /
   Depois / Ver novidades e barra de progresso. O main baixa só de `github.com/…/releases/download/vX.Y.Z/`
   (versão do próprio main, semver estrito), redirecionamento só para `release-assets.githubusercontent.com` /
   `objects.githubusercontent.com`, sessão em memória sem cookies, 300 MB, tempo limitado; SHA-256 precisa bater
   com o `.sha256` **e** com o `digest` do asset na API (obrigatório; sem ele, recusa e o usuário usa "Ver
   novidades"); confere de novo antes de abrir. Caixa nativa "Fechar o IdleX e instalar a versão X?" → instalador
   com `--updated /S --force-run` no evento `quit` (depois de contas e config); não → apaga. Authenticode: TODO em
   `verifyInstallerSignature`. Em DEV: executor falso e servidor falso por `IDLEX_E2E_UPDATE_SERVER`.
2. **Avisos no celular via ntfy** (S36, `src/main/notify-ntfy.js`): seção no ⚙ com tutorial, gerar/copiar tópico
   secreto, servidor próprio https, eventos escolhíveis, "não mostrar o nome", Enviar teste. POST com
   Title/Tags/Priority, sessão `idlex-ntfy` sem cookies, `redirect: 'error'`, 10 s, 1/conta/evento a cada 5 min e
   30/h, nada na pausa. Integrado ao `AlertTracker` (o flush agora devolve os eventos um a um); funciona mesmo com o
   aviso do Windows desligado.
3. **Pix**: QR (`src/assets/pix-qr.svg`, cópia do `site/`) e "Copiar código" (`app:copyPixCode`, constante
   `PIX_COPIA_E_COLA` em `links.js`) no "☕ Me paga um café?"; README com a imagem e o copia e cola.
4. `check-security`: exceções estreitas (execução de processo e `githubusercontent` só em `app-download.js`,
   `spawnInstaller` numa linha exata depois do retorno de DEV, `net.request` POST único em `notify-ntfy.js`,
   `ntfyPoster` numa linha do `main.js`, partição `idlex-ntfy`, variáveis de teste só com DEV).

**Testes**: `test/rodada9.test.js` (13) e `e2e/rodada9.spec.js` (servidor falso: aviso, hash errado recusado,
download conferido + executor falso, ntfy Enviar teste). Números na tabela abaixo.

## Rodada 8 — 2026-12-10 (auditoria de segurança independente + correções, versão 1.0.1)

**Achados e correções** (todos com teste; ver S19, S21, S23, S28, S30, S34, S35 em [SEGURANCA](SEGURANCA.md))
1. ALTA — fuses: a 1.0.0 saiu sem `EnableCookieEncryption`/`EnableEmbeddedAsarIntegrityValidation` e com
   `GrantFileProtocolExtraPrivileges` ligado (confirmado lendo o `IdleX.exe`). Corrigido no package.json; lista
   exigida em `app/scripts/fuses.js`; `check-security` confere o package.json e `dist.js` lê os fuses do executável
   empacotado (`@electron/fuses`) e falha se divergirem.
   **Migração de cookies (testada)**: perfil criado pelo `win-unpacked` da 1.0.0 (`--user-data-dir` de teste,
   conta com servidor local que grava cookie persistente) → banco `Cookies` com `value` em texto e
   `encrypted_value` vazio. Aberto pelo mesmo Electron 45.6.2 com o fuse de cifragem ligado: o cookie antigo foi
   lido (login preservado), um cookie novo foi gravado cifrado (`value` vazio, `encrypted_value` com 77 bytes) e
   os dois voltaram na reabertura. Ou seja: **ninguém perde o login ao atualizar**; os cookies antigos ficam em
   texto até o site regravá-los. **Voltar para a 1.0.0** depois de abrir a 1.0.1 perde os logins (o Electron sem o
   fuse não leu nenhum cookie do perfil) — avisado no README.
2. MÉDIA — endereço confiável: origem calculada no main (`did-navigate`/`did-navigate-in-page`) e mostrada na barra
   da célula (`🔒 host` / `⚠ host (sem https)`, IDN em punycode); popups com título fixo "endereço — conta"
   (`page-title-updated` bloqueado). `src/shared/origin.js`.
3. MÉDIA — manifest: hosts do Google (google.com, subdomínios, regionais e protegidos da S33) e `scripting` com host
   amplo/Google viram perigo (confirmação dupla).
4. MÉDIA — aviso de versão nova (`src/main/app-update.js`, S34): 1×/dia, ligado por padrão, desligável no ⚙,
   nada na pausa; exceção estreita no check-security; README "o que sai daqui".
5. BAIXA — migração da pasta antiga só com `config.json` na forma do app (`version: 1` + `accounts`); itens antigos
   de início com o Windows só removidos se apontarem para executável da pasta deste app.
6. BAIXA — acesso perigoso: caixa nativa do main ao instalar, atualizar e ligar numa conta; o `confirmDanger` da UI
   continua no IPC (compatível) mas não decide.
7. BAIXA — atualização automática por pasta: desligada por padrão em instalações novas (caixa no diálogo);
   instalações existentes mantêm a escolha (Evo Assistente segue igual).
8. BAIXA — downloads das contas sempre negados, aviso "⬇ download bloqueado" na célula.
9. BAIXA — app empacotado sai com qualquer argumento além de `--hidden` e `--updated` (este é passado pelo NSIS do
   electron-builder ao abrir depois de atualizar; conferido no template). Chromium aceita `-x` e `/x` no Windows.
10. INFO — `blockedHosts` documentado como redução de telemetria, não contenção (S30, README).
11. BAIXA — seleção de dispositivo Bluetooth/HID/serial/USB negada (contas, popups, sessão).
12. INFO — `denyByDefault` em todo webContents criado (sem janelas, navegação só http(s)/chrome-extension) antes das
    regras próprias.
13/14. INFO — UA do login Google e consulta diária da loja (IDs e versões → clients2.google.com) no README e no ⚙.
15. INFO — Evo Assistente: o jogo é a âncora de confiança (shadow root aberto, porta interceptável) em
    `docs/extensoes/evo-assistente.md`.
16. Processo — actions fixadas por SHA (checkout v4.4.0, configure-pages v5.0.0, upload-pages-artifact v3.0.1,
    deploy-pages v4.0.5, setup-node v4.4.0, attest-build-provenance v2.4.0); `.github/dependabot.yml` (npm em /app e
    github-actions, semanal).

**Discordâncias**: nenhuma de mérito. Ajustes: no item 9 `--updated` também é aceito (o instalador o usa); no item 4
o aviso abre `RELEASES_URL` (`/releases/latest`) e não a URL da tag, para nada da resposta virar endereço.

**Testes**: Vitest 509/509 (31 arquivos; novo `test/rodada8.test.js`) · Playwright 58 ok + 1 pulado + 1 instável
(o antigo "M3: Limpar dados" falhou na suíte e passou isolado) · check-security ok · `npm run dist` ok com a
checagem de fuses no `IdleX.exe` (1.0.1). Prova extra: uma cópia do `win-unpacked` com 1 byte do `app.asar`
alterado não abre ("ASAR Integrity Violation"); a original sai na hora com argumento extra (`--user-data-dir`).

**Pendências**: assinatura de código (S23); regra de firewall (S20) só por revisão.


## Rodada 7 — 2026-12-10 (atualização de extensões + IdleX + release 1.0.0)

**Feito**
- Atualização de extensões: pasta local reaplicada sozinha quando muda (com revisão se pedir permissão/host novo);
  extensão da loja só avisa que há versão nova (nunca atualiza sozinha).
- App renomeado para **IdleX** (`idlex`, AppUserModelID `IdleX`, UA do login Google `IdleX/1.0`).
  Pasta de dados `MultiDeck`/`meu-deck` (ou a provisória) → `IdleX` sem perder contas/sessões (`src/main/migrate.js`; uma pasta
  nova vazia criada antes da migração vai para o lado). Item de início com o Windows com o nome novo; os itens
  antigos são removidos. O limpador de UA também tira `IdleX/x` e o nome provisório da mesma rodada (com espaço); o nome provisório foi
  trocado porque já existia outro produto com ele.
- Ícone novo e original (janelas empilhadas + "X" de duas hastes, degradê da UI): `src/main/icon.js` gera SVG, PNG 16–512 e
  `.ico` multi-tamanho sem dependências (`npm run icons`). Usado na janela (barra de tarefas em dev deixa de mostrar
  o ícone do Electron), bandeja, notificações, logo da barra de ferramentas e instalador/executável.
- Instalador: electron-builder (NSIS, `npm run dist`) → `app/dist/IdleX-Setup.exe`; sem auto-update, sem
  publicação, sem assinatura; fuses RunAsNode/NODE_OPTIONS/inspect desligados e só carrega o app.asar; `scripts/dist.js`
  grava RELEASE = true, confere no app.asar e volta para dev. O `win-unpacked` abriu e fechou normalmente.
- Repositório público preparado (sem git): `.gitignore`, `LICENSE` (MIT), `README.md` novo, CLAUDE.md neutro;
  relatórios de estudo de terceiros ficam fora do repositório.

- S33: extensões de terceiros não alcançam as páginas de login/conta do Google (`exclude_matches` na cópia instalada +
  `onBeforeRequest` contra requisições de extensão; aviso no relatório). Testes: `test/ext-protecao.test.js` + e2e.

**Pendências**: assinatura de código (SmartScreen avisa); testar instalação real e o início com o Windows no app
instalado; validar Evo Assistente no jogo real.


## Rodada 6 — 2026-12-10 (noite, testes enxutos a pedido do usuário)

**Feito**: correções da auditoria do segundo plano (monitor novo, popups só após clique, marca de build no lugar
de isPackaged, sair esperando o jogo gravar); **Pausar tudo**; extensão própria **Evo Assistente** para o Evolution
Idle (estudo do jogo, fora do repositório público: termos proíbem bots → modo
"Assistente + Auto-Farm oficial", ação só com clique); alertas do Windows/bandeja; Limpar dados no editar conta;
janela lembrada; backup de configurações sem credenciais; correção de bug antigo (offline voltava a "online").
Atalho "MultiDeck" na Área de Trabalho; projeto levado para Documentos\MultiDeck.
**Testes**: Vitest 451/451 · Playwright 57/57 · check-security ok.
**Pendências**: validar Evo Assistente no jogo real (7 pontos em extensoes/evo-assistente.md); conferir notificação
real do Windows; instalador; auditoria completa das rodadas 6 (feita só revisão do mestre).


## Rodada 5 — 2026-12-09 (fase 2: segundo plano + restos da auditoria 3)

**Medição**: minimizado, o rAF caía para ~1/s; com o estacionamento (views numa janela própria fora da tela,
não focável) fica em 144/s; setInterval sempre 10/s. Escondido/bandeja e `--hidden` também mantêm o ritmo.
**Feito**: estacionamento, bandeja (ícone "M", status por conta, ligar/desligar todas, som, iniciar com o Windows,
sair), fechar no X (perguntar/bandeja/sair, lembrar), diálogo ⚙ Configurações, powerSaveBlocker com contas ligadas.
Auditoria 3: pressão global 1×/60 s, full automática pela RAM do frame principal e máx. 3/dia, intervalo manual
(10 s/30 s), regra CDP no check-security, timers/popups limpos ao sair, histórico de quedas preservado.
Modo silencioso de e2e (janelas fora da tela, sem roubar foco) a pedido do usuário; nunca no app empacotado.
**Teste real (usuário)**: jogo continuou rodando com a janela minimizada — confirmado.
**Testes**: Vitest 356/356 · Playwright 47/47 (silencioso) · check-security ok.
**Pendências**: auditoria rápida em andamento; E2E do teclado (M1); fase 4: extensões próprias.


## Rodada 4 — 2026-12-09 (nome MultiDeck, login Google, extensões)

**Feito**
- App renomeado para **MultiDeck** (pasta de dados migrada) e visual novo (logo, paleta azul-violeta).
- Login com Google: UA próprio só em accounts.google.com — confirmado pelo usuário.
- Extensões (adiantadas da fase 3 a pedido do usuário): instalação pela loja ou .crx, CRX3 com assinatura do
  desenvolvedor e da Web Store conferidas, unzip endurecido, liga/desliga por conta, hosts bloqueados por extensão,
  camada de compatibilidade (chrome.windows/tabs.create) e botão para abrir a página da extensão na conta.
- Análise de extensões de terceiros (relatório interno, fora do repositório público): /hunt 1.0.31 instalar com ressalvas
  (telemetria anônima → bloqueada por padrão); Rotom Sniper 1.5.10 com ressalvas sérias (bot de mercado: risco de
  ban, gasto sem confirmação, innerHTML com nomes de jogadores, canal postMessage sem autenticação).
**Auditoria** ([rodada-4-extensoes.md](auditorias/rodada-4-extensoes.md)): 1 alto (manifest truncado escondia permissões) e 1 médio (MV2/janelas de fundo) corrigidos, baixos corrigidos ou documentados.
**Teste real (usuário)**: /hunt e Rotom Sniper instalados e funcionando no pokeidle.io.
**Testes**: Vitest 304/304 · Playwright 43/43 (1 instável por janela real aberta, passou 3/3 isolado) · check-security ok.
**Pendências**: restos da auditoria 3 (B1, B2, B3 intervalo, B4, B5); jogo rodando com janela minimizada (fase 2); download pela loja com rede real; extensões próprias (fase 4).


## Rodada 3 — 2026-12-09 (pedido do usuário para a 1ª versão; teste real: pokeidle.io)

**Feito**: RAM/CPU por conta e total do app (a cada 2 s); otimização leve sem recarregar (CDP com allowlist de
2 comandos; sonda 793 → 24 MB) e completa (recria a conta, mesmo login); limite de RAM por conta e padrão global
com otimização automática (light → full só com a conta parada → aviso de limite baixo); preservação de página,
zoom, som, grupo, ordem, limite, posição, foco e login após otimizar e reabrir o app. Ao reabrir o app a conta
abre a URL configurada (decisão do mestre).
**Agentes**: dev-core + dev-ui em paralelo; qa-testes (10 E2E novos, nenhum bug); seguranca (0 altos, 2 médios).
Mestre corrigiu M1, M2, B6 e parte do B3 ([rodada-3.md](auditorias/rodada-3.md)).
**Teste real (usuário)**: deck aberto com pokeidle.io; login com Google bloqueado como "navegador não seguro" → corrigido com UA próprio só no login do Google; usuário confirmou que funcionou.
**Testes**: Vitest 209/209 · Playwright 36/36 · check-security ok.
**Pendências (rodada 4)**: B1 pressão global 1×/60 s, B2 teto de reinícios automáticos, B3 intervalo manual,
B4 regra CDP no check-security, B5 timers ao sair, E2E do teclado (M1); botão Limpar dados na UI; teste real 24 h
no pokeidle.io; manter o jogo rodando com a janela minimizada (fase 2).


## Rodada 2 — 2026-12-09 (fase 1: uso do dia a dia)

**Como foi distribuída**
1. Mestre fixou o contrato UI ↔ main em ARQUITETURA.md (estado, 7 canais novos, evento `command`, comportamentos).
2. dev-core (main/preload/testes) e dev-ui (renderer/shared) em paralelo, sem arquivos em comum.
3. qa-testes (14 testes ponta a ponta novos) e seguranca (auditoria) em paralelo. Os dois foram interrompidos
   por limite de uso da API e retomados de onde pararam.
4. Mestre revisou, decidiu as ambiguidades e corrigiu os achados.

**Feito**
- Grupos (criar, renomear, recolher, filtrar a grade, remover), reordenar contas (arrastar, Alt+↑/↓),
  editar conta (nome, URL, cor, grupo), zoom −/+ e "Ajustar", modo de som (foco/todas/nenhuma),
  atalhos com o foco dentro do jogo, foco por clique, menu de contexto, sem menu padrão do Electron.
- **Bug 1 (qa-testes)**: o foco mudava sozinho quando uma conta carregava → foco agora só por clique real.
- **Auditoria** ([rodada-2.md](auditorias/rodada-2.md)): 0 altos, 3 médios, 8 baixos. Corrigidos: UA identificava
  o app (S5), popup podia virar página falsa de login, "Limpar dados" não limpava de verdade e a pasta da conta
  removida ficava no disco, cópia de links `javascript:`, gravação a cada troca de foco, id no arraste,
  travas extras contra depuração, testes S13/S17, status preso em "carregando".

**Testes**
| Suíte | Resultado |
|---|---|
| `npm test` (Vitest) | 108/108 ✅ |
| `npm run test:e2e` (Playwright + Electron) | 26/26 ✅ (correções da auditoria repetidas 3× sem instabilidade) |
| `npm run check:security` | ok ✅ (regras S5/S18 provadas com arquivo de sondagem) |

**Pendências**
- Botão "Limpar dados" na UI; checagem estática ainda simples para S1/S11/S12; validação de tamanho antes do
  processamento no IPC (baixo impacto).
- Ainda não testado com um jogo real — próximo passo depende do usuário escolher o jogo.
- Textos da UI ainda fixos em português (i18n é da fase 2).

**Próxima rodada proposta**: fechar a fase 1 (botão Limpar dados, teste real de 24 h com o jogo escolhido) e abrir a
fase 2 pelo segundo plano/bandeja e notificações.


## Rodada 1 — 2026-12-09

**Feito**
- Estudo de comportamento de apps do mesmo tipo (relatórios internos, fora do repositório público).
- Documentos: ARQUITETURA, SEGURANCA (25 requisitos testáveis), ROADMAP, agentes em `.claude/agents/`.
- App `app/` (Electron 45.6.2): contas isoladas, Grade/Foco, status e recuperação, config atômica.

**Testes**
| Suíte | Resultado |
|---|---|
| `npm test` (Vitest) | 25/25 ✅ |
| `npm run test:e2e` (Playwright + Electron) | 6/6 ✅ — S6 isolamento de cookies, S12/S16 jogo não vê o app, S14 popups/file://, S1 zero rede (+ teste de controle), layout |
| `npm run check:security` | ok ✅ |

**Notas para os próximos agentes**
- A captura `docs/img/ui-grade.png` mostra só a UI; os jogos são views nativas sobrepostas e não aparecem nela.

**Pendências / decisões abertas (do usuário)**
- Nome definitivo do app (hoje "meu-deck"; resolvido na rodada 7: IdleX).
- Qual jogo é o alvo principal (para testes reais da fase 1 e a primeira extensão da fase 4).

**Próxima rodada proposta**: restante da fase 1 — edição de conta, grupos, zoom, atalhos, som, menu de contexto
(dev-ui e dev-core em paralelo, arquivos separados), depois auditoria `seguranca` e testes `qa-testes`.
