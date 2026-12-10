// Evo Assistente: ponte no MAIN world (roda em document_start, antes de qualquer script do jogo).
//
// O que faz:
// 1. Envolve o construtor WebSocket da página para OBSERVAR as mensagens que chegam no socket do jogo
//    (mesmo host, caminho /socket.io/). Não abre conexão nova, não altera nem atrasa nenhuma mensagem.
// 2. Repassa ao content script isolado só os eventos permitidos, já saneados (protocolo.js): o session_token e
//    qualquer outro campo não listado nunca saem daqui.
// 3. Quando (e só quando) o content script pede, depois de um clique real do usuário no botão "Ir e farmar":
//    manda change_zone no socket do próprio jogo e liga o Auto-Farm OFICIAL com a tecla F do jogo.
//
// Canal com o mundo isolado: MessageChannel entregue uma única vez no carregamento + nonce aleatório em toda
// mensagem. A página não recebe a porta (o content script isolado pega o evento primeiro e o interrompe).
(function () {
  'use strict';

  const P = globalThis.EvoProtocolo;
  try {
    delete globalThis.EvoProtocolo;
  } catch {
    /* sem efeito */
  }
  const Original = globalThis.WebSocket;
  if (!P || typeof Original !== 'function') return;

  // Referências capturadas antes da página rodar (ela não consegue trocá-las depois).
  const enviarNoSocket = Original.prototype.send;
  const ouvir = EventTarget.prototype.addEventListener;
  const lerChave = Storage.prototype.getItem;
  const despachar = EventTarget.prototype.dispatchEvent;
  const parse = JSON.parse;

  // Única chave do localStorage que a extensão lê: a configuração do Auto-Farm (para não desligá-lo por engano).
  // O token de sessão (digimon_session_token) nunca é lido.
  const CHAVE_FARM = 'digimon_farm_cfg';
  const INTERVALO_MINIMO_MS = 10_000; // entre duas ações "Ir e farmar"
  const ESPERA_ZONA_MS = 12_000;
  const ESPERA_CENA_MS = 2_500; // o jogo reinicia a cena ao trocar de zona
  const ESPERA_CONFIRMA_MS = 1_200;

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const canal = new MessageChannel();
  const porta = canal.port1;

  let socket = null;
  let zonaAtual = null;
  let ocupado = false;
  let ultimaAcao = 0;
  const esperas = new Set();

  function ehSocketDoJogo(url) {
    try {
      const u = new URL(String(url), location.href);
      return (u.protocol === 'wss:' || u.protocol === 'ws:') && u.host === location.host && u.pathname.startsWith('/socket.io/');
    } catch {
      return false;
    }
  }

  function postar(msg) {
    porta.postMessage({ nonce, ...msg });
  }

  function responder(estado, texto) {
    postar({ tipo: 'resposta', estado, texto: String(texto).slice(0, 200) });
  }

  function receber(texto) {
    for (const pacote of P.separarPacotes(texto)) {
      const ev = P.lerEvento(pacote);
      if (!ev) continue;
      if ((ev.nome === 'login_ok' || ev.nome === 'zone_changed') && ev.dados.zonaId) zonaAtual = ev.dados.zonaId;
      for (const e of esperas) e(ev);
      postar({ tipo: 'evento', nome: ev.nome, dados: ev.dados });
    }
  }

  function observar(ws) {
    socket = ws;
    ouvir.call(ws, 'message', (ev) => {
      if (typeof ev.data === 'string') receber(ev.data);
    });
    ouvir.call(ws, 'close', () => {
      if (socket === ws) socket = null;
    });
    postar({ tipo: 'socket', estado: 'observando' });
  }

  class WebSocketObservado extends Original {
    constructor(...args) {
      super(...args);
      try {
        if (ehSocketDoJogo(args[0])) observar(this);
      } catch {
        /* observar nunca pode quebrar o jogo */
      }
    }
  }
  Object.defineProperty(WebSocketObservado, 'name', { value: 'WebSocket' });
  globalThis.WebSocket = WebSocketObservado;

  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

  function esperarZona(zonaId) {
    return new Promise((resolve) => {
      const fim = (r) => {
        esperas.delete(ver);
        clearTimeout(t);
        resolve(r);
      };
      const ver = (ev) => {
        if ((ev.nome === 'zone_changed' || ev.nome === 'login_ok') && ev.dados.zonaId === zonaId) fim({ ok: true });
        else if (ev.nome === 'travel_denied') fim({ ok: false, motivo: `o jogo recusou a viagem: ${ev.dados.motivo}` });
      };
      const t = setTimeout(() => fim({ ok: false, motivo: 'o servidor não confirmou a troca de zona' }), ESPERA_ZONA_MS);
      esperas.add(ver);
    });
  }

  function farmLigado() {
    try {
      const cfg = parse(lerChave.call(globalThis.localStorage, CHAVE_FARM) ?? 'null');
      return cfg !== null && typeof cfg === 'object' && cfg.enabled === true;
    } catch {
      return false;
    }
  }

  /** A mesma tecla que o jogador aperta para o Auto-Farm do jogo (F). */
  async function apertarTeclaFarm() {
    const ativo = document.activeElement;
    if (ativo && ativo !== document.body && typeof ativo.blur === 'function') ativo.blur();
    for (const tipo of ['keydown', 'keyup']) {
      const ev = new KeyboardEvent(tipo, { key: 'f', code: 'KeyF', keyCode: 70, which: 70, bubbles: true, cancelable: true });
      if (ev.keyCode !== 70) {
        Object.defineProperty(ev, 'keyCode', { get: () => 70 });
        Object.defineProperty(ev, 'which', { get: () => 70 });
      }
      despachar.call(globalThis, ev);
      await dormir(80);
    }
  }

  async function irEFarmar(zonaId) {
    if (!P.idZonaValido(zonaId)) return responder('erro', 'zona inválida');
    if (ocupado) return responder('erro', 'já existe uma ação em andamento');
    const espera = INTERVALO_MINIMO_MS - (Date.now() - ultimaAcao);
    if (espera > 0) return responder('erro', `aguarde ${Math.ceil(espera / 1000)} s antes de outra ação`);
    if (!socket || socket.readyState !== 1) return responder('erro', 'socket do jogo não encontrado (recarregue a página)');
    ocupado = true;
    ultimaAcao = Date.now();
    try {
      if (zonaAtual !== zonaId) {
        const chegada = esperarZona(zonaId);
        enviarNoSocket.call(socket, P.quadroMudarZona(zonaId));
        responder('progresso', `change_zone enviado (${zonaId})`);
        const r = await chegada;
        if (!r.ok) return responder('erro', r.motivo);
        responder('progresso', `chegou em ${zonaId}`);
        await dormir(ESPERA_CENA_MS);
      }
      if (farmLigado()) return responder('ok', 'o Auto-Farm do jogo já estava ligado');
      await apertarTeclaFarm();
      await dormir(ESPERA_CONFIRMA_MS);
      return farmLigado()
        ? responder('ok', 'Auto-Farm do jogo ligado (tecla F)')
        : responder('erro', 'o jogo não confirmou o Auto-Farm (zona segura ou janela aberta?)');
    } finally {
      ocupado = false;
    }
  }

  porta.onmessage = (ev) => {
    const m = ev.data;
    if (m === null || typeof m !== 'object' || m.nonce !== nonce) return;
    if (m.tipo === 'ir-e-farmar' && typeof m.zonaId === 'string') irEFarmar(m.zonaId);
    else if (m.tipo === 'estado') postar({ tipo: 'socket', estado: socket ? 'observando' : 'sem-socket' });
  };

  // Entrega a porta ao content script isolado (que interrompe o evento antes de qualquer ouvinte da página).
  globalThis.postMessage({ __evoAssistente: 'porta', nonce }, location.origin, [canal.port2]);
})();
