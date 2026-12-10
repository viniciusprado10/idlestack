# Evo Assistente (extensão própria, fase 3)

Primeira extensão MV3 do projeto, para o Evolution Idle World. Pasta: `extensoes/evo-assistente/`.
Escopo aprovado pelo usuário:
"Assistente + Auto-Farm", sem nada de dungeon.

## O que faz

| Função | Como | Age no jogo? |
|---|---|---|
| Lista de Digimons (party + storage) com espécie, nível, atributo, Nota, Power | eventos `login_ok`, `zone_changed`, `party_rebuilt`, `box_update`, `evolved` | não |
| Ranqueamento de caçadas para o Digimon escolhido | catálogo gerado pelas regras da wiki (todos os modos) + zonas aprendidas da janela Caçadas e das visitadas; `rota.js` | não |
| "Ir e farmar" | clique real → `change_zone {zone_id}` no socket do jogo → espera `zone_changed` → tecla F se o Auto-Farm estiver desligado | sim, só com clique |
| Avaliador de mercado | evento `market_results` da busca do próprio usuário; Nota/Power e destaque por critérios | não (nunca busca nem compra) |
| Registro | ações feitas a partir dos cliques, guardado (até 200) | não |

## Como funciona

```
página do jogo (MAIN world)                                  mundo isolado da extensão
protocolo.js + pagina.js  ── MessageChannel + nonce ──>  logica/*.js + painel.js + conteudo.js
  envolve window.WebSocket (só observa /socket.io/)          estado, painel (Shadow DOM), chrome.storage.local
  repassa eventos permitidos JÁ SANEADOS                     clique real (isTrusted) -> pedido "ir-e-farmar"
  executa "ir-e-farmar" (change_zone + tecla F)
```

- **document_start**: `pagina.js` troca `window.WebSocket` por uma subclasse antes de qualquer script do jogo;
  o socket.io-client captura essa referência. Só sockets do mesmo host com caminho `/socket.io/` são observados
  (um ouvinte `message` a mais; nada é alterado, atrasado ou reenviado).
- **Saneamento** (`protocolo.js`): lista de 8 eventos; cada payload vira uma cópia com campos listados
  (espécie, nível, raridade, roll, traços, stats, zona, selvagens, anúncios). `session_token`, nome do jogador,
  inventário e tudo o mais ficam de fora antes de cruzar para o mundo isolado.
- **Canal**: `pagina.js` cria um `MessageChannel` e entrega a porta com um nonce de 128 bits por `postMessage`;
  `conteudo.js` (também em document_start, registrado antes dos scripts da página) pega o evento na fase de
  captura, chama `stopImmediatePropagation` e aceita uma única porta. Toda mensagem leva o nonce e tem tipo e
  formato conferidos dos dois lados.
- **Ir e farmar**: só por clique com `isTrusted === true`; no MAIN world: id de zona validado, uma ação por vez,
  intervalo mínimo de 10 s, envio do único quadro que a extensão sabe montar (`42["change_zone",{"zone_id":…}]`),
  espera de `zone_changed`/`login_ok` com a zona (ou `travel_denied`, 12 s), 2,5 s para a cena reiniciar, leitura
  de `digimon_farm_cfg.enabled` e, se falso, a tecla F do jogo (keydown/keyup). Confirma relendo a configuração.
- **Aprendizado de caçadas**: `MutationObserver` (com espera de 500 ms) lê `article.hnt-hunt` da janela
  Caçadas: `data-zone` do botão "IR", texto do `h3` (espécie nas caçadas dedicadas) e a faixa `Lv a-b` de
  `.hnt-where`. A janela mostra 8 linhas por página; cada página/aba/modo que o usuário abrir é lida e somada.
  A linha da zona atual não tem "IR" (o jogo tira o botão): vale a zona do último `zone_changed`. Linhas
  travadas (`is-locked`) não têm id e ficam só com o que a wiki dá. Zonas visitadas entram pelos selvagens de
  `zone_changed`/`wild_respawned`. Tudo é guardado (`paraGuardar`: até 1.200 zonas, com o modo).
- **Modo**: cada modo é um mapa com id próprio (o cliente gera `<id>_hard`, `<id>_hard_pesadelo`,
  `<id>_hard_inferno`; caçada dedicada `hunt_<Espécie>…`). O modo sai do sufixo do id; "Ir e farmar" envia
  exatamente o id que o jogo mostrou, então o modo vai certo. Ids nunca são montados pela extensão.
