# Roadmap do IdleStack

Mantido pelo agente `mestre`. Cada item tem dono (agente) e critério de pronto. Requisitos `Sn` em [SEGURANCA.md](SEGURANCA.md).
Base: inventário de 53 funcionalidades comuns em decks multi-conta — 13 essenciais, 28 úteis,
12 de monetização/engajamento (todas cortadas).

## Fase 0 — Estudo ✅ (2026-12-09)

- [x] Estudo de comportamento de apps do mesmo tipo (relatórios internos, fora do repositório público) — mestre
- [x] Arquitetura, requisitos de segurança, definição dos agentes — mestre

## Fase 1 — Núcleo multi-conta (MVP)

- [x] Esqueleto Electron 45: janela, preload mínimo, CSP, IPC validado — dev-core
- [x] Uma `WebContentsView` por conta, partição `persist:acct-<uuid>` (S6) — dev-core
- [x] Layout Grade (colunas automáticas) e Foco, calculado no renderer — dev-ui
- [x] Status por conta e recuperação automática (falha de rede, queda, travamento) — dev-core
- [x] Config com gravação atômica e backup — dev-core
- [x] Testes: 208 unitários + 36 ponta a ponta + checagem estática (situação após a rodada 2) — qa-testes + mestre
- [x] Editar conta (nome, URL, cor, grupo) e reordenar por arrastar (e Alt+↑/↓) — dev-ui (rodada 2)
- [x] Grupos de contas, recolher/expandir, filtrar a grade por grupo — dev-core + dev-ui (rodada 2)
- [x] Zoom manual por conta e "Ajustar" à célula — dev-core + dev-ui (rodada 2)
- [x] Atalhos que funcionam com o foco dentro do jogo: Ctrl+1…9, Ctrl+Tab, F5/Ctrl+R, Ctrl+N — dev-core (rodada 2)
- [x] Som: só a conta em foco / todas / nenhuma — dev-core (rodada 2)
- [x] Menu de contexto da conta (voltar, avançar, recarregar, copiar, som, editar, limpar dados) — dev-core (rodada 2)
- [x] Auditoria de segurança da rodada 2 + correções (M1–M3, B1–B7, I1, I3, I4) — seguranca + mestre ([relatório](auditorias/rodada-2.md))
- [x] RAM/CPU por conta, otimização leve/completa, limite de RAM com otimização automática, preservação da configuração — rodada 3
- [x] Restos da auditoria 3 (B1–B5, I1–I3) — dev-core (rodada 5); E2E do teclado (M1) pendente
- [x] Botão "Limpar dados" também no diálogo de editar conta (rodada 6) — também na UI (hoje só no menu de contexto, que o jogo pode suprimir) — dev-ui
- [ ] Teste real: 4 contas de um jogo real por 24 h — usuário + mestre

**Pronto quando**: usar 4 contas de um jogo real por 24 h sem intervenção, todos os testes verdes.

## Fase 2 — Uso diário

- [x] Segundo plano: estacionamento fora da tela (rAF minimizado 1/s → 144/s), bandeja, fechar (perguntar/bandeja/sair), iniciar com o Windows (--hidden), bloqueio de suspensão — dev-core (rodada 5)
- [ ] Iniciar com o Windows (desligado por padrão, `--hidden`) (S24) — dev-core
- [ ] Recarregar ao voltar da suspensão / quando a internet volta — dev-core
- [ ] Notificações do Windows (conta caiu, voltou) e histórico de eventos/uptime por conta — dev-core + dev-ui
- [ ] CPU/RAM por conta e "reiniciar a conta" — dev-core
- [ ] Tela de configurações + tela "O que sai deste computador" (S2) — dev-ui
- [ ] i18n com chaves estáveis (pt-BR, en) — dev-ui
- [ ] Backup/exportação cifrada com senha (S10) — dev-core
- [x] Instalador com fuses conferidos no executável (S19) e downloads negados por padrão (S15) — rodada 8; [ ] sem regra de firewall (S20, revisão do manifesto) — dev-core
- [x] Aviso de versão nova (S34), endereço confiável na célula/popups (S35), confirmação nativa de acesso perigoso, linha de comando travada no app empacotado — rodada 8 (auditoria)
- [x] Atualização com pergunta: "Atualizar agora" baixa do GitHub, confere .sha256 + digest da API e instala com /S após caixa nativa (S34) — rodada 9
- [x] Avisos no celular via ntfy (S36), QR code e Pix copia e cola no "Me paga um café?" — rodada 9
- [ ] Assinatura de código (Authenticode) do instalador (S23; ponto pronto em `verifyInstallerSignature`) — usuário + mestre

