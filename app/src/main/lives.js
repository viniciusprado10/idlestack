// Lives da Twitch e da Kick por conta de jogo (versão 1.2.0). Cada live é uma WebContentsView na MESMA partição
// da conta de jogo (o login da plataforma e os bônus de live do jogo ficam naquela conta), criada com a fábrica
// segura (webPrefsForAccount), sem preload e sem popups. Sem rede própria (quem fala com a Twitch/Kick é a página),
// sem ler cookie/token: o estado vem só da sonda fixa (live.js, mundo isolado). Nada é clicado sozinho.
//
// Onde as views moram: numa janela própria fora da tela (como o estacionamento das contas), visível para o Chromium
// seguir tocando; a live selecionada na janela "Lives" vai para lá enquanto ela está aberta e na tela.
import { WebContentsView } from 'electron';
import { hardenAccountContents, webPrefsForAccount } from './security.js';
import { probeLive } from './live.js';
import {
  LIVES_TIMINGS,
  LiveWatch,
  PLATFORM_BASE,
  channelFromLiveUrl,
  cleanProbe,
  liveKey,
  liveUrl,
  loginUrl,
  planLives,
  sampleIssue,
  sanitizeLivesSettings,
} from '../shared/lives.js';

const HOST_SIZE = { width: 960, height: 540 };
const PROBE_TIMEOUT_MS = 5_000;

/** Resolve com o valor da promessa ou null depois de `ms` (um tique preso não trava os outros). */
function withTimeout(promise, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    t.unref?.();
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(null);
      },
    );
  });
}

/** Contas que têm lives: as de jogo (o tipo antigo "Live (Kick)" segue com a rotação própria em accounts.js). */
export function liveAccounts(config) {
  return (config?.accounts ?? []).filter((a) => a.kind !== 'live' && a.lives);
}

export class LiveManager {
  /**
   * getConfig(): config atual; sessionFor(id): prepara a sessão da conta (regras de segurança, uma vez);
   * createHostWindow({width,height}): janela fora da tela; onChange(): avisa as janelas;
   * bases/timings: só os e2e de desenvolvimento trocam.
   */
  constructor({ getConfig, sessionFor, createHostWindow, onChange, onEvent = null, bases = PLATFORM_BASE, timings = {}, now = Date.now }) {
    this.getConfig = getConfig;
    this.onEvent = onEvent; // 1.3.4: registro de eventos (na conta de jogo dona da live)
    this.sessionFor = sessionFor ?? (() => null);
    this.createHostWindow = createHostWindow;
    this.onChange = onChange ?? (() => {});
    this.bases = bases;
    this.t = { ...LIVES_TIMINGS, ...timings };
    this.now = now;
    this.runs = new Map(); // chave global → runtime da live aberta
    this.memo = new Map(); // chave global → { ended, retryAt, preemptAt, points } (sobrevive a fechar a view)
    this.logins = new Map(); // "conta|plataforma" → true/false (último que a sonda viu)
    this.states = new Map(); // chave global → estado das que não estão abertas
    this.paused = false;
    this.closed = false;
    this.host = null;
    this.win = null; // janela "Lives" (quando aberta)
    this.winShown = false;
    this.selected = null; // chave global da live mostrada na janela
    this.rect = null;
    this.timer = null;
    this.ticking = false;
    this.excluded = new Set(); // contas sendo removidas: nenhuma live delas abre
    this.lastKey = '';
  }

  accounts() {
    return liveAccounts(this.getConfig()).filter((a) => !this.excluded.has(a.id));
  }

  /** Conta sendo removida: fecha as lives dela e não abre mais até include(). */
  exclude(id) {
    this.excluded.add(id);
    const gone = Promise.all([...this.runs.values()].filter((rt) => rt.accountId === id).map((rt) => this.closeRun(rt.key)));
    this.reconcile();
    return gone;
  }

  include(id) {
    this.excluded.delete(id);
  }

  start() {
    if (this.timer || this.closed) return;
    this.timer = setInterval(() => this.tick().catch(() => {}), this.t.sampleMs);
    this.timer.unref?.();
    this.reconcile();
  }

  settings() {
    return sanitizeLivesSettings(this.getConfig()?.lives);
  }

  recheckMs() {
    return this.t.recheckOverrideMs ?? this.settings().recheckMin * 60_000;
  }