- **Atributos**: do payload se existir (`attribute`/`type`, não confirmado) ou marcados pelo usuário no painel.
  O atributo da espécie fica no bundle do jogo (não exposto) e na janela Caçadas é um ícone SVG sem texto.

### Regras implementadas (wiki pública, código próprio)

- Triângulo Data > Vaccine > Virus > Data: ×1,5 / ×0,8 / ×1 no dano.
- Elemento (wiki "Atributos"): não muda o dano; muda a CHANCE do debuff do elemento, ×1,5 contra o que ele
  vence e ×0,5 contra o que o vence. Ciclos: Fogo > Gelo > Água > Fogo; Vento > Planta > Terra > Vento;
  Elétrico > Aço > Luz > Trevas > Elétrico. Neutro sem vantagem.
- Modos (wiki "Caçadas"): Hard/Pesadelo/Inferno = inimigos ×2/×4/×6 em HP, ATQ e DEF e XP/Bits/drops
  ×1,5/×2/×3.
- Nota = roll da qualidade (%) + perfeição (máx. da qualidade × posição²) + 0,5 p.p. por tier de traço;
  D < 5 ≤ C < 15 ≤ B < 25 ≤ A < 35 ≤ S < 45 ≤ SS < 50 ≤ SSS. Conferido com os máximos publicados.
- Power = √(DPS × eHP), intervalo `max(300, 1500/(1+VEL×0,05))`, com acerto 88%, crítico 8% × 1,5 e esquiva 5%
  (padrões que reproduzem os 4 exemplos da wiki). Estimativa: não inclui acerto/esquiva por espécie nem bônus do
  tamer.
- XP (wiki "XP e níveis"): XP(L) = piso(10 × L^1,8) para subir de L a L+1, igual para todas as espécies;
  teto no Lv 500 (não acumula). Marcos conferidos: L=10 → 630, L=100 → 39.810, acumulado até 100 = 1.401.917.
- XP por abate: até 5 níveis acima do mob vale cheio; depois −4% por nível, piso 10% (+10 = 80%, +25 = 20%).
  A wiki só dá o XP base por abate em alguns níveis (tabela de exemplo) e não dá tempo de abate, então a
  extensão NÃO estima XP/hora: usa o XP como desempate e mostra "≈ N níveis (X XP) até sair da faixa".

### Ranqueamento (`rota.js`)

Ordem: (1) cabe no nível (XP cheio e sem risco alto), (2) vantagem de atributo (média contra as espécies da
zona), (3) vantagem de elemento (média da chance de debuff), (4) XP = fator de nível × prêmio do modo,
(5) id do mapa já conhecido, (6) mobs mais altos. Zona bloqueada vai para o fim. Lv 500: nenhuma
recomendação. Para o Digimon de nível L e uma zona [min, max]: faixa ideal L−5 … L+2.
- `max < L−4`: fator de XP do mob mais alto (texto "XP reduzido a N%").
- `min > L+2`: risco alto, −15% por nível acima.
- sobreposição: 0,85 a 1,0 conforme o topo útil; risco médio se parte dos mobs passa de L+2.
- × média do multiplicador de atributo contra as espécies conhecidas da zona.
- zona bloqueada (0 pontos, botão desligado) se o mais fraco da party está abaixo do mínimo (o jogo exige).
- zonas seguras e sem faixa conhecida ficam de fora.
- linhas só da wiki (sem id) aparecem com "só recomendação" e o botão desligado; ficam "faixa estimada pelo
  estágio" até a ficha da espécie confirmar a faixa Normal.

## Armazenamento

`chrome.storage.local` chave `evo` (por partição no IdleStack, por perfil no Chrome): zonas e atributos
aprendidos, critérios do mercado, registro, posição/estado do painel, Digimon escolhido. A lista de Digimons
fica só em memória (volta a cada login). "Apagar dados guardados" na página da extensão.

## Limites

- Só WebSocket: se o socket.io cair para polling (XHR), a extensão não vê os eventos (o painel mostra
  "aguardando o jogo") e "Ir e farmar" recusa.
- Níveis e XP só se atualizam com `login_ok`, `box_update`, `party_rebuilt` e `evolved` (o `attack_result`, que
  é frequente, não é lido).
- O ranqueamento é heurística; o XP real por minuto depende do tempo de abate, que fica no servidor.
- "Ir e farmar" envia `change_zone` direto: as checagens do cliente (custo em Bits, nível mínimo) não rodam
  antes; o servidor recusa com `travel_denied`, que aparece no registro.
- Avaliação do mercado vê só a página de resultados que o usuário buscou.

## Modelo de confiança: o jogo é a âncora

