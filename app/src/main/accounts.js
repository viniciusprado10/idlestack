// Gerencia uma WebContentsView por conta: criação, layout, recuperação automática.
import { WebContentsView, session, webContents } from 'electron';
import { accountPartition, configureSession, hardenAccountContents, originInfo, popupAllowed, recreateUrl, useGoogleLoginUserAgent, webPrefsForAccount } from './security.js';
import { fitZoom } from '../shared/layout.js';
import { effectiveMuted } from './behavior.js';
import { watchLive } from './live.js';
import { safeUrl } from './eventlog.js';

export const RETRY_MS = [5_000, 15_000, 30_000, 60_000];
const CRASH_WINDOW_MS = 10 * 60_000;
const MAX_CRASHES = 5;
const FROZEN_MS = 60_000;
/** Rodada 8: quanto tempo o aviso "download bloqueado" fica na célula. */
export const DOWNLOAD_NOTE_MS = 10_000;
const ERR_ABORTED = -3;

/** Política de recuperação, pura para poder ser testada. */
export function retryDelay(attempt) {
  return RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
}

export function shouldGiveUp(crashTimes, now = Date.now()) {
  return crashTimes.filter((t) => now - t < CRASH_WINDOW_MS).length >= MAX_CRASHES;
}

/** Modo jogo: conta que para de desenhar estacionada (lives e "Rodar sempre normal" não). */
export function paintsOff(acc) {
  return acc?.kind !== 'live' && acc?.alwaysNormal !== true;
}

/** Entradas que contam como gesto do usuário (popups, M2 da rodada 5). */
const USER_GESTURES = new Set(['mouseDown', 'rawKeyDown', 'keyDown']);
/** 1.3.6: carregamento logo depois de um clique/tecla na conta é do jogador (entrar, sair, link), não do jogo. */
export const SELF_RELOAD_INPUT_MS = 5_000;

/**
 * 1.3.6: a página carregou de novo sem o IdleStack pedir (abrir, Recarregar, tentar de novo, voltar/avançar) e sem
 * clique/tecla recente na conta = o próprio jogo recarregou (em geral porque perdeu a conexão com o servidor).
 */
export function selfReload({ expected, lastInputAt = 0, now = Date.now(), live = false }) {
  return !expected && !live && now - lastInputAt >= SELF_RELOAD_INPUT_MS;
}

export class AccountManager {
  /**
   * getConfig(): config atual (para o som efetivo);
   * onContents(wc, id): chamado uma vez por webContents de conta criado (atalhos, foco, menu).
   */
  constructor({ win, onChange, getConfig, onContents, prepare, createParkWindow, live = {}, beforeClose = null, isCycling = null, onLiveLink = null, onEvent = null }) {
    this.win = win;
    this.onChange = onChange;
    this.onEvent = onEvent; // 1.3.2: registro de eventos por conta (eventlog.js)
    this.onLiveLink = onLiveLink; // 1.3.1: link de live clicado no jogo → janela Lives desta conta
    this.getConfig = getConfig ?? (() => null);
    this.onContents = onContents;
    // prepare(id): promessa que deixa a sessão pronta (extensões ligadas na conta) antes de a página abrir
    this.prepare = prepare ?? null;
    // createParkWindow({width, height}): janela de estacionamento (fora da tela, não focável), ver park()
    this.createParkWindow = createParkWindow ?? null;
    this.runtimes = new Map();
    this.configured = new Set();
    this.pendingFocus = null;
    // último retângulo de cada conta ({rect, visible}), mantido entre desligar/religar e recriar a view
    this.lastBounds = new Map();
    // dados que sobrevivem à recriação da view: { lastOptimization, autoNote }
    this.extras = new Map();
    this.parked = false; // views na janela de estacionamento (principal minimizada/escondida)
    this.parkWin = null;
    this.parkFocusId = null; // conta que tinha o teclado ao estacionar
    this.closed = false; // app saindo: nenhuma conta liga mais (auditoria rodada 3, B5)
    this.paused = false; // "Pausar tudo": nenhuma view nasce até resume() (ver pause.js)
    this.pauseFocusId = null; // conta que tinha o teclado ao pausar: recebe de volta ao religar
    // contas "Live (Kick)": base das URLs (só os e2e de desenvolvimento trocam) e tempos da rotação (live.js)
    this.liveBase = live.base ?? undefined;
    this.liveTimings = live.timings ?? undefined;
    // 1.3.0 — Modo jogo: beforeClose(id) retoma a página congelada antes de fechar (o jogo grava no pagehide);
    // isCycling(id): conta congelando em ciclos (o "travou" não vale para ela); noPaint: estacionadas não desenham
    this.beforeClose = beforeClose;
    this.isCycling = isCycling;
    this.noPaint = false;
  }

