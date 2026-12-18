# Evo Assistente

Extensão Chrome (Manifest V3) para o **Evolution Idle World** (https://evolutionidleworld.com.br/). Roda no
IdleStack e no Chrome. Código original do projeto.

## O que faz (só isto, desde a 1.0.0)

Quando o jogo carrega — porque **recarregou a página sozinho** (perdeu a conexão com o servidor) ou porque o
IdleStack reabriu a conta — a extensão liga de novo a **Tela de descanso do próprio jogo** (Configurações → Vídeo →
Tela de descanso → Descansar): o jogo para de desenhar para poupar processador e placa de vídeo, e o Auto-Farm
continua.

- Espera o jogo entrar no mundo e mais 8 s, e liga **uma vez por carregamento**.
- **Não liga se você estiver usando a conta** (clique ou tecla de verdade nos últimos 2 minutos).
- Saiu do descanso ("Voltar ao jogo" ou Esc)? Vale até o jogo carregar de novo.
- Quem avisa que o jogo recarregou sozinho é o próprio IdleStack (aviso do Windows e, se ligado, no celular), não a
  extensão.

O que ela **não** faz: não troca de zona, não escolhe caçada, não liga o Auto-Farm, não clica, não ataca, não lê nem
guarda nada do jogo, não tem rede nem permissões. As versões até a 0.3.0 tinham painel, caçadas e mercado; saíram.

## Como funciona

O jogo tem um modo de teste próprio, ligado por `?video` no endereço, em que ele publica a função
`window.__eiwVideo.descanso(ligar)` — a mesma que o botão Descansar usa. A extensão roda no início da página
(`document_start`, `world: MAIN`), acrescenta `?video` ao endereço sem recarregar (mantendo o resto) e, quando o jogo
publica a função, chama `descanso(true)`. Se o jogo mudar e a função sumir, a extensão simplesmente não faz nada.

## Termos do jogo

Os Termos de Uso do jogo proíbem bots (seção 10). Ligar a Tela de descanso é uma opção de tela que o próprio jogo
oferece e não mexe em nada do jogo (zona, Auto-Farm, batalhas). Mesmo assim, use por sua conta e risco.

## Instalar no IdleStack

1. **Extensões** → **Pasta…** → escolha a pasta `extensoes/evo-assistente`. Já instalada pela pasta? O IdleStack
   mostra a atualização para revisar.
2. Revise o relatório: sem permissões; só o site do jogo; aviso de "world: MAIN" (esperado). Instale.
3. Ligue a extensão **só nas contas** do Evolution Idle World. A página da conta recarrega.

## Instalar no Chrome

`chrome://extensions` → Modo do desenvolvedor → **Carregar sem compactação** → pasta `extensoes/evo-assistente`.

## Desenvolvimento

- `src/descanso.js`: a extensão inteira.
- Testes: `cd app && npx vitest run test/ext-evo-descanso.test.js` e `npx playwright test e2e/ext-evo-descanso.spec.js`.