## Fase 3 — Recursos avançados (todos opcionais, desligados por padrão)

- [ ] Cofre de logins: safeStorage + senha mestra, preenchimento só por clique em host exato (S7–S9) — dev-core + seguranca
- [ ] Detector de "deslogado" e de texto na tela (watchers) via isolated world — dev-core
- [ ] Alertas por Discord/Telegram com credenciais do próprio usuário (opt-in) — dev-core
- [x] Extensões Chrome por conta: loja/arquivo, verificação CRX3 com assinaturas, relatório de permissões, hosts bloqueados, compatibilidade de service worker, botão da página da extensão — dev-extensoes (rodada 4, adiantada a pedido do usuário)
- [x] /hunt e Rotom Sniper testados pelo usuário no pokeidle.io real — [ ] pendente: download pela loja com rede real — usuário + mestre
- [ ] Userscripts por conta (como extensões MV3 sintéticas; valores em `chrome.storage`, não no localStorage do jogo) — dev-extensoes

- [x] Pausar tudo (botão, Ctrl+Shift+P, bandeja) — rodada 6
- [x] Alertas do Windows e bandeja de atenção, janela lembrada, backup de configurações sem credenciais — rodada 6
- [x] Instalador (IdleX-Setup.exe, NSIS) com AppUserModelID 'IdleX' e `build-flags release` — rodada 7

## Fase 4 — Extensões próprias de automação (Chrome + deck)

- [ ] Kit base MV3 compartilhado: content script ISOLATED, `storage.local`, `runtime` para mensagens, popup/opções; sem `windows`, `sidePanel`, `notifications`, código remoto — dev-extensoes
- [x] Evo Assistente (Evolution Idle): painel de Digimons, rota por atributo/nível, "Ir e farmar" com Auto-Farm oficial, avaliador de mercado — substituído na 1.3.6 (extensão 1.0.0: só religa a Tela de descanso)
- [ ] Primeira extensão para um jogo escolhido pelo usuário: ações com ritmo humano, liga/desliga por conta, registro do que fez (S25) — dev-extensoes
- [ ] Testes com páginas falsas do jogo em 127.0.0.1 — qa-testes

> Aviso: automatizar ações pode violar os termos de uso de alguns jogos e levar a banimento. Cada extensão
> deve vir desligada por padrão e o usuário decide em quais jogos usar.

## Lançamento 1.0 (rodada 7)

- [x] Atualização de extensões: pasta reaplicada sozinha (revisão se pedir mais), loja só avisa versão nova
- [x] Nome público **IdleX**, migração da pasta de dados e do início com o Windows
- [x] Ícone original (SVG → PNG 16–512 → .ico) na janela, bandeja, notificações e instalador
- [x] Instalador NSIS `IdleX-Setup.exe` (`npm run dist`), sem auto-update e sem telemetria
- [x] Repositório público: README, LICENSE MIT, .gitignore sem material de terceiros
- [ ] Assinatura de código (evita o aviso do SmartScreen) — usuário
- [ ] Publicar no GitHub (repositório + Release com o Setup) — usuário

## Versão 1.1.0 — nome IdleStack (rodada 10)

- [x] Nome **IdleStack** (antes IdleX): app, UI, bandeja, notificações, ntfy, instalador `IdleStack-Setup.exe`, site e docs
- [x] Pasta `%APPDATA%\IdleStack` com migração de `IdleX` (e nomes anteriores); item antigo "IdleX" do início com o
  Windows removido só se apontar para um exe da pasta deste app; `nsis.guid` do IdleX (instala por cima)
- [x] Ícone novo: pilha de 4 janelas em cascata com "zZ"
- [ ] Renomear o repositório no GitHub (idlex → idlestack) e trocar `REPO_URL` em `src/main/links.js` — usuário
- [ ] Release 1.1.0 pelo build público e conferir a atualização 1.0.3 → 1.1.0

## Fora do escopo (decidido)

Licença/VIP, anúncios, banners de jogos, megafone, votação TopIdle, mascote, minijogos, pesquisas, telemetria,
modo "Leve" (shared texture), clique automático do bônus da Twitch/Kick (termos proíbem), temas múltiplos.

## Rodada 11 — Lives da Kick

- [x] Conta do tipo "Live (Kick)": canais em ordem, URL montada no main, sem som por padrão, troca quando offline,
  estado na célula, "Pausar tudo" (S37)
- [ ] Qualidade mínima de vídeo (160p) sem automação de clique — avaliar
- [x] Pontos lidos da página (1.2.0, só leitura; sem bônus automático)
- [ ] Release com as lives