  /** O app está saindo: start() passa a ignorar pedidos (timers atrasados de início, recriação). */
  close() {
    this.closed = true;
  }

  /**
   * "Pausar tudo": fecha as páginas de todas as contas ligadas pelo mesmo caminho do desligar (pagehide roda e o
   * jogo grava) e bloqueia start() — inclusive o de uma recriação ou limpeza de dados em andamento — até resume().
   * Retângulos, zoom, som e notas ficam guardados (lastBounds/extras e o config). Resolve quando as páginas saíram.
   */
  pause() {
    if (!this.paused) {
      this.paused = true;
      const focused = webContents.getFocusedWebContents?.() ?? null;
      this.pauseFocusId = this.pendingFocus;
      for (const [id, rt] of this.runtimes) {
        const wc = rt.view.webContents;
        if (!wc.isDestroyed() && (wc === focused || wc.isFocused())) this.pauseFocusId = id;
      }
      if (this.parked && this.parkFocusId) this.pauseFocusId = this.parkFocusId;
    }
    return this.stopAll();
  }

  /** Libera start() de novo (quem chama religa as contas). */
  resume() {
    this.paused = false;
  }

  winAlive() {
    return !this.closed && !this.win.isDestroyed?.();
  }

  /** Onde as views moram agora: a janela principal ou, estacionadas, a janela fora da tela. */
  host() {
    return this.parked && this.parkWin && !this.parkWin.isDestroyed?.() ? this.parkWin.contentView : this.win.contentView;
  }

  /** Conta ainda existe no config (sem config conhecido, considera que sim). */
  knows(id) {
    const list = this.getConfig()?.accounts;
    return !list || list.some((a) => a.id === id);
  }

  sessionFor(id) {
    const partition = accountPartition(id);
    const ses = session.fromPartition(partition);
    if (!this.configured.has(partition)) {
      configureSession(ses, {
        denyNow: (permission) => permission === 'fullscreen' && this.parked, // I-a (rodada 5)
        onDownloadBlocked: (name) => this.noteDownloadBlocked(id, name), // rodada 8 (achado 8)
      });
      useGoogleLoginUserAgent(ses);
      this.watchConnections(id, ses);
      this.configured.add(partition);
    }
    return ses;
  }

  /** Registra um evento da conta (falha no registro nunca atrapalha a conta). */
  ev(id, type, detail = '') {
    try {
      this.onEvent?.(id, type, detail);
    } catch {}
  }

  /**
   * 1.3.2: conexões WebSocket que a PÁGINA DO JOGO abre (as lives da mesma partição ficam de fora pelo
   * webContentsId). Um jogo que reabre a conexão é um jogo que perdeu a anterior: é o sinal da desconexão.
   * Só observa (onCompleted/onErrorOccurred não bloqueiam nada); guarda o endereço sem consulta.
   */
  watchConnections(id, ses) {
    const filter = { urls: ['ws://*/*', 'wss://*/*'] };
    const mine = (details) => {
      const wc = this.runtimes.get(id)?.view.webContents;
      return wc && !wc.isDestroyed() && details.webContentsId === wc.id;
    };
    ses.webRequest?.onCompleted?.(filter, (details) => {
      if (mine(details)) this.ev(id, 'conexao', `${safeUrl(details.url)}${details.statusCode && details.statusCode !== 101 ? ` (HTTP ${details.statusCode})` : ''}`);
    });
    ses.webRequest?.onErrorOccurred?.(filter, (details) => {
      if (mine(details)) this.ev(id, 'conexao-erro', `${safeUrl(details.url)} — ${details.error}`);
    });
  }

  isRunning(id) {
    return this.runtimes.has(id);
  }

