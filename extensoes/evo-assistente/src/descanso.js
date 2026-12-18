// Evo Assistente 1.0: uma coisa só — quando o Evolution Idle World carrega (o jogo recarregou a página sozinho,
// o IdleStack reabriu a conta), liga de novo a "Tela de descanso" DO PRÓPRIO JOGO (Configurações → Vídeo →
// Descansar): o jogo para de desenhar e o Auto-Farm continua.
//
// Como: o jogo tem um modo de teste próprio, ativado por "?video" no endereço, em que ele publica
// window.__eiwVideo.descanso(ligar) — a mesma função do botão Descansar. A extensão põe "?video" no endereço sem
// recarregar (antes de o jogo ler) e, quando o jogo publica a função (já dentro do mundo), espera alguns segundos e
// chama descanso(true). Nada mais: não troca de zona, não liga Auto-Farm, não clica, não lê nem guarda nada, sem
// rede, sem permissões.
//
// Não liga se você estiver usando a conta (clique ou tecla de verdade nos últimos 2 minutos); sair do descanso
// (botão "Voltar ao jogo" ou Esc) vale até o jogo carregar de novo.
(function () {
  'use strict';

  const ESPERA_MS = 8_000; // o jogo publicou a função: espera o mundo assentar
  const USO_RECENTE_MS = 2 * 60_000; // jogador mexeu há pouco: não esconde o jogo dele
  const PASSO_MS = 1_000;
  const g = globalThis;

  // 1. Pede ao jogo a função de descanso (modo "?video"), sem recarregar e mantendo o resto do endereço.
  try {
    const u = new URL(g.location.href);
    if (!u.searchParams.has('video')) {
      u.searchParams.set('video', '');
      g.history.replaceState(g.history.state, '', u.href);
    }
  } catch {
    /* endereço estranho: o jogo segue normal, só sem o descanso automático */
  }

  // 2. Uso de verdade da conta (isTrusted: clique/tecla do jogador, não de script).
  let ultimoUso = -Infinity;
  const marcar = (ev) => {
    if (ev.isTrusted) ultimoUso = Date.now();
  };
  g.addEventListener('pointerdown', marcar, true);
  g.addEventListener('keydown', marcar, true);

  // 3. A cada carregamento do mundo (função nova publicada pelo jogo), liga o descanso uma vez.
  let vista = null;
  let vistaEm = 0;
  let feita = null;
  g.setInterval(() => {
    let jogo = null;
    try {
      jogo = g.__eiwVideo;
    } catch {
      return;
    }
    if (!jogo || typeof jogo.descanso !== 'function') {
      vista = null;
      return;
    }
    if (jogo !== vista) {
      vista = jogo;
      vistaEm = Date.now();
      return;
    }
    if (feita === jogo || Date.now() - vistaEm < ESPERA_MS) return;
    feita = jogo;
    if (Date.now() - ultimoUso < USO_RECENTE_MS) return; // você está jogando
    try {
      jogo.descanso(true);
    } catch {
      /* o jogo mudou: nada a fazer */
    }
  }, PASSO_MS);
})();