## Versão 1.2.0 — Lives da Twitch e janela de Lives

- [x] Termos da Twitch pesquisados (sem automação/viewbotting; registro em `docs/plano-lives.md`)
- [x] Janela "📺 Lives": conta de jogo, abas Twitch | Kick, Ligar/Desligar tudo por aba, lista com estado/RAM,
  arrastar, Ordem e reserva, limite de abertas (global + por conta), barra da live, login na plataforma, copiar lista
- [x] Lives na partição da conta de jogo; segundo plano (fora da tela), Pausar tudo, limite de RAM
- [x] Migração: tipo "Live (Kick)" continua; trazer canais para uma conta de jogo
- [ ] Teste manual em twitch.tv/kick.com reais (seletores de pontos e login da Kick)
- [ ] Listas de lives no backup de configurações
- [ ] Release 1.2.0

## Versão 1.3.0 — 🎮 Modo jogo

- [x] Botão na barra com estado e dica ⓘ acessível, Ctrl+Shift+G, item na bandeja
- [x] Liga sozinho ao minimizar/bandeja (opção, padrão ligado) e desliga ao voltar; ciclo ajustável no ⚙
- [x] Congelamento em ciclos desencontrados (CDP `Page.setWebLifecycleState`), sem desenhar estacionado, prioridade baixa
- [x] Lives sem congelar; "Rodar sempre normal" por conta; sem falsos alertas; nada congelado ao sair/pausar
- [x] Medição e2e (CPU ~65% menor por conta de jogo)
- [ ] Medição com jogo real + outro jogo pesado aberto (CPU/GPU no Gerenciador de Tarefas)
- [x] Release 1.3.0

## Versão 1.3.1 — Link de live no jogo → Lives da conta

- [x] Link da Twitch/Kick aberto pelo jogo (popup ou navegação, só com clique real) entra nas lives da conta
- [x] Janela Lives abre na conta, na aba da plataforma e na live, com aviso (adicionada/religada/já estava/limite)
- [ ] Conferir com os links reais dos jogos
- [x] Release 1.3.1

## Versão 1.3.2 — Registro de eventos por conta

- [x] Registro local (arquivo rotativo) de recargas, reinícios, otimizações, quedas, conexões do jogo, Modo jogo, pausa e Windows
- [x] Tela no ⋯ da conta, com filtro, "Copiar tudo" e "Abrir pasta do arquivo"
- [x] Usar o registro para achar a causa das quedas do Evolution Idle World (congelamento do Modo jogo)
- [x] Release 1.3.2

## Versão 1.3.3 — Modo jogo respeita jogo que cai com o congelamento

- [x] Conta cuja conexão cai e reabre 4× em 1 min no ciclo para de congelar sozinha (até fechar o app)
- [x] Continua sem desenhar e com prioridade baixa; registro de eventos explica
- [ ] Confirmar no Evolution Idle World que não volta mais para o login com o modo ligado
- [x] Release 1.3.3

## Versão 1.3.4 — Live travada não é dada como encerrada

- [x] Vídeo parado ~1 min → recarrega a live uma vez antes de dar como encerrada
- [x] Lives no registro de eventos da conta (estado e motivo)
- [ ] Confirmar com as lives reais da Twitch que não caem mais como encerradas
- [x] Release 1.3.4

## Versão 1.3.5 — Contador de lives por conta

- [x] Selo 📺 configuradas/abertas/ao vivo em cada conta de jogo com lives; clique abre a janela Lives nela
- [x] Total no botão 📺 Lives
- [x] Release 1.3.5

## Versão 1.3.6 — Aviso de recarga do jogo e Evo Assistente 1.0

- [x] Aviso (Windows e celular) e registro quando o jogo recarrega a página sozinho
- [x] Evo Assistente 1.0.0: só religa a Tela de descanso do jogo ao carregar (sem painel, caçadas nem mercado)
- [ ] Conferir no jogo real que o descanso liga depois de uma recarga
- [x] Release 1.3.6

## Versão 1.3.7 — Lives que não caem com os jogos pesados

- [x] Vídeo decodificado na própria página (não no processo de GPU dividido com os jogos)
- [x] Canal no ar com o player parado nunca vira "encerrada"; reprise em canal offline não conta como ao vivo
- [x] Release 1.3.7
- [ ] Confirmar no uso real, com as contas de jogo abertas

## Versão 1.3.8 — Anúncios no registro e reprise identificada

- [x] Anúncio da Twitch no registro de eventos e na linha da live travada
- [x] "offline" / "offline (reprise)" na janela Lives
- [x] Release 1.3.8
- [ ] Ver no uso real se as travadas que restarem coincidem com anúncios