  /** Recalcula quais lives ficam abertas e abre/fecha o que mudou. */
  reconcile() {
    if (this.closed) return;
    const config = this.getConfig();
    const plan = planLives({
      accounts: liveAccounts(config).filter((a) => !this.excluded.has(a.id)),
      open: new Set(this.runs.keys()),
      memo: this.memo,
      now: this.now(),
      maxOpen: this.settings().maxOpen,
      paused: this.paused,
    });
    for (const k of [...this.runs.keys()]) if (!plan.open.has(k)) this.closeRun(k);
    for (const [k, { accountId, item }] of plan.open) {
      const rt = this.runs.get(k);
      if (rt) {
        rt.item = item;
        this.applyAudio(rt);
      } else this.openRun(k, accountId, item);
    }
    this.states = plan.states;
    this.place();
    if (!this.runs.size) this.destroyHost();
    // só avisa quando algo visível mudou (o tique roda a cada amostra)
    const key = JSON.stringify(this.snapshot(), (k, v) => (k === 'ramMB' || k === 'cpu' ? undefined : v));
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.onChange();
    }
  }

  ensureHost() {
    if (this.host && !this.host.isDestroyed?.()) return this.host;
    this.host = this.createHostWindow({ ...HOST_SIZE });
    this.host.showInactive?.();
    return this.host;
  }

  destroyHost() {
    const h = this.host;
    this.host = null;
    try {
      if (h && !h.isDestroyed?.()) h.destroy();
    } catch {}
  }

  /** Evento da live no registro da conta (falha no registro nunca atrapalha a live). */
  ev(rt, text) {
    try {
      this.onEvent?.(rt.accountId, 'live', `${rt.item.platform}/${rt.item.channel}: ${text}`);
    } catch {}
  }

  openRun(k, accountId, item) {
    this.sessionFor(accountId);
    const view = new WebContentsView({ webPreferences: webPrefsForAccount(accountId) });
    view.setBackgroundColor('#0f1115');
    const rt = { key: k, accountId, item, view, watch: new LiveWatch(this.t), where: null, lastInputAt: 0, reloadedAt: this.now(), ramMB: null, cpu: null };
    this.runs.set(k, rt);
    this.ev(rt, 'aberta');
    const wc = view.webContents;
    // live não abre popup nenhum (login é pela janela própria do botão "Entrar")
    hardenAccountContents(wc, { mayOpenPopup: () => false, accountName: () => '' });
    wc.on('will-prevent-unload', (e) => e.preventDefault());
    wc.on('input-event', (_e, input) => {
      if (input?.type === 'mouseDown' || input?.type === 'keyDown' || input?.type === 'rawKeyDown') rt.lastInputAt = this.now();
    });
    wc.on('render-process-gone', (_e, d) => {
      this.ev(rt, `a página caiu (${d?.reason ?? '?'}): recarregando em 5 s`);
      rt.watch.reset();
      setTimeout(() => this.runs.get(k) === rt && !wc.isDestroyed() && wc.reload(), 5_000).unref?.();
    });
    this.applyAudio(rt);
    this.moveTo(rt, 'host');
    wc.loadURL(this.urlOf(item)).catch(() => {}); // URL montada aqui no main a partir do nome validado
  }

  closeRun(k) {
    const rt = this.runs.get(k);
    if (!rt) return Promise.resolve();
    this.runs.delete(k);
    this.detach(rt);
    const wc = rt.view.webContents;
    if (wc.isDestroyed()) return Promise.resolve();
    return new Promise((resolve) => {
      wc.once('destroyed', resolve);
      setTimeout(resolve, 3_000).unref?.();
      wc.close();
    });
  }

  urlOf(item) {
    return liveUrl(item.platform, item.channel, this.bases);
  }

  applyAudio(rt) {
    const wc = rt.view.webContents;
    if (!wc.isDestroyed()) wc.setAudioMuted(rt.item.muted !== false);
  }

  detach(rt) {
    for (const w of [this.host, this.win]) {
      try {
        if (w && !w.isDestroyed?.()) w.contentView.removeChildView(rt.view);
      } catch {}
    }
    rt.where = null;
  }

  moveTo(rt, where) {
    const target = where === 'win' ? this.win : this.ensureHost();
    if (!target || target.isDestroyed?.()) return;
    if (rt.where !== where) {
      this.detach(rt);
      target.contentView.addChildView(rt.view);
      rt.where = where;
    }
    if (where === 'win') rt.view.setBounds(this.rect);
    else rt.view.setBounds({ x: 0, y: 0, ...HOST_SIZE });
    rt.view.setVisible(true);
  }

  /** A selecionada vai para a janela "Lives" (se ela estiver na tela e com área); o resto fica fora da tela. */
  place() {
    const show = this.win && !this.win.isDestroyed?.() && this.winShown && this.rect && this.rect.width > 0 && this.rect.height > 0;
    for (const rt of this.runs.values()) this.moveTo(rt, show && rt.key === this.selected ? 'win' : 'host');
  }

  /** Janela "Lives" aberta/fechada (null) e se está visível (não minimizada). */
  attachWindow(win) {
    if (this.win && this.win !== win) for (const rt of this.runs.values()) if (rt.where === 'win') this.moveTo(rt, 'host');
    this.win = win;
    this.winShown = Boolean(win);
    if (!win) this.selected = null;
    this.place();
  }

  setWindowShown(shown) {
    this.winShown = shown;
    this.place();
  }

  select(key) {
    this.selected = key;
    this.place();
  }

  setRect(rect) {
    this.rect = rect;
    this.place();
  }

  /** Uma amostra de cada live aberta: volta depois de raid, estado, pontos e login; depois replaneja. */
  async tick() {
    if (this.ticking || this.paused || this.closed) return;
    this.ticking = true;
    try {
      const now = this.now();
      await Promise.all(
        [...this.runs.values()].map(async (rt) => {
          const wc = rt.view.webContents;
          if (wc.isDestroyed()) return;
          const { platform, channel } = rt.item;
          const here = channelFromLiveUrl(platform, wc.getURL(), this.bases);
          if (here?.toLowerCase() !== channel.toLowerCase() && !wc.isLoading() && now - rt.lastInputAt >= this.t.returnAfterInputMs) {
            // raid ou clique levou a página para outro canal e ninguém mexe nela: volta ao canal certo
            rt.watch.reset();
            this.ev(rt, 'a página saiu do canal (raid?): voltando');
            wc.loadURL(this.urlOf(rt.item)).catch(() => {});
            return;
          }
          // a sonda pode nunca responder (página trocando de documento): espera no máximo PROBE_TIMEOUT_MS
          const raw = await withTimeout(probeLive(wc), Math.min(PROBE_TIMEOUT_MS, this.t.sampleMs));
          const sample = cleanProbe(raw);
          if (this.runs.get(rt.key) !== rt) return;
          const memo = this.memo.get(rt.key) ?? {};
          if (sample.points !== null) memo.points = sample.points;
          if (sample.login !== null) this.logins.set(`${rt.accountId}|${platform}`, sample.login);
          const before = rt.watch.state;
          const state = rt.watch.observe(sample);
          const stopped = Math.round((this.t.offlineSamples * this.t.sampleMs) / 1000);
          const onAir = (sample.air === true ? ', canal no ar' : '') + this.noteAd(rt, sample, raw !== null, now);
          if (rt.watch.reload) {
            // 1.3.4: parada há N amostras: recarrega antes de dar como encerrada (1.3.7: no ar, insiste sem encerrar)
            this.ev(rt, `vídeo sem andar há ${stopped} s (${sampleIssue(raw)}${onAir}): recarregando a página`);
            wc.loadURL(this.urlOf(rt.item)).catch(() => {});
          } else if (state !== before) {
            if (state === 'ao-vivo') this.ev(rt, 'ao vivo (vídeo andando)');
            else if (state === 'trocando') this.ev(rt, `travou (${sampleIssue(raw)}${onAir}): conferindo`);
            else if (state === 'encerrada') this.ev(rt, `encerrada (${sampleIssue(raw)} há ${stopped} s${rt.watch.tries ? ', mesmo depois de recarregar' : ''}): confere de novo em ${Math.round(this.recheckMs() / 60_000) || 1} min`);
          }
          if (state === 'ao-vivo') memo.ended = false;
          if (state === 'encerrada') {
            // descarrega e reconfere depois; a de cima só toma a vaga de volta depois de preemptAt
            const wait = this.recheckMs();
            Object.assign(memo, { ended: true, offline: sample.air === false ? (sample.playing ? 'reprise' : 'offline') : null, retryAt: now + wait, preemptAt: now + Math.max(wait, this.t.priorityMs) });
          }
          this.memo.set(rt.key, memo);
        }),
      );
    } finally {
      this.ticking = false;
    }
    this.reconcile();
  }

  /**
   * 1.3.8: anúncio começou/acabou no registro (na precisão da amostra, 15 s) e o trecho para a linha de travada:
   * durante o anúncio ou logo depois dele (até 2 min). Reprise em canal offline não conta.
   */
  noteAd(rt, sample, answered, now) {
    const sec = (ms) => Math.round(ms / 1000);
    if (answered && sample.ad && sample.air !== false) {
      if (rt.adSince === undefined) {
        rt.adSince = now;
        this.ev(rt, 'anúncio na tela');
      }
    } else if (answered && rt.adSince !== undefined) {
      this.ev(rt, `anúncio acabou (cerca de ${sec(now - rt.adSince)} s)`);
      rt.adSince = undefined;
      rt.adEndedAt = now;
    }
    if (rt.adSince !== undefined) return ', durante anúncio';
    if (rt.adEndedAt !== undefined && now - rt.adEndedAt <= 120_000) return `, anúncio acabou há ${sec(now - rt.adEndedAt)} s`;
    return '';
  }

  /** Métricas da amostragem (main): { [chave global]: { ramMB, cpu } }. Acima do limite de RAM: recarrega. */
  onMetrics(byKey) {
    const limit = this.settings().memLimitMB;
    const now = this.now();
    for (const rt of this.runs.values()) {
      const m = byKey?.[rt.key];
      rt.ramMB = m?.ramMB ?? null;
      rt.cpu = m?.cpu ?? null;
      if (limit && rt.ramMB > limit && now - rt.reloadedAt >= this.t.memReloadMs && !this.paused) {
        rt.reloadedAt = now;
        rt.watch.reset();
        this.ev(rt, `RAM em ${Math.round(rt.ramMB)} MB (limite ${limit} MB): recarregando`);
        const wc = rt.view.webContents;
        if (!wc.isDestroyed()) wc.loadURL(this.urlOf(rt.item)).catch(() => {});
      }
    }
  }

  /** [chave de métrica, webContents] de cada live aberta (a chave começa com "live|"). */
  *contentsEntries() {
    for (const rt of this.runs.values()) yield [`live|${rt.key}`, rt.view.webContents];
  }

  get openCount() {
    return this.runs.size;
  }

  reload(key) {
    const rt = this.runs.get(key);
    if (!rt) return false;
    rt.watch.reset();
    rt.lastInputAt = 0;
    const wc = rt.view.webContents;
    if (!wc.isDestroyed()) wc.loadURL(this.urlOf(rt.item)).catch(() => {});
    return true;
  }

  /** Ligar (de novo) uma live tira a espera de encerrada: confere na hora se houver vaga. */
  forgetEnded(key) {
    const m = this.memo.get(key);
    if (m) m.ended = false;
  }

  /** Conta removida ou live removida: esquece pontos/estado. */
  forget(prefix) {
    for (const k of [...this.memo.keys()]) if (k === prefix || k.startsWith(`${prefix}|`)) this.memo.delete(k);
    for (const k of [...this.logins.keys()]) if (k.startsWith(`${prefix}|`)) this.logins.delete(k);
  }

  /** Recarrega as lives abertas de uma plataforma na conta (depois do login). */
  reloadPlatform(accountId, platform) {
    for (const rt of this.runs.values()) if (rt.accountId === accountId && rt.item.platform === platform) this.reload(rt.key);
  }

  loginUrl(platform) {
    return loginUrl(platform, this.bases);
  }

  /** "Pausar tudo": fecha todas as lives (a lista não muda); resolve quando as páginas saíram. */
  pause() {
    this.paused = true;
    const gone = Promise.all([...this.runs.keys()].map((k) => this.closeRun(k)));
    this.reconcile();
    return gone;
  }

  resume() {
    this.paused = false;
    this.reconcile();
  }

  /** App saindo. */
  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = null;
    const gone = Promise.all([...this.runs.keys()].map((k) => this.closeRun(k)));
    this.destroyHost();
    return gone;
  }

  /** Estado para a janela "Lives": por conta e live (estado, pontos, RAM/CPU, URL montada aqui) e login por plataforma. */
  snapshot() {
    const accounts = {};
    let ramMB = 0;
    let cpu = 0;
    for (const acc of this.accounts()) {
      const items = {};
      for (const it of acc.lives.items) {
        const k = `${acc.id}|${liveKey(it.platform, it.channel)}`;
        const rt = this.runs.get(k);
        const memo = this.memo.get(k);
        items[liveKey(it.platform, it.channel)] = {
          state: rt ? rt.watch.state : (this.states.get(k) ?? (it.enabled ? 'reserva' : 'desligada')),
          open: Boolean(rt),
          offline: rt ? null : (memo?.offline ?? null), // 1.3.8: por que está encerrada ("offline"/"reprise")
          points: memo?.points ?? null,
          ramMB: rt?.ramMB ?? null,
          cpu: rt?.cpu ?? null,
          url: this.urlOf(it),
        };
        if (rt?.ramMB) ramMB += rt.ramMB;
        if (rt?.cpu) cpu += rt.cpu;
      }
      const login = (p) => this.logins.get(`${acc.id}|${p}`) ?? null;
      accounts[acc.id] = { items, login: { twitch: login('twitch'), kick: login('kick') } };
    }
    return { paused: this.paused, open: this.runs.size, totals: { ramMB, cpu: Math.round(cpu * 10) / 10 }, accounts };
  }
}
