# Plano: lives em segundo plano para ganhar pontos

Status: etapas 1 e 2 feitas (rodada 11). Etapa 3 (extensão com bônus automático) **descartada**: os termos da Kick proíbem.
**1.2.0**: lives da Twitch + janela própria de Lives por conta de jogo (seção "Versão 1.2.0" no fim).

## Objetivo
Deixar lives (1ª versão: Kick — kick.com) abertas em segundo plano, por conta, para acumular pontos de canal e drops, sem
atrapalhar os jogos e gastando o mínimo de RAM, CPU e rede.

## Antes de codar (pesquisa, sala limpa)
1. Ler `docs/re/` (local, fora do repo) e anotar só o COMPORTAMENTO dessa função no app estudado: quais sites,
   como escolhe canais, qualidade de vídeo, mudo, coleta do bônus, limites. Nada de código copiado (regra 1).
2. Confirmar nos termos da Kick o que é permitido. Clicar no bônus automaticamente pode
   violar os termos: deixar como opção desligada por padrão e com aviso, como nas extensões de jogos.
3. Site da 1ª versão: só Kick (decidido pelo usuário). Twitch e outros ficam para depois.

## Pesquisa (rodada 11)

### Comportamento do app estudado (`docs/re/03-interface-funcionalidades.md`, só comportamento)
- Função para jogos que dão recompensa a quem assiste lives (Twitch/Kick); N lives por conta, cada uma com 400 MB a
  1 GB de RAM; login da plataforma só naquela conta (mesma partição).
- Lista de canais com prioridade (os de baixo ficam de reserva); detecta live encerrada, desliga para economizar e
  reconfere a cada N min; volta ao canal certo depois de uma raid; escolhe a qualidade do vídeo.
- Extras que NÃO vamos fazer agora: janela própria de lives, PiP "sempre por cima", lives sem conta de jogo,
  diagnóstico em arquivo. Os relatórios não descrevem clique automático em bônus.

