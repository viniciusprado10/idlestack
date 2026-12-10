# Plano: lives em segundo plano para ganhar pontos

Status: etapas 1 e 2 feitas (rodada 11). Etapa 3 (extensão com bônus automático) **descartada**: os termos da Kick proíbem.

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
