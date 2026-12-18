# Evo Assistente (extensão própria) — 1.0.0

Extensão MV3 do projeto para o Evolution Idle World. Pasta: `extensoes/evo-assistente/`.

## Escopo (desde a 1.0.0, IdleStack 1.3.6)

Uma função só, pedida pelo usuário: **quando o jogo carrega de novo, ligar a Tela de descanso do próprio jogo**
(Configurações → Vídeo → Tela de descanso → Descansar: para de desenhar; o Auto-Farm continua).

O usuário também pediu, de início, que a extensão voltasse sozinha para uma caçada. Isso foi recusado em conjunto:
trocar de zona e ligar o Auto-Farm sem clique é automação que os Termos de Uso do jogo proíbem (bots, seção 10). A
escolha foi: a extensão só religa o descanso, e o **IdleStack avisa** quando o jogo recarrega sozinho (alerta do
Windows e do celular, e o registro de eventos), para o jogador voltar à caçada.

As versões 0.1–0.3 (painel de Digimons, caçadas pela wiki, "Ir e farmar", mercado) saíram por completo.

## Como funciona

- O jogo tem um modo de teste próprio, ativado por `?video` no endereço. Nele, ao criar a interface do mundo, o
  jogo publica `window.__eiwVideo`, com `descanso(ligar)` — a mesma função que o botão Descansar chama. Conferido no
  código público do jogo (`/assets/main-*.js`): o parâmetro `video` só é lido nesse ponto e não muda mais nada.
- `src/descanso.js` roda em `document_start`, `world: MAIN`:
  1. acrescenta `video` à consulta do endereço com `history.replaceState` (sem recarregar; o resto do endereço e o
     estado do histórico ficam iguais);
  2. a cada 1 s olha se `window.__eiwVideo.descanso` existe; quando aparece um objeto novo (mundo carregado), espera
     8 s e chama `descanso(true)` uma vez;
  3. não chama se houve `pointerdown`/`keydown` real (`isTrusted`) nos últimos 2 min (o jogador está usando).
- Sair do descanso ("Voltar ao jogo" ou Esc) vale até o próximo carregamento do mundo.

## Segurança

- Sem permissões, sem `host_permissions`, sem página, sem armazenamento, sem rede, sem mensagens.
- Não lê nada do jogo nem do `localStorage`; não envia nada pelo socket; não simula clique nem tecla.
- Se o jogo tirar a função, a extensão não faz nada.

## Testes

- `app/test/ext-evo-descanso.test.js`: manifest, analisador do IdleStack, ausência de rede/armazenamento/cliques no
  código e o comportamento numa página simulada (relógio controlado).
- `app/e2e/ext-evo-descanso.spec.js`: instalada pela pasta (cópia com host local) contra um jogo falso; o descanso
  liga, uma recarga feita pela página gera o aviso do IdleStack e o descanso volta; Recarregar pelo IdleStack não
  avisa.
