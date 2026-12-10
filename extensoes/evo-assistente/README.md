# Evo Assistente

Extensão Chrome (Manifest V3) para o **Evolution Idle World** (https://evolutionidleworld.com.br/). Roda no
IdleStack e no Chrome. Código original do projeto, sem tabelas, arte ou código do jogo.

## Aviso sobre os termos do jogo (leia antes)

Os Termos de Uso do Evolution Idle World proíbem bots (seção 10) e permitem suspender contas. Esta extensão
foi feita para **assistir**: ela só lê o que o jogo já mostra para você e só age quando **você clica**. Mesmo
assim, o botão "Ir e farmar" troca de zona e liga o Auto-Farm do jogo por você, e a equipe do jogo pode
entender isso como automação. **Use por sua conta e risco.** Se quiser segurança, pergunte por escrito à equipe
do jogo (Discord oficial) se ferramentas assim são aceitas.

O que a extensão **não** faz: não clica sozinha, não ataca, não compra, não busca no mercado, não aceita
convites, não simula atividade para escapar do aviso de AFK, não contorna proteção nenhuma.

## O que faz

- **Painel na página** (arrastável pelo título, recolhível no botão "–", posição lembrada).
- **Digimons**: party e Digi Storage, com espécie, nível, atributo, Nota (D a SSS) e Power estimado.
- **Caçadas**: você escolhe o Digimon ("Upar este") e a extensão ordena caçadas e áreas de todos os modos
  (Normal, Hard, Pesadelo, Inferno): primeiro as que cabem no nível dele, depois vantagem de atributo, depois
  vantagem de elemento, depois XP. Cada linha explica o porquê, ex.: "Vaccine vs Virus ×1,5 · Luz vs Trevas:
  chance de debuff ×1,5 (não muda o dano) · Pesadelo Lv 250–299 · XP cheio · ≈ 50 nível(is) (… XP) até sair da
  faixa". O título mostra quanto XP falta para o próximo nível (curva da wiki: piso(10 × L^1,8)); no Lv 500
  (máximo) não há recomendação.
- **Ir e farmar** (só com clique): manda o pedido de troca de zona pelo próprio socket do jogo e liga o
  Auto-Farm oficial (tecla F). Se o Auto-Farm já estava ligado, não mexe. Cada modo é um mapa com id próprio,
  então o botão só fica ativo para mapas cujo id o jogo já mostrou (janela Caçadas ou zona visitada): o modo
  vai certo e a extensão nunca adivinha id.
- **Mercado** (só leitura): quando você busca no mercado do jogo, as ofertas aparecem no painel com Nota e
  Power; as que passam nos seus critérios (Nota mínima, preço máximo, moeda, só Prismatic) ficam em destaque.
- **Registro**: tudo o que a extensão fez a partir dos seus cliques.

### Como ela aprende as caçadas e os atributos

O jogo não publica as tabelas para extensões, e copiá-las não é permitido. Por isso:

- **Caçadas sem abrir a janela**: a página pública de regras da wiki (`/wiki/sistemas/cacadas`) diz como o jogo
  gera as caçadas (bloco de nível por estágio; faixa por estágio no Hard, Pesadelo e Inferno) e as faixas das
  áreas com chefe em cada modo. Com a lista de espécies (estágio e atributo) a extensão monta o catálogo; a ficha
  de cada espécie candidata (lida sob demanda, uma a cada 3 s) confirma se ela tem caçada, a faixa Normal e o
  elemento. Tudo fica em cache local.
- **Id do mapa (para o "Ir")**: a wiki não publica. Abra a janela **Caçadas** do jogo uma vez: cada linha de cada
  página que você abrir (8 por página, qualquer modo e aba) é lida e guardada com o modo; zonas visitadas também.
- **Atributos**: se o jogo informar, a extensão usa. Senão, a aba Caçadas mostra "Atributos desconhecidos":
  veja o atributo no jogo e marque Vaccine, Data ou Virus. Fica guardado só neste navegador.

## Instalar no IdleStack

1. No IdleStack, botão **Extensões** → **Pasta…** → escolha a pasta `extensoes/evo-assistente`.
2. Revise o relatório: permissões `storage` e o site do jogo; aviso de "world: MAIN" (esperado: é assim que a
   extensão observa o socket do jogo). Instale.
3. Ligue a extensão **só nas contas** do Evolution Idle World onde quiser usá-la. A página da conta recarrega.
   As outras contas não recebem nada.
4. O botão da extensão na célula da conta abre a página dela (resumo e "Apagar dados guardados").

## Instalar no Chrome

`chrome://extensions` → ative o Modo do desenvolvedor → **Carregar sem compactação** → escolha a pasta
`extensoes/evo-assistente`.

## Privacidade e segurança

- Rede própria só para ler a wiki pública do jogo (GET sem cookies, mesmo site, veja abaixo); nenhum XHR ou
  WebSocket novo. A extensão observa o socket que o jogo já abriu.
- O token de sessão nunca é lido nem guardado: os eventos passam por uma lista de campos permitidos antes de
  sair da página. A única chave do `localStorage` lida é a configuração do Auto-Farm (`digimon_farm_cfg`), para
  não desligá-lo por engano.
- Permissões mínimas: `storage` e `https://evolutionidleworld.com.br/*`.
- Canal entre a página e o painel com porta privada (MessageChannel) e nonce aleatório; ações só com clique
  real (`isTrusted`), no máximo uma a cada 10 s.
- Nada de `eval`, `innerHTML` ou HTML montado com dados do jogo.

## Desenvolvimento

- `src/protocolo.js`: leitura dos pacotes Socket.IO (`42[...]`) e cópia saneada dos eventos.
- `src/pagina.js`: MAIN world (observa o socket, executa "Ir e farmar").
- `src/logica/*.js`: regras (Nota, Power, XP, triângulo), ranqueamento, mercado, estado.
- `src/painel.js`, `src/conteudo.js`: painel e ligação com o armazenamento.
- Testes: `cd app && npx vitest run test/ext-evo-*.test.js` e `npx playwright test e2e/ext-evo.spec.js`.
- Documentação: `docs/extensoes/evo-assistente.md`.

## Atributo, estágio, elemento e caçadas pela wiki do jogo (v0.2.0, caçadas na v0.3.0)

A extensão não leva nenhuma tabela do jogo. Ela lê a **wiki pública do próprio jogo**, no mesmo site:
- `/wiki/digimon` (uma página com todas as espécies: estágio e atributo) — no máximo 1× por dia;
- `/wiki/sistemas/cacadas` (regras das caçadas e áreas por modo) — no máximo 1× por dia;
- `/wiki/digimon/<espécie>` (elemento e caçada) — só para as espécies que você tem e as candidatas do Digimon
  escolhido, uma página a cada 3 s, revalidada a cada 7 dias.

O que a wiki diz sobre **elementos**: eles não mudam o dano (isso é só o triângulo de atributo, ×1,5 / ×0,8).
Cada elemento aplica um debuff, e a CHANCE dele é ×1,5 contra o elemento que ele vence e ×0,5 contra o que o
vence (Fogo > Gelo > Água > Fogo; Vento > Planta > Terra > Vento; Elétrico > Aço > Luz > Trevas > Elétrico).
O painel mostra isso assim, sem inventar multiplicador de dano.

Tudo fica só no cache local da extensão (`chrome.storage.local`, chave `evoWiki`, por conta no IdleStack). Os pedidos
são GET simples, sem cookies, sem seguir redirecionamentos e com limite de tamanho (`src/wiki.js`, o único ponto de
rede da extensão). Se a wiki estiver fora do ar, o painel continua funcionando e ainda dá para marcar o atributo à mão.