A extensão confia na página do jogo (auditoria rodada 8, item 15). Isso é por desenho, não falha a corrigir:
- o painel fica num **shadow root aberto** — o código do jogo (ou um script de terceiro carregado por ele) pode ler e
  alterar o painel, inclusive simular cliques que não são `isTrusted` (esses são recusados para "Ir e farmar");
- o `MessageChannel` é entregue por `postMessage` na própria janela: o jogo, rodando antes ou junto, pode
  interceptar a porta ou forjar mensagens (o nonce protege contra outras origens, não contra o próprio jogo);
- os dados vêm do WebSocket do jogo: um servidor/página adulterada mostra o que quiser no painel.
Consequência: a extensão não tem nada a esconder do jogo (não guarda credencial, não fala com outro servidor,
só pede `storage` e o host do jogo) e nunca dá ao jogo mais poder do que ele já tem na própria página.

## Lacunas (só se confirmam com a conta logada)

1. Formato completo de `login_ok`: se `player.party.members[]`/`storage.slots[]` trazem os campos lidos
   (`rarity_bonus` como multiplicador, `base_roll`, `traits[{t,v}]`, `def_`, `spd`) e se há atributo.
2. `zone_changed`: se traz `player.zone_id`, `zone.safe` e `wilds[{species, level}]` como o cliente sugere.
3. Confirmar com a conta logada os `zone_id` reais de cada modo (o cliente sugere os sufixos acima) e se o
   `zone_changed` traz o id com sufixo.
4. Payload de `market_results.listings[]`: nomes de campo de roll/traços/stats e o `kind` de Digimon
   (`digimon`).
5. Se o servidor aceita `change_zone` sem o cliente ter iniciado a viagem (o cliente reinicia a cena ao receber
   `zone_changed`, então deve funcionar) e se responde com `handoff` (troca de mundo) em vez de `zone_changed`.
6. Se o Auto-Farm do Phaser reage ao `KeyboardEvent` sintético da tecla F (o bundle não checa `isTrusted`).
7. Se a equipe do jogo aceita o botão "Ir e farmar" (ver termos).

## Testes

- `app/test/ext-evo-logica.test.js`: protocolo (decodificação, saneamento sem token, quadro único), regras
  contra os exemplos da wiki, ranqueamento, mercado, estado.
- `app/test/ext-evo-seguranca.test.js`: manifest mínimo, analisador do IdleStack sem perigos, nenhuma rede,
  `eval`/`innerHTML`, `localStorage` só a chave do Auto-Farm, um único envio no socket, `isTrusted` e nonce.
- `app/e2e/ext-evo.spec.js`: jogo falso local (Engine.IO/Socket.IO, dados fictícios); cópia do manifest com o
  host local; instala pela pasta, liga só em A; painel em A e não em B; ranqueamento; clique de script não
  envia nada; clique real envia `change_zone` e liga o Auto-Farm; mercado com destaque; requisições das contas
  só para a página, script e socket do jogo; token presente no jogo mas nunca no painel nem no
  `chrome.storage.local` da extensão.

## Atributo, estágio e elemento pela wiki do jogo (v0.2.0; caçadas e modos na v0.3.0)

A extensão não leva nenhuma tabela do jogo. Ela lê a **wiki pública do próprio jogo**, no mesmo site:
- `/wiki/digimon` (uma página com todas as espécies: estágio e atributo) — no máximo 1× por dia;
- `/wiki/digimon/<espécie>` (elemento e "Onde encontrar": se tem caçada e a faixa Normal) — só para as espécies que
  você tem e as candidatas do Digimon escolhido (caçada cobre o nível dele em algum modo), uma página a cada 3 s,
  revalidada a cada 7 dias;
- `/wiki/sistemas/cacadas` (v0.3.0) — no máximo 1× por dia: tabelas "bloco de nível por estágio", "faixa das caçadas
  por estágio no Difícil/Pesadelo/Inferno", "zonas clássicas" (só as com chefe) e "níveis das áreas por modo".
  A wiki não lista as caçadas uma a uma ("a regra gera todas"); o catálogo é gerado dessas regras + lista de
  espécies + fichas (`zonasDaWiki`). Nenhuma tabela vai no pacote.

Tudo fica só no cache local da extensão (`chrome.storage.local`, chave `evoWiki`, por conta no IdleStack). Os pedidos
são GET simples, sem cookies, sem seguir redirecionamentos e com limite de tamanho (`src/wiki.js`, o único ponto de
rede da extensão). Se a wiki estiver fora do ar, o painel continua funcionando e ainda dá para marcar o atributo à mão.