  /**
   * Liga a conta. `url` (opcional) abre outra página do lugar da configurada (usado pela otimização
   * completa para voltar à página atual). O último retângulo conhecido é reaplicado na hora.
   */
  start(acc, { url = acc.url, silent = false, crashes = [] } = {}) {
    if (this.runtimes.has(acc.id)) return;
    if (!this.winAlive()) return; // janela fechada ou app saindo (B5): nada de view nova
    if (this.paused) return; // "Pausar tudo": a conta continua ligada no config e volta ao retomar
    this.sessionFor(acc.id);
    const view = new WebContentsView({ webPreferences: webPrefsForAccount(acc.id) });
    view.setBackgroundColor('#0f1115');
    view.setVisible(false);
    this.host().addChildView(view);
    const rt = {
      acc,
      view,
      status: 'loading',
      detail: '',
      attempt: 0,
      crashes: [...crashes], // I2: a recriação mantém o histórico de quedas
      timers: new Set(),
      popups: new Set(), // I1: janelas abertas pela página (login); fecham junto com a conta
      width: 0,
      rect: null,
      visible: false,
    };
    this.runtimes.set(acc.id, rt);
    this.ev(acc.id, 'ligada', safeUrl(url));
    if (acc.kind === 'live') {
      // a URL do canal é montada aqui no main (https://kick.com/<canal>), nunca vem da UI
      rt.live = watchLive({
        acc,
        wc: view.webContents,
        later: (ms, fn) => this.later(rt, ms, fn),
        changed: () => this.changed(),
        base: this.liveBase,
        timings: this.liveTimings,
        lastInputAt: () => rt.lastInputAt ?? 0,
      });
      if (url === acc.url) url = rt.live.url;
    }
    this.wire(rt);
    this.applyAudio(rt, this.getConfig());
    this.restoreBounds(rt);
    if (this.parked) this.present(rt);
    rt.expectNav = true; // 1.3.6: o primeiro carregamento é pedido pelo IdleStack
    const load = () => view.webContents.loadURL(url).catch(() => {}); // falhas tratadas em did-fail-load
    if (this.prepare) {
      // extensões ligadas na conta entram na sessão ANTES de a página abrir (content scripts de document_start)
      Promise.resolve()
        .then(() => this.prepare(acc.id))
        .catch(() => {})
        .then(() => {
          if (this.runtimes.get(acc.id) === rt && !view.webContents.isDestroyed()) load();
        });
    } else {
      load();
    }
    if (this.pauseFocusId === acc.id) {
      // religada depois da pausa: o teclado volta para a conta que o tinha
      this.pauseFocusId = null;
      this.focusView(acc.id);
    }
    if (!silent) this.changed();
  }

  /** Desliga a conta. A promessa resolve quando a página foi de fato destruída. */
  stop(id) {
    const rt = this.runtimes.get(id);
    if (!rt) return Promise.resolve();
    this.ev(id, 'desligada');
    const gone = this.teardown(rt);
    this.changed();
    return gone;
  }

