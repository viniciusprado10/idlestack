# IdleStack

Navegador multi-conta para **jogos idle de navegador**, para Windows. Cada conta roda isolada (cookies, login e
dados próprios), todas lado a lado numa grade ou uma de cada vez, e o app continua rodando minimizado ou na bandeja.
Código aberto, sem telemetria: além do tráfego dos próprios jogos, só consultas opcionais de versão nova (veja
[o que sai daqui](#segurança-e-privacidade)).

**Baixar:** [viniciusprado10.github.io/idlestack](https://viniciusprado10.github.io/idlestack) · **Feedback e bugs:** [Issues](https://github.com/viniciusprado10/idlestack/issues/new/choose)

<!-- Coloque aqui uma captura de tela do app, por exemplo:
![IdleStack com quatro contas na grade](docs/img/sua-captura.png)
-->

## Principais funcionalidades

- **Multi-conta de verdade**: cada conta numa partição isolada do Chromium (cookies, localStorage, cache e login
  separados). Grupos de contas, modos Grade e Foco, zoom por conta, som só da conta em foco (ou todas/nenhuma).
- **RAM e CPU por conta** e do app inteiro, atualizados em tempo real.
- **Otimização de memória**: o botão 🧹 reabre a conta num processo novo, na mesma página e com o mesmo login, e
  libera de verdade a memória acumulada (ex.: de 1 GB para 200 MB). No **automático**, quando a conta passa do limite
  de RAM que você definir, ele tenta primeiro uma limpeza leve, sem recarregar o jogo.
- **Roda minimizado ou na bandeja** sem o jogo desacelerar (se você desligar o "ligar sozinho" do 🎮 Modo jogo no ⚙). Fechar no X pode perguntar, ir para a bandeja ou sair.
  Opção de **iniciar com o Windows** (escondido na bandeja, religando as contas que estavam ligadas).
- **🎮 Modo jogo** (botão, menu da bandeja ou **Ctrl+Shift+G**; liga sozinho ao minimizar): congela os jogos em
  ciclos, para de desenhar a tela deles e baixa a prioridade no Windows, para sobrar processador e placa de vídeo para
  outro jogo. As lives continuam andando.
- **Pausar tudo** (botão, menu da bandeja ou **Ctrl+Shift+P**): fecha os jogos sem desligar as contas, para liberar o
  PC; **Retomar** abre tudo de novo.
- **Alertas** do Windows quando uma conta cai, trava ou fica sem conexão (e quando volta), com ícone de atenção na
  bandeja, e quando **o próprio jogo recarrega a página sozinho** (em geral, desconexão do servidor). Recargas que
  o IdleStack faz (abrir, Recarregar, tentar de novo) ou logo depois de um clique/tecla seu não avisam.
- **Backup** das configurações (contas, grupos, layout) **sem credenciais**: logins e cookies nunca vão no arquivo.
- **Extensões do Chrome (MV3) por conta**: pela Chrome Web Store (link ou ID), arquivo `.crx` ou pasta
  descompactada. Extensão de pasta é **atualizada automaticamente** quando a pasta muda (pede revisão se passar a pedir
  mais permissões); extensão da loja só **avisa** quando há versão nova — você revisa e atualiza.
- **Login com Google** funciona nas contas (o Google recusa navegadores embutidos; o app se identifica só nas páginas
  de login do Google, e os jogos continuam vendo um Chrome comum).

## Como instalar

1. Baixe o `IdleStack-Setup.exe` na aba **Releases** deste repositório.
2. Execute. O instalador não é assinado digitalmente, então o Windows SmartScreen pode mostrar
   "O Windows protegeu o computador". Clique em **Mais informações → Executar assim mesmo**.
3. Escolha a pasta (instala só para o seu usuário, sem pedir administrador). O instalador cria atalhos no menu
   Iniciar e na Área de Trabalho.

Os dados ficam em `%APPDATA%\IdleStack`. Desinstalar o app não apaga essa pasta (suas contas continuam lá se você
reinstalar). Quem usava o nome antigo **IdleX** (até a 1.0.3) ou as versões de desenvolvimento (MultiDeck) tem a pasta migrada
sozinha na primeira abertura (só uma pasta com o `config.json` do app).

## Como rodar a partir do código

Precisa do [Node.js](https://nodejs.org/) (versão atual) e do npm.

```bash
cd app
npm install
npm start
```

Outros comandos (em `app/`):

```bash
npm test               # testes unitários (Vitest)
npm run test:e2e       # ponta a ponta com o Electron real e jogos falsos locais (Playwright)
npm run check:security # varredura estática dos requisitos de segurança
npm run icons          # regera os ícones a partir do desenho em src/main/icon.js
npm run dist           # gera o instalador do Windows em app/dist/
```

## Adicionar contas e configurar

- **+ Conta** (ou Ctrl+N): dê um nome, cole o endereço do jogo e, se quiser, escolha um grupo e um limite de RAM.
  Faça o login do jogo dentro da célula da conta; ele fica salvo só naquela conta.
- Ligue/desligue cada conta pela lista lateral. Clique com o botão direito dentro do jogo para recarregar, otimizar
  a memória, silenciar, editar a conta ou **limpar os dados dela** (apaga cookies e login só daquela conta).
- **Grade/Foco** no topo; **+ Grupo** para separar contas (ex.: principais e secundárias).
- **⚙ Configurações**: o que fazer ao fechar no X, iniciar com o Windows, alertas, verificação de extensões da
  loja e backup (Exportar/Importar).

## Extensões

1. Abra **🧩 Extensões**.
2. Instale de um destes jeitos:
   - **Loja**: cole o link da extensão na Chrome Web Store ou o ID dela e clique em **Analisar**;
   - **Arquivo .crx…**;
   - **Pasta…**: extensão descompactada (modo desenvolvedor). Se você marcar "Atualizar sozinha" na instalação
     (desligado por padrão), o app reaplica a extensão quando os arquivos da pasta mudam; acesso novo sempre pede
     revisão.
3. Leia o relatório (permissões, sites que ela acessa, avisos) e escolha se algum site deve ser bloqueado para ela.
4. **Toda extensão vem desligada.** Ligue-a em cada conta onde você quer usá-la.

Extensões da loja são verificadas 1× por dia (se a opção estiver ligada) e a versão nova aparece em 🧩 Extensões
para você revisar; nada é atualizado sozinho.

## Evo Assistente

Extensão própria, incluída neste repositório, para o Evolution Idle World. Desde a 1.0.0 faz **uma coisa só**:
quando o jogo carrega de novo (recarregou sozinho ou o IdleStack reabriu a conta), liga a **Tela de descanso do
próprio jogo** (para de desenhar; o Auto-Farm continua), a menos que você esteja usando a conta. Não troca de zona,
não liga Auto-Farm, não clica. Funciona no IdleStack e no Chrome. Instale pela opção **Pasta…** apontando para
`extensoes/evo-assistente`. Detalhes, limites e o aviso sobre os termos do jogo em
[extensoes/evo-assistente/README.md](extensoes/evo-assistente/README.md).

## Grátis, sem anúncios e sem coleta de dados

- **Grátis para sempre**: sem versão paga, sem recursos travados, sem assinatura.
- **Sem anúncios** e sem patrocínio dentro do app.
- **Não lê nem envia seus dados**: o IdleStack não tem servidor, não tem conta, não tem analytics nem telemetria.
  Seus logins (inclusive do Google), cookies e senhas ficam só no seu computador. Nem o autor tem como vê-los.
- **Não precisa confiar na minha palavra**: o código é aberto. Copie o link deste repositório numa IA (ChatGPT,
  Claude, Gemini…) e peça, por exemplo: *"Audite este repositório: o app envia algum dado do usuário (cookies,
  senhas, logins, histórico) para algum servidor? Liste todo o código que faz acesso à rede."* Ou procure você mesmo:
  a rede própria do app passa só por `app/src/main/extensions/download.js` (Chrome Web Store),
  `app/src/main/app-update.js` e `app/src/main/app-download.js` (versão nova) e `app/src/main/notify-ntfy.js`
  (avisos no celular, se você ligar); o `npm run check:security` recusa rede em qualquer outro lugar.

## Segurança e privacidade

- **Sem telemetria**, sem analytics, sem anúncios, sem ID de máquina. O app não tem servidor.
- **O que sai daqui** além dos sites que você abre nas contas (tudo desligável no ⚙, nada com o IdleStack pausado):
  - **Versão nova do IdleStack** (ligado por padrão): 1× por dia, um `GET` sem cookies para
    `api.github.com/repos/viniciusprado10/idlestack/releases/latest`. Avisa "IdleStack X disponível" com **Atualizar
    agora**, **Depois** e **Ver novidades** (página de releases no seu navegador). Nada é baixado nem instalado
    sozinho: só com o clique em "Atualizar agora" o IdleStack baixa do GitHub (sem cookies; só `github.com` e os
    servidores de arquivos do GitHub, `*.githubusercontent.com` de assets) o `IdleStack-Setup.exe` e o `.sha256`,
    consulta o SHA-256 do arquivo na API da release, e só segue se os dois baterem com o arquivo baixado. Aí uma
    caixa do Windows pergunta "Fechar o IdleStack e instalar a versão X?"; sim → o IdleStack fecha as contas normalmente,
    instala em silêncio e abre de novo; não → o arquivo é apagado.
  - **Avisos no celular** (desligado por padrão): se você ligar, quando uma conta cai/trava/volta sai um aviso curto
    para o servidor ntfy escolhido (padrão `ntfy.sh`) com **só o nome da conta e o evento** (ver abaixo).
  - **Extensões da loja**: baixar uma extensão quando você pede e, se ligado e houver extensão da loja instalada,
    consultar 1× por dia se há versão nova — essa consulta leva para `clients2.google.com` (Google) os **IDs e as
    versões** das suas extensões da loja.
  - **Login com Google**: só nas páginas `accounts.google.com` o cabeçalho HTTP `User-Agent` ganha `IdleStack/1.0` (o
    Google recusa navegador embutido que se diz Chrome comum). Só esse cabeçalho muda; os jogos veem o UA limpo.
- Logins, cookies e senhas ficam só no seu computador, cada conta numa partição isolada. Desde a 1.0.1 os cookies
  são gravados **cifrados** pelo Chromium (chave protegida pelo Windows/DPAPI, fuse `EnableCookieEncryption`); os
  cookies em texto puro da 1.0.0 continuam valendo (ninguém perde o login) e passam a ser cifrados quando o site os
  regrava. Voltar para a 1.0.0 depois de abrir a 1.0.1 perde os logins (a 1.0.0 não lê cookies cifrados).
- Fuses do Electron conferidos no executável a cada build (`scripts/dist.js`): sem `RunAsNode`, `NODE_OPTIONS` e
  inspetor; integridade do `app.asar` validada; `file://` sem privilégios extras. O app instalado recusa qualquer
  argumento de linha de comando além de `--hidden` (início com o Windows) e `--updated` (reaberto pelo instalador).
- 🎮 Modo jogo: o depurador do Chromium só congela/retoma a página (um método, dois estados fixos), nunca lê nada;
  a prioridade só muda nos processos das próprias contas e volta ao normal ao sair do modo (S38).
- Downloads das páginas das contas são bloqueados (aviso "download bloqueado" na célula).
- Cada célula mostra o endereço atual da conta, vindo do app e não da página: 🔒 = https, ⚠ = sem https. Popups de
  login têm o título fixo "endereço — conta".
- O app distribuído recusa porta de depuração e inspetor do Node; os jogos não veem que estão num app Electron.
- Requisitos e testes de segurança em [docs/SEGURANCA.md](docs/SEGURANCA.md); arquitetura em
  [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## 🎮 Modo jogo

Para jogar outra coisa pesada (ou só usar o PC) com o IdleStack aberto sem fechar nada:

- **O que faz**: (1) congela cada jogo em ciclos — por padrão **2 s parado, 1 s rodando** — pelo próprio Chromium
  (`Page.setWebLifecycleState`), com os ciclos das contas desencontrados; (2) com o IdleStack minimizado ou na
  bandeja, as contas **param de desenhar** a tela (sem quadros para a placa de vídeo); (3) baixa a **prioridade** dos
  processos das contas para "abaixo do normal" no Windows. Jogos que contam o tempo pelo relógio recuperam o atraso
  quando voltam a rodar; jogos que só avançam com a página rodando andam mais devagar enquanto o modo estiver ligado.
- **Como ligar**: botão **🎮 Modo jogo** na barra (o ⓘ ao lado explica), **Ctrl+Shift+G** ou o menu da bandeja.
  Por padrão **liga sozinho** ao minimizar ou ir para a bandeja e desliga ao voltar (⚙ → Modo jogo); ligado à mão,
  fica ligado até você desligar. No ⚙ dá para ajustar o ciclo (congelado 1–10 s, rodando 0,5–5 s).
- **Lives** (janela 📺 Lives e contas "Live (Kick)") **nunca congelam nem param de desenhar** — os pontos dependem do
  vídeo andando —; só ficam com prioridade baixa.
- **Exceção por conta**: "Rodar sempre normal (fora do Modo jogo)" no Editar conta ou no botão direito da conta.
- **Jogo que cai com o congelamento**: se a conexão de uma conta com o servidor do jogo cai e reabre 4 vezes em
  1 minuto enquanto ela congela (o servidor desiste da página parada e o jogo acaba voltando para o login), o modo
  **para sozinho de congelar essa conta** até fechar o IdleStack. Ela continua sem desenhar e com prioridade baixa,
  e o 📜 Registro de eventos da conta conta o que aconteceu.
- Clicou ou digitou numa conta? Ela volta a rodar na hora e fica normal por 10 s. Ao desligar o modo, Pausar tudo,
  desligar a conta ou sair do app, toda página volta a rodar antes (o jogo grava ao sair), a prioridade volta ao
  normal e o depurador é solto. Enquanto uma conta congela, o alerta de "travou" e a otimização automática de RAM
  ignoram essa conta (não há falso alerta).
- Medido (e2e com página de teste que gasta CPU): **~64% → ~22% de um núcleo por conta (queda de ~65%)**, a conta
  "normal" ficou em ~64%; minimizado, a animação caiu de ~60 para ~2 quadros/s.

## Lives da Twitch e da Kick

Para jogos que dão recompensas a quem assiste lives: clique em **📺 Lives** na barra. As lives rodam sozinhas desde
que o IdleStack abre, com a janela Lives fechada e o app minimizado; a janela serve para configurar e assistir.

**Contador**: na barra lateral, cada conta de jogo com lives mostra **📺 6/4/2** = 6 lives configuradas, 4 abertas
(ocupando vaga, mesmo conferindo se o canal está no ar) e 2 ao vivo de fato (vídeo andando, somando pontos); fica
verde quando alguma está ao vivo e o clique abre a janela Lives naquela conta. O botão **📺 Lives** mostra o total.

A janela de Lives tem:

- **Conta de jogo** (no topo): as lives abrem **no login dessa conta** (mesma partição isolada), então o login da
  Twitch/Kick e os bônus de live do jogo ficam nela. Entre na plataforma pelo botão **Entrar na Twitch/Kick** (abre
  a página de login da própria plataforma nessa conta; o IdleStack não lê cookie nem senha).
- Abas **Twitch | Kick** com o número de lives de cada uma, **Ligar tudo** / **Desligar tudo** (só a aba aberta),
  e a lista com nome do canal, estado (ao vivo / conferindo / encerrada / reserva / desligada), RAM, ligar/desligar e
  remover. Arraste para mudar a ordem.
- **Ordem e reserva**: ligada, só as primeiras ao vivo ficam abertas e as de baixo esperam (entram quando uma acaba);
  desligada, todas abrem. Sempre até o **limite de lives abertas** (padrão **3** no app inteiro; cada conta pode ter
  um limite menor em "Ajustes das lives"). O contador mostra "Lives abertas/total".
- Área principal com a live escolhida e a barra: recarregar, som, endereço do canal, estado com explicação, pontos de
  canal lidos da página (só leitura), **Abrir no navegador**.
- Rodapé: **+ Abrir outra live** (aceita `nome`, `twitch.tv/nome` ou `kick.com/nome`; Twitch: 3–25 letras, números
  ou `_`; Kick: até 25 letras, números, `_` ou `-`), **Copiar lista para outras contas** e o consumo das lives.
- **Link de live dentro do jogo** (1.3.1): ao clicar num link da Twitch ou da Kick dentro de um jogo, o canal entra
  nas lives **daquela conta** (ligado e sem som) e a janela de Lives abre na aba da plataforma, com a live
  selecionada, para seguir recebendo pontos em segundo plano com o login da conta. Só vale com um clique seu na
  conta (anúncio não consegue colocar live na lista); se a conta estiver navegando na própria Twitch/Kick, os links
  funcionam normalmente.

Live com o vídeo parado por ~1 min é **recarregada uma vez** (o player da Twitch às vezes trava); só se continuar
parada mais ~1 min ela é dada como encerrada, descarregada e reconferida a cada 5 min (ajustável). Na Twitch, se a
página mostra o canal **no ar**, a live nunca é dada como encerrada: ela fica aberta e é recarregada até o vídeo
voltar; e a reprise que a Twitch toca num canal offline não conta como ao vivo (1.3.7) e aparece como **offline (reprise)** (1.3.8). O que acontece
com cada live (abriu, ao vivo, travou, recarregou, encerrou e por quê; anúncios da Twitch também) aparece no 📜 Registro de eventos da conta de
jogo. Depois de
uma raid, a página volta ao canal certo se ninguém mexer nela por 2 min. Sem som por padrão; as lives ficam numa
janela fora da tela (como o estacionamento das contas) e seguem tocando com o IdleStack minimizado; **Pausar tudo**
fecha as lives; acima de 1,5 GB uma live é recarregada (no máximo 1× a cada 10 min). Cada live usa de 300 MB a 1 GB.

- O IdleStack **não clica em nada** (bônus de pontos incluso) e não infla visualizações: os termos da Twitch e da
  Kick proíbem automação, bots e manipulação de audiência/pontos (resumo e links em
  [docs/plano-lives.md](docs/plano-lives.md)). Ele só deixa a página aberta, como uma aba no navegador. Use por sua
  conta e risco.
- Nenhuma rede própria: o tráfego é o da página da Twitch/Kick, na partição da conta. O app só confere, num mundo
  isolado, se o vídeo está tocando, o saldo de pontos mostrado e se há alguém logado; não lê chat, cookies nem tokens.
- Contas do tipo antigo **Live (Kick)** (1.1.x) continuam funcionando como antes (com o login da Kick delas). Na
  janela de Lives, "Trazer os canais de …" copia os canais delas para a Kick de uma conta de jogo; depois, se quiser,
  remova a conta antiga.

## Registro de eventos (por que meu jogo desconectou?)

No **⋯** de cada conta, **📜 Registro de eventos** mostra, com a hora: conta ligada/desligada, páginas carregadas,
recargas (suas e do próprio jogo), reinícios e otimizações (manual ou pelo limite de RAM), quedas e travamentos,
cada vez que o **jogo abre a conexão com o servidor** (uma reconexão = a anterior caiu) e eventos gerais: 🎮 Modo
jogo ligado/desligado, Pausar tudo, PC suspenso/bloqueado e o IdleStack aberto/fechado. Desde a 1.3.4 também as
**lives** da conta: aberta, ao vivo, travou, recarregada (e o motivo: página sem resposta, sem vídeo, vídeo pausado
ou parado), encerrada e recarga pelo limite de RAM. Para achar a causa de uma
desconexão, veja o que aconteceu logo antes. **Copiar tudo** leva o texto para colar numa conversa.

Fica só no seu computador (`eventos.log` na pasta de dados do IdleStack, até ~1 MB), nunca é enviado, e os
endereços são guardados sem a parte depois do `?` (onde os sites costumam pôr tokens).

## Avisos no celular (ntfy)

O IdleStack pode mandar para o celular os mesmos avisos do Windows (conta caiu, travou, ficou sem conexão, parou de
tentar, o jogo recarregou sozinho, voltou), pelo app gratuito e de código aberto [ntfy](https://ntfy.sh). Em ⚙ Configurações →
**📱 Avisos no celular (ntfy)**:

1. Instale o app **ntfy** no celular (Android: Google Play ou F-Droid; iPhone: App Store).
2. No app, toque em **+** (Assinar tópico).
3. No IdleStack, clique em **Gerar tópico secreto** e em **Copiar tópico**; cole no app ntfy e assine.
4. Clique em **Enviar teste**: o aviso deve chegar no celular. Marque a caixa de ligar e clique em **Salvar**.

- **Quem souber o tópico pode ler os avisos**: mantenha-o secreto (o gerado tem 20 caracteres aleatórios). O tópico
  não vai para o backup.
- O aviso leva **só o nome da conta e o evento** — nunca endereço, cookie ou IP. Para nem o nome sair, marque
  "Não mostrar o nome da conta" (vira "Conta 3").
- No máximo 1 aviso por conta e evento a cada 5 minutos e 30 por hora; nada com o IdleStack pausado. Dá para usar um
  servidor ntfy próprio (só `https://`).

## O que o IdleStack NÃO protege

- **Malware no seu computador** (no mesmo usuário do Windows): ele lê a pasta de dados do IdleStack como leria a de
  qualquer navegador. A cifragem dos cookies não segura um programa que roda como você.
- **Extensões que você liga numa conta** agem com o login daquela conta nos sites que alcançam. O IdleStack mostra o
  relatório, pede confirmação dupla (e uma caixa do próprio Windows) para acesso perigoso, impede o acesso às
  páginas de login do Google e deixa bloquear conexões — mas "bloquear hosts" só reduz o que a extensão envia
  (telemetria, servidores conhecidos); não é contenção: uma extensão mal-intencionada com acesso à página pode
  enviar dados por outros caminhos. Só ligue extensões em que confia.
- **Sites falsos**: o IdleStack não tem lista de sites maliciosos. Antes de digitar uma senha, confira o endereço na
  barra da célula (🔒 e o host certo) ou no título do popup.
- **Electron desatualizado**: as correções de segurança do Chromium chegam com versões novas do IdleStack. Quando
  aparecer "IdleStack X disponível", clique em "Atualizar agora".

## Aviso

Automatizar ações em jogos pode violar os termos de uso deles e levar à suspensão da conta. O uso de extensões e
automação é **por sua conta e risco**. O IdleStack não é afiliado, associado nem endossado por nenhum jogo ou
empresa de jogos; os nomes de jogos citados pertencem aos seus donos.

## Apoie o projeto (doação via Pix)

Se o IdleStack te ajuda, você pode apoiar o desenvolvimento com um Pix de qualquer valor:

<img src="docs/img/pix-qr.png" alt="QR code do Pix" width="200" />

- **Chave Pix (CNPJ)**: `54146155000160`
- **Pix copia e cola**:
  `00020126360014br.gov.bcb.pix0114541461550001605204000053039865802BR5923VINICIUS A S PRADO LTDA6010UBERLANDIA62070503***630471FE`
- Recebedor: VINICIUS AUGUSTO SOUZA PRADO LTDA · Uberlândia/MG

A chave é da empresa do autor (serviços de TI). Doação é voluntária e não dá acesso a nada extra: o app é e continua
gratuito.

## Licença

[MIT](LICENSE) © IdleStack contributors.

---

## English (short)

**IdleStack** is a free, open-source multi-account browser for idle browser games on Windows (Electron). Each
account runs in its own isolated Chromium partition; you get per-account RAM/CPU, light/full memory optimization
(automatic above a RAM limit), tray/minimized operation, "pause all" (Ctrl+Shift+P), Windows alerts, a backup without
credentials, per-account Chrome (MV3) extensions from the Web Store or a local folder, and Google sign-in.
No telemetry: nothing leaves your computer except the games' own traffic.

- **Install**: download `IdleStack-Setup.exe` from **Releases**. The installer is not code-signed, so
  SmartScreen may warn you: click **More info → Run anyway**.
- **Run from source**: `cd app && npm install && npm start` (Node.js required).
- **Disclaimer**: automating games may break their terms of service; use at your own risk. Not affiliated with any
  game. Licensed under [MIT](LICENSE).