### Termos da Kick (consultados em 2026-12-10)
- [Termos de Serviço](https://kick.com/terms-of-service), seção 1.4 (Service Rules): proíbe (b) acessar qualquer
  parte do serviço por "sistema automatizado" (robôs, spiders etc.) e (k) acessar conteúdo por meios não
  fornecidos/autorizados. Não fala de assistir em segundo plano nem de pontos de canal.
- [Diretrizes da Comunidade](https://kick.com/community-guidelines), "Integrity and Authenticity": proíbe bots,
  manipulação de engajamento e ferramentas de terceiros para inflar visualizações/interações; em "Stream Management
  and Tools", uso que comprometa a integridade dos pontos de canal pode levar a perda de recursos ou restrição da conta.
- **Conclusão**: clicar no bônus sozinho é automação proibida → fica fora (nem opção). Deixar a página aberta, sem
  som, é o mesmo que uma aba esquecida no navegador; mesmo assim o README avisa "por sua conta e risco".

## Desenho proposto
- **Tipo de conta "Live"**: a conta usa a mesma partição isolada (login próprio), mas abre o canal escolhido.
- **Modo econômico**: sem som, qualidade mínima (160p/áudio), aba pode ficar estacionada (já existe o "parking"),
  limite de RAM com otimização automática (já existe).
- **Lista de canais por conta**, em ordem de prioridade; se o canal ficar offline, passa para o próximo online.
- **Bônus de pontos**: clique automático no botão de bônus como OPÇÃO (desligada por padrão), feito por uma extensão
  própria em `extensoes/` (como o Evo Assistente), não pelo app — mantém o app sem automação embutida.
- **Painel**: pontos acumulados por canal (lidos da página), canal atual, tempo assistido.
- **Pausar tudo** também pausa as lives.

## Segurança (critérios de aceite)
- Sem rede própria do app: quem fala com a Kick é a página da conta.
- Extensão só com host da Kick (kick.com); nada de token/cookie lido; ações só por regra explícita do usuário.
- Atualizar `docs/SEGURANCA.md`, README ("o que sai daqui") e testes (unitários + e2e com página falsa).

## Etapas
1. Pesquisa (itens acima) e decisão dos sites.
2. Conta tipo Live + modo econômico + troca de canal offline (app).
3. Extensão "Live Assistente": leitura de pontos e bônus opcional.
4. Painel, testes, docs, release 1.1.0.

## Versão 1.2.0 — Twitch e janela de Lives

### Termos da Twitch (consultados em 2026-12-11)
- [Termos de Serviço](https://legal.twitch.com/en/legal/terms-of-service/) (a página só abre com JavaScript; o
  trecho foi conferido por citações em [fórum de desenvolvedores da Twitch](https://discuss.dev.twitch.com/t/question-about-terms-of-use/11497)
  e na análise do caso [Twitch v. Johnston](https://techleadcoaching.substack.com/p/terms-of-service-as-shield-and-sword)):
  na parte de condutas proibidas, não é permitido acessar o serviço por robô, spider, scraper ou "outros meios
  automatizados", nem contornar medidas de restrição de acesso. Acesso programático é só pela API, sob o
  [Developer Agreement](https://legal.twitch.com/legal/developer-agreement).
- [Diretrizes da Comunidade](https://safety.twitch.tv/articles/en_US/Knowledge/Community-Guidelines), seção "Spam,
  Scams, and Other Malicious Conduct": proíbe adulterar a audiência ("viewership tampering": inflar artificialmente
  seguidores ou espectadores ao vivo), **trapacear os sistemas de Drops ou de pontos de canal**, e, nas notas de
  aplicação, farmar Drops com VOD/imagem parada e "Shared Viewership" sem colaboração real. Não falam de deixar uma
  live aberta em segundo plano (lurk) nem de assistir em mais de uma aba.
- **Conclusão (mesma decisão da Kick)**: assistir com a página aberta, logado na própria conta, é o uso normal do
  site; o IdleStack **não clica** no bônus, **não** usa a API, **não** cria contas nem multiplica espectadores de
  forma artificial e **não** faz requisição própria para a Twitch. O limite de lives abertas (padrão 3) evita uso
  abusivo. README e a janela avisam "por sua conta e risco".

### Decisões
- **Janela própria "📺 Lives"** (botão na barra): conta de jogo no topo, abas Twitch | Kick com contadores, Ligar/
  Desligar tudo só na aba, lista com estado/RAM/liga-desliga/remover e arrastar, "Ordem e reserva", contador
  "Lives abertas/total", barra da live (recarregar, som, endereço, estado explicado, pontos, login, abrir no
  navegador), rodapé (+ Abrir outra live, copiar lista, consumo). Layout, textos e ícones próprios (sala limpa).
- **Partição**: cada live roda na MESMA partição da conta de jogo escolhida (login da plataforma e bônus de live do
  jogo nela). As lives não dependem de a conta de jogo estar ligada.
- **Onde as views moram**: numa janela fora da tela (mesma fábrica do estacionamento), visível para o Chromium; só a
  live selecionada vai para a janela Lives (e volta se ela for minimizada/fechada). Fechar a janela Lives não fecha
  as lives.
- **Limite**: global `config.lives.maxOpen` (padrão 3, de 1 a 20) + opcional por conta (`acc.lives.max`); vale em
  ligar tudo, reserva e reconferência. Prioridade dentro da conta: lista da Twitch e depois a da Kick; entre contas,
  a ordem das contas.
- **Ordem e reserva** (por conta, padrão ligada): as N primeiras elegíveis ficam abertas; a de cima que encerrou só
  toma de volta a vaga de uma aberta de baixo depois de max(reconferir, 15 min) (evita vai e volta); desligada, as
  abertas ficam e vaga livre vai para a próxima.
- **Encerrada**: 4 amostras de 15 s sem o vídeo andar → descarrega e reconfere a cada N min (`config.lives.recheckMin`,
  padrão 5). **Raid**: página fora do canal e sem clique/tecla há 2 min → volta ao canal.
- **RAM**: lives medidas à parte (não entram na otimização automática das contas); acima de `memLimitMB` (padrão
  1536) a live é recarregada, no máximo 1× a cada 10 min.
- **Pontos e login**: lidos pela mesma sonda fixa (só o saldo de um elemento conhecido e um booleano de "logado");
  seletores da Twitch conhecidos; os da Kick são tentativa (se o site mudar, mostra "não sei").
- **Migração**: as contas "Live (Kick)" da 1.1.x **continuam funcionando** como antes (mesmo id e partição, logo o
  login da Kick não se perde; rotação própria). Não há conversão automática porque levar os canais para outra conta
  perderia esse login. Na janela Lives, "Trazer os canais de …" copia os nomes para a Kick de uma conta de jogo; a
  opção "Live (Kick)" saiu do diálogo de conta nova (só aparece ao editar uma antiga).
- Fora por ora: qualidade mínima de vídeo, PiP "sempre por cima", lives sem conta de jogo, backup das listas de lives.