  /** Tira a view da janela e fecha a página; não avisa a UI. */
  teardown(rt) {
    const id = rt.acc.id;
    if (this.runtimes.get(id) === rt) this.runtimes.delete(id);
    if (this.pendingFocus === id) this.pendingFocus = null;
    for (const t of rt.timers) clearTimeout(t);
    rt.timers.clear();
    for (const popup of rt.popups ?? []) {
      try {
        if (!popup.isDestroyed()) popup.close();
      } catch {}
    }
    rt.popups?.clear();
    this.detachView(rt.view);
    const wc = rt.view.webContents;
    if (wc.isDestroyed()) return Promise.resolve();
    let ready = null;
    try {
      ready = this.beforeClose?.(id) ?? null; // Modo jogo: página congelada volta a rodar antes (no máximo 1 s)
    } catch {}
    return new Promise((resolve) => {
      wc.once('destroyed', resolve);
      setTimeout(resolve, ready ? 4_000 : 3_000); // não trava se o evento não vier
      const close = () => {
        if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: true }); // roda beforeunload/pagehide: o jogo grava o progresso ao sair
      };
      if (ready) Promise.resolve(ready).catch(() => {}).then(close);
      else close();
    });
  }

  /**
   * Otimização completa: recria a view da conta na MESMA partição (login mantido).
   * Preserva: página atual se for do mesmo site da configurada (senão a configurada), retângulo e
   * visibilidade, zoom/ajuste e som (vêm da conta e do config) e o foco de teclado, se a conta o tinha.
   * A página antiga é destruída ANTES de a nova abrir (auditoria rodada 3, M2): o jogo grava o save ao
   * sair, e duas instâncias na mesma partição podem recuar o progresso ou acusar "aberto em outra aba".
   * Se outra conta ou a UI tinha o teclado, ele volta para ela (M1): a view nova não rouba o foco.
   */
  async recreate(id) {
    const rt = this.runtimes.get(id);
    if (!rt) throw new Error('conta desligada');
    const wc = rt.view.webContents;
    let current = '';
    let hadFocus = false;
    if (!wc.isDestroyed()) {
      try {
        current = wc.getURL();
        hadFocus = wc.isFocused() || this.pendingFocus === id;
      } catch {}
    }
    const focusedBefore = hadFocus ? null : webContents.getFocusedWebContents();
    const url = rt.live ? undefined : recreateUrl(current, rt.acc.url); // live: recomeça pela lista de canais
    this.ev(id, 'reiniciada');
    this.extras.set(id, { ...this.extras.get(id), restarting: true });
    this.changed();
    try {
      await this.teardown(rt);
    } finally {
      this.extras.set(id, { ...this.extras.get(id), restarting: false });
    }
    if (!this.winAlive()) return; // app fechando durante a troca
    this.start(rt.acc, { url, silent: true, crashes: rt.crashes });
    if (hadFocus) this.focusView(id);
    else if (focusedBefore) this.guardFocus(id, focusedBefore);
    this.changed();
  }

  /** Durante 15 s, se a view recriada pegar o foco sem um clique real, devolve-o a quem o tinha. */
  guardFocus(id, previous) {
    const wc = this.contentsOf(id);
    if (!wc) return;
    let clicked = false;
    const onInput = (_e, input) => {
      if (input.type === 'mouseDown') clicked = true;
    };
    const onFocus = () => {
      if (clicked || previous.isDestroyed() || previous === wc) return;
      previous.focus();
    };
    wc.on('input-event', onInput);
    wc.on('focus', onFocus);
    setTimeout(() => {
      if (wc.isDestroyed()) return;
      wc.off('input-event', onInput);
      wc.off('focus', onFocus);
    }, 15_000).unref?.();
    if (wc.isFocused()) onFocus();
  }

  /** webContents da conta ligada (ou null). */
  contentsOf(id) {
    const wc = this.runtimes.get(id)?.view.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  /** [id, webContents] de cada conta ligada (para a medição de recursos). */
  *contentsEntries() {
    for (const [id, rt] of this.runtimes) yield [id, rt.view.webContents];
  }

  /** Resultado da última otimização (fica no status, sobrevive à recriação da view). */
  setOptimization(id, record) {
    if (!this.knows(id)) return; // I3: resultado atrasado de conta já removida
    this.extras.set(id, { ...this.extras.get(id), lastOptimization: record });
    this.changed();
  }

  /** Nota curta da otimização automática (null apaga). Só avisa a UI quando muda. */
  setAutoNote(id, note) {
    if (!this.knows(id)) return;
    const cur = this.extras.get(id);
    if ((cur?.autoNote ?? null) === (note ?? null)) return;
    this.extras.set(id, { ...cur, autoNote: note ?? null });
    if (this.runtimes.has(id)) this.changed();
  }

  /** Conta removida: esquece retângulo e notas. */
  forget(id) {
    this.lastBounds.delete(id);
    this.extras.delete(id);
  }

  stopAll() {
    return Promise.all([...this.runtimes.keys()].map((id) => this.stop(id)));
  }

  /**
   * Apaga cookies, armazenamento e cache da conta.
   * Se a conta está ligada, a página do jogo é destruída antes e religada depois: o jogo grava
   * login/progresso ao sair da página, e essa gravação chega ao armazenamento de forma assíncrona —
   * por isso a limpeza roda duas vezes, com um intervalo (correção M3 da auditoria da rodada 2).
   */
  async clearData(id) {
    const rt = this.runtimes.get(id);
    if (rt) await this.stop(id);
    const ses = this.sessionFor(id);
    const wipe = async () => {
      await ses.clearStorageData();
      await ses.clearCache();
    };
    await wipe();
    await new Promise((r) => setTimeout(r, 300));
    await wipe();
    if (rt) this.start(rt.acc);
  }

  /** Aplica uma conta alterada: som, zoom (na hora) e URL. */
  update(acc) {
    const rt = this.runtimes.get(acc.id);
    if (!rt) return;
    if (acc.kind === 'live' && JSON.stringify(rt.acc.channels) !== JSON.stringify(acc.channels)) {
      // lista de canais mudou: reabre a conta do primeiro canal
      this.stop(acc.id).then(() => this.start(acc));
      return;
    }
    const urlChanged = rt.acc.url !== acc.url;
    rt.acc = acc;
    this.applyAudio(rt, this.getConfig());
    this.applyZoom(rt);
    if (this.parked) this.present(rt); // "Rodar sempre normal" mudou: volta/para de desenhar no Modo jogo
    if (urlChanged) {
      rt.expectNav = true;
      rt.view.webContents.loadURL(acc.url).catch(() => {});
    }
  }

  /** Reaplica o som efetivo em todas as contas ligadas (mudou foco, modo de som ou alguma conta). */
  syncAudio(config = this.getConfig()) {
    const byId = new Map((config?.accounts ?? []).map((a) => [a.id, a]));
    for (const [id, rt] of this.runtimes) {
      const acc = byId.get(id);
      if (acc) rt.acc = acc;
      this.applyAudio(rt, config);
    }
  }

  applyAudio(rt, config) {
    const wc = rt.view.webContents;
    if (wc.isDestroyed()) return;
    // sem config conhecido, vale só o mudo da própria conta
    wc.setAudioMuted(config ? effectiveMuted(rt.acc, config) : rt.acc.muted === true);
  }

  clearPendingFocus() {
    this.pendingFocus = null;
  }

  /** Leva o teclado para a conta; se ela ainda não está visível, espera o próximo layout. */
  focusView(id) {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    if (this.parked) {
      this.parkFocusId = id; // a janela de estacionamento não recebe teclado: foca ao voltar
      return;
    }
    if (rt.visible && !rt.view.webContents.isDestroyed()) {
      this.pendingFocus = null;
      rt.view.webContents.focus();
    } else {
      this.pendingFocus = id;
    }
  }

  reload(id) {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    rt.attempt = 0;
    this.ev(id, 'recarregar');
    rt.expectNav = true;
    rt.view.webContents.reload();
  }

  /** O IdleStack vai navegar a conta (voltar/avançar do menu): não é recarga do jogo. */
  expectNavigation(id) {
    const rt = this.runtimes.get(id);
    if (rt) rt.expectNav = true;
  }

  /** bounds: { [id]: {x,y,width,height} }. Contas sem retângulo ficam invisíveis (mas seguem rodando). */
  setBounds(bounds) {
    this.rememberBounds(bounds);
    for (const [id, rt] of this.runtimes) {
      const r = bounds[id];
      if (r && r.width > 0 && r.height > 0) {
        rt.rect = { ...r };
        rt.visible = true;
        rt.width = r.width;
        this.present(rt);
        this.applyZoom(rt);
      } else {
        rt.visible = false;
        this.present(rt);
      }
    }
    if (!this.parked && this.pendingFocus && this.runtimes.get(this.pendingFocus)?.visible) this.focusView(this.pendingFocus);
  }

  /**
   * Mostra a view conforme o estado lógico (rt.rect/rt.visible). Estacionada, toda conta ligada fica
   * visível (fora da tela ninguém a vê, e o Chromium só segue desenhando o que está visível); sem retângulo
   * conhecido, ocupa a janela de estacionamento inteira.
   */
  present(rt) {
    if (this.parked) {
      rt.view.setBounds(rt.rect ?? this.parkRect());
      // 1.3.0 — Modo jogo: estacionada e invisível = o Chromium para de desenhar (rAF ~1/s, timers normais);
      // lives e contas "Rodar sempre normal" seguem desenhando
      rt.view.setVisible(!(this.noPaint && paintsOff(rt.acc)));
      return;
    }
    if (rt.rect) rt.view.setBounds(rt.rect);
    rt.view.setVisible(rt.visible);
  }

  /** Modo jogo ligado/desligado: as estacionadas param/voltam a desenhar. */
  setNoPaint(on) {
    this.noPaint = on === true;
    if (!this.parked) return;
    for (const rt of this.runtimes.values()) this.present(rt);
  }

  /**
   * Depois de retomar uma página congelada: o congelamento a escondeu para o compositor; uma view à vista volta a
   * desenhar ao ser escondida e mostrada de novo (medido no Electron 45.6.2).
   */
  reshow(id) {
    const rt = this.runtimes.get(id);
    if (!rt || rt.view.webContents.isDestroyed() || !rt.view.getVisible?.()) return;
    rt.view.setVisible(false);
    rt.view.setVisible(true);
  }

  parkRect() {
    const b = this.parkWin?.getContentBounds?.();
    return { x: 0, y: 0, width: b?.width || 1280, height: b?.height || 800 };
  }

  /** Tira a view de onde estiver (janela principal ou de estacionamento). */
  detachView(view) {
    for (const host of [this.win.contentView, this.parkWin?.contentView]) {
      try {
        host?.removeChildView(view);
      } catch {}
    }
  }

  /**
   * Fase 2 — segundo plano. Com a janela principal minimizada, o Chromium para de gerar quadros e o
   * requestAnimationFrame cai para ~1/s (medido no Electron 45.6.2). As views das contas vão para uma janela
   * própria fora da tela, não focável, fora da barra de tarefas, mostrada sem ativar: ali seguem "visíveis"
   * e o jogo continua no ritmo normal. O webContents não muda (não recarrega; métricas e extensões seguem).
   */
  park() {
    if (this.parked || !this.winAlive() || !this.createParkWindow) return false;
    const size = this.win.getContentBounds?.() ?? { width: 1280, height: 800 };
    this.parkWin = this.createParkWindow({ width: Math.max(320, size.width), height: Math.max(240, size.height) });
    this.parked = true;
    const focused = webContents.getFocusedWebContents?.() ?? null;
    this.parkFocusId = null;
    for (const [id, rt] of this.runtimes) {
      const wc = rt.view.webContents;
      if (!wc.isDestroyed() && (wc === focused || wc.isFocused())) this.parkFocusId = id;
      this.win.contentView.removeChildView(rt.view);
      this.parkWin.contentView.addChildView(rt.view);
      this.present(rt);
    }
    // minimizar tira o foco ANTES do evento 'minimize': vale a conta que perdeu o teclado há pouco
    if (!this.parkFocusId && this.lastBlur && Date.now() - this.lastBlur.at < 1_000 && this.runtimes.has(this.lastBlur.id)) {
      this.parkFocusId = this.lastBlur.id;
    }
    if (this.pendingFocus) this.parkFocusId = this.pendingFocus;
    this.parkWin.showInactive?.();
    return true;
  }

  /** Volta as views para a janela principal com os mesmos retângulos, visibilidade, zoom e foco de teclado. */
  unpark() {
    if (!this.parked) return false;
    const parkWin = this.parkWin;
    this.parked = false;
    this.parkWin = null;
    for (const rt of this.runtimes.values()) {
      try {
        parkWin?.contentView.removeChildView(rt.view);
      } catch {}
      if (!this.winAlive()) continue;
      this.win.contentView.addChildView(rt.view);
      this.present(rt);
      this.applyZoom(rt);
    }
    try {
      if (parkWin && !parkWin.isDestroyed?.()) parkWin.destroy();
    } catch {}
    const focusId = this.parkFocusId;
    this.parkFocusId = null;
    this.lastRefocusId = focusId; // conta que recebeu o teclado de volta (diagnóstico/e2e)
    if (focusId && this.winAlive()) this.focusView(focusId);
    return true;
  }

  /** Guarda o último retângulo de cada conta conhecida; quem ficou de fora do layout fica "invisível". */
  rememberBounds(bounds) {
    const known = this.getConfig()?.accounts;
    const isKnown = (id) => !known || known.some((a) => a.id === id) || this.runtimes.has(id);
    for (const [id, mem] of this.lastBounds) {
      if (!bounds[id]) this.lastBounds.set(id, { ...mem, visible: false });
    }
    for (const [id, r] of Object.entries(bounds)) {
      if (r && r.width > 0 && r.height > 0 && isKnown(id)) this.lastBounds.set(id, { rect: { ...r }, visible: true });
    }
  }

  /** View recém-criada: mesmo lugar, mesmo tamanho (zoom de ajuste certo desde o 1º quadro) e mesma visibilidade. */
  restoreBounds(rt) {
    const mem = this.lastBounds.get(rt.acc.id);
    if (!mem) return;
    rt.rect = { ...mem.rect };
    rt.width = mem.rect.width;
    rt.visible = mem.visible === true;
    this.present(rt);
    this.applyZoom(rt);
  }

  applyZoom(rt) {
    const wc = rt.view.webContents;
    if (wc.isDestroyed()) return;
    wc.setZoomFactor(rt.acc.fit ? fitZoom(rt.width) : rt.acc.zoom);
  }

  snapshot() {
    const out = {};
    for (const [id, rt] of this.runtimes) {
      const extra = this.extras.get(id);
      out[id] = {
        status: rt.status,
        detail: rt.detail,
        lastOptimization: extra?.lastOptimization ?? null,
        autoNote: extra?.autoNote ?? null,
        origin: rt.origin ?? null, // rodada 8: endereço atual (host + https?) calculado aqui no main
        downloadBlocked: rt.downloadBlocked ?? null,
        ...(rt.live ? { live: rt.live.snapshot() } : {}), // contas live: canal atual e estado (ao vivo/offline/trocando)
      };
    }
    // conta no meio da otimização completa: a página antiga já fechou e a nova ainda não abriu
    for (const [id, extra] of this.extras) {
      if (extra?.restarting && !out[id]) {
        out[id] = { status: 'loading', detail: 'reiniciando…', lastOptimization: extra.lastOptimization ?? null, autoNote: extra.autoNote ?? null };
      }
    }
    return out;
  }

  /** Rodada 8 (achado 8): a página pediu um download (sempre negado); aviso discreto na célula por 10 s. */
  noteDownloadBlocked(id, name) {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    rt.downloadBlocked = { name: String(name ?? ''), at: Date.now() };
    if (rt.downloadTimer) {
      clearTimeout(rt.downloadTimer);
      rt.timers.delete(rt.downloadTimer);
    }
    rt.downloadTimer = this.later(rt, DOWNLOAD_NOTE_MS, () => {
      rt.downloadBlocked = null;
      rt.downloadTimer = null;
      this.changed();
    });
    this.changed();
  }

  // ---- interno ----

  changed() {
    this.onChange?.();
  }

  setStatus(rt, status, detail = '') {
    if (rt.status === status && rt.detail === detail) return;
    rt.status = status;
    rt.detail = detail;
    this.changed();
  }

  later(rt, ms, fn) {
    const t = setTimeout(() => {
      rt.timers.delete(t);
      if (this.runtimes.get(rt.acc.id) === rt) fn();
    }, ms);
    rt.timers.add(t);
    return t;
  }

  wire(rt) {
    const wc = rt.view.webContents;
    // M2 (rodada 5): popup só logo depois de um clique/tecla real nesta conta e nunca estacionada
    hardenAccountContents(wc, {
      mayOpenPopup: () => popupAllowed({ now: Date.now(), lastInputAt: rt.lastInputAt, parked: this.parked }),
      accountName: () => rt.acc.name, // título fixo dos popups: "endereço — conta" (rodada 8)
      onLiveLink: (url, opener) => this.onLiveLink?.(rt.acc.id, url, opener) === true,
    });
    // rodada 8 (achado 2): endereço atual da conta, da URL real do quadro principal (a página não escolhe)
    const setOrigin = (url) => {
      const next = originInfo(url);
      if (JSON.stringify(next) === JSON.stringify(rt.origin ?? null)) return;
      rt.origin = next;
      this.changed();
    };
    const id = rt.acc.id;
    const pathOf = (url) => safeUrl(url);
    wc.on('did-navigate', (_e, url, code) => {
      setOrigin(url);
      rt.lastPath = pathOf(url);
      this.ev(id, 'carregou', `${rt.lastPath}${code >= 400 ? ` (HTTP ${code})` : ''}`);
      const expected = rt.expectNav === true;
      rt.expectNav = false;
      if (selfReload({ expected, lastInputAt: rt.lastInputAt ?? 0, now: Date.now(), live: Boolean(rt.live) })) {
        this.ev(id, 'recarregou-sozinha', rt.lastPath); // 1.3.6: o main avisa (Windows e celular)
      }
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      setOrigin(url);
      const p = pathOf(url);
      if (p === rt.lastPath) return; // só #fragmento ou ?consulta mudou
      rt.lastPath = p;
      this.ev(id, 'rota', p);
    });
    wc.on('input-event', (_e, input) => {
      if (USER_GESTURES.has(input?.type)) rt.lastInputAt = Date.now();
    });
    this.onContents?.(wc, rt.acc.id);
    wc.on('will-prevent-unload', (e) => e.preventDefault()); // "sair da página?" não trava o app
    // I1 (auditoria rodada 3): popups da conta (login) fecham quando a conta desliga ou é recriada
    wc.on('blur', () => {
      this.lastBlur = { id: rt.acc.id, at: Date.now() };
    });
    wc.on('did-create-window', (child) => {
      rt.popups.add(child);
      child.once?.('closed', () => rt.popups.delete(child));
    });
    wc.on('did-start-loading', () => {
      rt.loadSeq = (rt.loadSeq ?? 0) + 1;
      this.setStatus(rt, 'loading');
    });
    // iframes também disparam did-start-loading; sem isto o status ficava preso em "carregando"
    wc.on('did-stop-loading', () => {
      if (rt.status === 'loading') this.setStatus(rt, 'ok');
    });
    wc.on('did-finish-load', () => {
      // rodada 6: a página de erro do Chromium (sem conexão) também "termina de carregar"; sem isto a conta
      // ficava "online" logo depois de falhar e o alerta de sem conexão nunca valia
      if (rt.failedSeq === rt.loadSeq) return;
      rt.attempt = 0;
      this.setStatus(rt, 'ok');
      this.applyZoom(rt);
    });
    wc.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return;
      rt.failedSeq = rt.loadSeq;
      this.ev(id, 'falha-carregar', `${desc} (${code})`);
      const delay = retryDelay(rt.attempt++);
      this.setStatus(rt, 'offline', `${desc} — nova tentativa em ${delay / 1000}s`);
      this.later(rt, delay, () => {
        rt.expectNav = true;
        wc.loadURL(rt.live ? rt.live.homeUrl() : rt.acc.url).catch(() => {});
      });
    });
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      rt.crashes.push(Date.now());
      this.ev(id, 'caiu', `${details.reason}${details.exitCode ? ` (código ${details.exitCode})` : ''}`);
      if (shouldGiveUp(rt.crashes)) {
        this.ev(id, 'desistiu');
        this.setStatus(rt, 'gave-up', 'caiu muitas vezes; recarregue manualmente');
        return;
      }
      this.setStatus(rt, 'crashed', details.reason);
      this.later(rt, retryDelay(rt.attempt++), () => {
        rt.expectNav = true;
        wc.reload();
      });
    });
    let frozenTimer = null;
    wc.on('unresponsive', () => {
      // Modo jogo: a página congelada de propósito não responde à entrada até o ciclo "rodando" — não é travamento
      if (this.isCycling?.(rt.acc.id)) return;
      if (rt.status !== 'frozen') this.ev(id, 'travou');
      this.setStatus(rt, 'frozen');
      frozenTimer ??= this.later(rt, FROZEN_MS, () => {
        frozenTimer = null;
        wc.forcefullyCrashRenderer();
      });
    });
    wc.on('responsive', () => {
      if (frozenTimer) {
        clearTimeout(frozenTimer);
        rt.timers.delete(frozenTimer);
        frozenTimer = null;
      }
      if (rt.status === 'frozen') this.ev(id, 'voltou');
      this.setStatus(rt, 'ok');
    });
  }
}
