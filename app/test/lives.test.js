// Lives da Twitch e da Kick por conta de jogo (1.2.0): validação por plataforma, plano de abertas (limite, Ordem
// e reserva, encerradas), ligar/desligar por plataforma, migração do tipo antigo, IPC/preload da janela Lives e o
// LiveManager com um 'electron' falso.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

vi.mock('electron', () => {
  class FakeContents {
    constructor() {
      this.listeners = {};
      this.destroyed = false;
      this.url = '';
      this.sample = null;
    }
    on(ev, fn) {
      (this.listeners[ev] ??= []).push(fn);
    }
    once(ev, fn) {
      this.on(ev, fn);
    }
    emit(ev, ...args) {
      for (const fn of this.listeners[ev] ?? []) fn(...args);
    }
    setWindowOpenHandler(fn) {
      this.openHandler = fn;
    }
    isDestroyed() {
      return this.destroyed;
    }
    isLoading() {
      return false;
    }
    getURL() {
      return this.url;
    }
    setAudioMuted(m) {
      this.muted = m;
    }
    loadURL(url) {
      this.url = url;
      this.loads = (this.loads ?? 0) + 1;
      return Promise.resolve();
    }
    reload() {}
    executeJavaScriptInIsolatedWorld() {
      if (this.sample === 'trava') return new Promise(() => {}); // página trocando de documento: nunca responde
      return Promise.resolve(this.sample);
    }
    close() {
      this.destroyed = true;
      this.emit('destroyed');
    }
  }
  class WebContentsView {
    constructor(opts) {
      this.opts = opts;
      this.webContents = new FakeContents();
      globalThis.__views = [...(globalThis.__views ?? []), this];
    }
    setBackgroundColor() {}
    setVisible(v) {
      this.visible = v;
    }
    setBounds(b) {
      this.bounds = b;
    }
  }
  return { WebContentsView };
});

const L = await import('../src/shared/lives.js');
const { LiveManager } = await import('../src/main/lives.js');
const { LIVES_VALIDATORS, LIVES_CHANNELS, VALIDATORS, isTrustedSender, registerIpc } = await import('../src/main/ipc.js');
const { sanitizeConfig, sanitizeAccount } = await import('../src/main/config.js');
const { checkSources, loadSources } = await import('../scripts/check-security.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const A = '11111111-2222-4333-8444-555555555555';
const B = '21111111-2222-4333-8444-555555555555';
const it_ = (platform, channel, enabled = true) => ({ platform, channel, enabled, muted: true });
const acct = (id, items, extra = {}) => ({ id, lives: { ordered: true, max: null, items, ...extra } });
const keys = (plan) => [...plan.open.keys()];

describe('canais por plataforma', () => {
  it('Twitch: [A-Za-z0-9_]{3,25}; Kick: [A-Za-z0-9_-]{1,25}', () => {
    for (const ok of ['abc', 'Canal_1', 'a'.repeat(25)]) expect(L.isLiveChannel('twitch', ok)).toBe(true);
    for (const bad of ['ab', 'a-b', 'a'.repeat(26), 'á', 'a b', '../x', '', null]) expect(L.isLiveChannel('twitch', bad)).toBe(false);
    for (const ok of ['a', 'x-y', 'Canal_1', 'a'.repeat(25)]) expect(L.isLiveChannel('kick', ok)).toBe(true);
    for (const bad of ['', 'a'.repeat(26), 'a/b', 'a?x', 'á']) expect(L.isLiveChannel('kick', bad)).toBe(false);
    expect(L.isLiveChannel('youtube', 'abc')).toBe(false);
  });
  it('caminhos do site que não são canal ficam de fora', () => {
    expect(L.isLiveChannel('twitch', 'login')).toBe(false);
    expect(L.isLiveChannel('twitch', 'Directory')).toBe(false);
    expect(L.isLiveChannel('kick', 'categories')).toBe(false);
  });
  it('parseLiveInput: nome, @nome, twitch.tv/nome e kick.com/nome (o endereço decide a plataforma)', () => {
    expect(L.parseLiveInput('fulano', 'twitch')).toEqual({ platform: 'twitch', channel: 'fulano' });
    expect(L.parseLiveInput('@fulano', 'kick')).toEqual({ platform: 'kick', channel: 'fulano' });
    expect(L.parseLiveInput('https://www.twitch.tv/Fulano_1?x=1', 'kick')).toEqual({ platform: 'twitch', channel: 'Fulano_1' });
    expect(L.parseLiveInput('kick.com/x-y', 'twitch')).toEqual({ platform: 'kick', channel: 'x-y' });
    expect(L.parseLiveInput('x-y', 'twitch').error).toMatch(/Twitch/);
    expect(L.parseLiveInput('https://evil.example/fulano', 'twitch').error).toBeTruthy();
    expect(L.parseLiveInput('twitch.tv/../x', 'twitch').error).toBeTruthy();
    expect(L.parseLiveInput('', 'twitch').error).toBeTruthy();
  });
  it('URL só com a base fixa; canal da URL só na mesma origem (com base de teste em subpasta)', () => {
    expect(L.liveUrl('twitch', 'abc')).toBe('https://www.twitch.tv/abc');
    expect(L.liveUrl('kick', 'x-y')).toBe('https://kick.com/x-y');
    expect(() => L.liveUrl('twitch', 'x-y')).toThrow();
    expect(() => L.liveUrl('kick', '../evil')).toThrow();
    expect(L.loginUrl('twitch')).toBe('https://www.twitch.tv/login');
    expect(L.channelFromLiveUrl('twitch', 'https://www.twitch.tv/abc/videos')).toBe('abc');
    expect(L.channelFromLiveUrl('twitch', 'https://www.twitch.tv.evil.io/abc')).toBe(null);
    const bases = { twitch: 'http://127.0.0.1:9/twitch', kick: 'http://127.0.0.1:9/kick' };
    expect(L.channelFromLiveUrl('kick', 'http://127.0.0.1:9/kick/vivo1', bases)).toBe('vivo1');
    expect(L.channelFromLiveUrl('kick', 'http://127.0.0.1:9/twitch/vivo1', bases)).toBe(null);
  });
  it('pontos: "1.234", "1,2 mil", "12.5K" → número; texto qualquer → null', () => {
    expect(L.parsePoints('1.234')).toBe(1234);
    expect(L.parsePoints('1,234')).toBe(1234);
    expect(L.parsePoints('1,2 mil')).toBe(1200);
    expect(L.parsePoints('12.5K')).toBe(12500);
    expect(L.parsePoints('2M')).toBe(2_000_000);
    expect(L.parsePoints('abc')).toBe(null);
    expect(L.parsePoints('1'.repeat(20))).toBe(null);
    expect(L.cleanProbe({ video: true, playing: true, t: 3, points: '1.500', login: 'sim' })).toEqual({ video: true, playing: true, t: 3, points: 1500, login: null, air: null, ad: false });
  });
});

describe('config e migração', () => {
  it('conta de jogo ganha lives saneadas (sem repetidos, sem inválidos, sem som por padrão)', () => {
    const acc = sanitizeAccount({
      id: A,
      url: 'https://jogo.example/',
      lives: { ordered: false, max: 99, items: [it_('twitch', 'abc'), { platform: 'twitch', channel: 'ABC' }, { platform: 'kick', channel: 'a b' }, { platform: 'kick', channel: 'k1', muted: false }] },
    });
    expect(acc.lives).toEqual({ ordered: false, max: 20, items: [it_('twitch', 'abc'), { platform: 'kick', channel: 'k1', enabled: true, muted: false }] });
    expect(sanitizeAccount({ id: A, url: 'https://jogo.example/' }).lives).toEqual({ ordered: true, max: null, items: [] });
    expect(sanitizeConfig({}).lives).toEqual({ maxOpen: 3, recheckMin: 5, memLimitMB: 1536 });
    expect(sanitizeConfig({ lives: { maxOpen: 0, recheckMin: 999 } }).lives).toMatchObject({ maxOpen: 1, recheckMin: 60 });
  });
  it('conta "Live (Kick)" antiga continua do mesmo jeito (mesmo id/partição: login da Kick mantido)', () => {
    const old = { id: A, kind: 'live', name: 'Minha live', channels: ['um', 'dois'], running: true };
    const cfg = sanitizeConfig({ accounts: [old] });
    expect(cfg.accounts[0]).toMatchObject({ id: A, kind: 'live', channels: ['um', 'dois'], url: 'https://kick.com/um' });
    expect(cfg.accounts[0].lives).toBeUndefined();
  });
  it('importar os canais da conta antiga: viram lives da Kick ligadas, sem repetir', () => {
    const items = L.legacyLiveItems({ kind: 'live', channels: ['um', 'dois'] });
    expect(items).toEqual([it_('kick', 'um'), it_('kick', 'dois')]);
    expect(L.legacyLiveItems({ url: 'https://x' })).toEqual([]);
    const merged = L.mergeLiveItems([it_('kick', 'UM'), it_('twitch', 'abc')], items);
    expect(merged.added).toBe(1);
    expect(merged.items.map((x) => x.channel)).toEqual(['UM', 'abc', 'dois']);
  });
  it('copiar lista respeita o máximo por conta', () => {
    const many = Array.from({ length: 40 }, (_, i) => it_('kick', `c${i}`));
    expect(L.mergeLiveItems([], many).items).toHaveLength(L.MAX_LIVES_PER_ACCOUNT);
  });
});

describe('ligar/desligar por plataforma e ordem', () => {
  const items = [it_('twitch', 'tw1'), it_('kick', 'k1'), it_('twitch', 'tw2'), it_('kick', 'k2', false)];
  it('setPlatformEnabled mexe só na plataforma escolhida', () => {
    const off = L.setPlatformEnabled(items, 'twitch', false);
    expect(off.map((x) => x.enabled)).toEqual([false, true, false, false]);
    const on = L.setPlatformEnabled(items, 'kick', true);
    expect(on.map((x) => x.enabled)).toEqual([true, true, true, true]);
  });
  it('moveLiveItem reordena dentro da plataforma sem tocar na outra', () => {
    const next = L.moveLiveItem(items, 'twitch', 'tw2', 0);
    expect(next.map((x) => x.channel)).toEqual(['tw2', 'k1', 'tw1', 'k2']);
    expect(L.moveLiveItem(items, 'twitch', 'tw2', 5)).toBe(null);
    expect(L.moveLiveItem(items, 'twitch', 'nada', 0)).toBe(null);
  });
  it('contadores por aba', () => {
    expect(L.liveCounts({ items })).toEqual({ twitch: 2, kick: 2 });
  });
});

describe('plano: limite, Ordem e reserva, encerradas', () => {
  const five = ['a1', 'a2', 'a3', 'a4', 'a5'].map((c) => it_('twitch', c));
  it('limite global: só N abertas; o resto vira reserva (com Ordem e reserva)', () => {
    const plan = L.planLives({ accounts: [acct(A, five)], maxOpen: 3 });
    expect(keys(plan)).toEqual([`${A}|twitch:a1`, `${A}|twitch:a2`, `${A}|twitch:a3`]);
    expect(plan.states.get(`${A}|twitch:a4`)).toBe('reserva');
  });
  it('limite da conta vale junto do global; o global é dividido na ordem das contas', () => {
    const plan = L.planLives({ accounts: [acct(A, five, { max: 2 }), acct(B, five)], maxOpen: 3 });
    expect(keys(plan)).toEqual([`${A}|twitch:a1`, `${A}|twitch:a2`, `${B}|twitch:a1`]);
    expect(plan.states.get(`${B}|twitch:a2`)).toBe('reserva');
  });
  it('desligadas não contam; Twitch antes da Kick na mesma conta', () => {
    const items = [it_('kick', 'k1'), it_('twitch', 'tw1', false), it_('twitch', 'tw2')];
    const plan = L.planLives({ accounts: [acct(A, items)], maxOpen: 2 });
    expect(keys(plan)).toEqual([`${A}|twitch:tw2`, `${A}|kick:k1`]);
    expect(plan.states.get(`${A}|twitch:tw1`)).toBe('desligada');
  });
  it('encerrada sai e a reserva entra; depois do intervalo, reconfere', () => {
    const memo = new Map([[`${A}|twitch:a1`, { ended: true, retryAt: 1000, preemptAt: 5000 }]]);
    const open = new Set([`${A}|twitch:a2`, `${A}|twitch:a3`]);
    const plan = L.planLives({ accounts: [acct(A, five)], maxOpen: 3, memo, open, now: 500 });
    expect(keys(plan)).toEqual([`${A}|twitch:a2`, `${A}|twitch:a3`, `${A}|twitch:a4`]);
    expect(plan.states.get(`${A}|twitch:a1`)).toBe('encerrada');
    // passou retryAt mas não preemptAt: não tira a vaga de quem está aberta embaixo
    const open2 = new Set(keys(plan));
    const later = L.planLives({ accounts: [acct(A, five)], maxOpen: 3, memo, open: open2, now: 2000 });
    expect(keys(later)).toEqual([`${A}|twitch:a2`, `${A}|twitch:a3`, `${A}|twitch:a4`]);
    expect(later.states.get(`${A}|twitch:a1`)).toBe('reserva');
    // passou preemptAt: a de cima volta a ser conferida e a última aberta vai para a reserva
    const after = L.planLives({ accounts: [acct(A, five)], maxOpen: 3, memo, open: open2, now: 6000 });
    expect(keys(after)).toEqual([`${A}|twitch:a1`, `${A}|twitch:a2`, `${A}|twitch:a3`]);
    // com vaga livre, reconfere já em retryAt
    const free = L.planLives({ accounts: [acct(A, five)], maxOpen: 5, memo, open: new Set(), now: 1500 });
    expect(keys(free)[0]).toBe(`${A}|twitch:a1`);
  });
  it('Ordem e reserva desligada: as abertas ficam; vaga livre vai para a próxima', () => {
    const open = new Set([`${A}|twitch:a4`, `${A}|twitch:a5`]);
    const plan = L.planLives({ accounts: [acct(A, five, { ordered: false })], maxOpen: 3, open });
    expect(keys(plan)).toEqual([`${A}|twitch:a1`, `${A}|twitch:a4`, `${A}|twitch:a5`]);
    expect(plan.states.get(`${A}|twitch:a2`)).toBe('sem-vaga');
  });
  it('pausado: nada abre', () => {
    const plan = L.planLives({ accounts: [acct(A, five)], maxOpen: 3, paused: true });
    expect(plan.open.size).toBe(0);
    expect(plan.states.get(`${A}|twitch:a1`)).toBe('pausada');
  });
  it('LiveWatch: vídeo andando = ao vivo; parado N amostras = recarrega uma vez; parado de novo = encerrada', () => {
    const w = new L.LiveWatch({ offlineSamples: 3 });
    expect(w.observe({ video: true, playing: true, t: 1 })).toBe('trocando');
    expect(w.observe({ video: true, playing: true, t: 2 })).toBe('ao-vivo');
    expect(w.observe({ video: false })).toBe('ao-vivo');
    expect(w.observe({ video: false })).toBe('trocando');
    expect(w.reload).toBe(false);
    expect(w.observe({ video: false })).toBe('trocando'); // 1.3.4: em vez de encerrada, recarrega
    expect(w.reload).toBe(true);
    expect(w.observe({ video: false })).toBe('trocando');
    expect(w.reload).toBe(false); // só uma vez
    expect(w.observe({ video: false })).toBe('trocando');
    expect(w.observe({ video: false })).toBe('encerrada');
  });
  it('LiveWatch: travada que volta depois de recarregar fica ao vivo e ganha nova chance de recarregar', () => {
    const w = new L.LiveWatch({ offlineSamples: 2 });
    w.observe({ video: true, playing: true, t: 1 });
    expect(w.observe({ video: true, playing: true, t: 5 })).toBe('ao-vivo');
    w.observe({ video: true, playing: true, t: 5 }); // parou
    w.observe({ video: true, playing: true, t: 5 });
    expect(w.reload).toBe(true);
    w.observe({ video: true, playing: true, t: 0.5 }); // página nova
    expect(w.observe({ video: true, playing: true, t: 3 })).toBe('ao-vivo');
    w.observe({ video: true, playing: false, t: 3 });
    w.observe({ video: true, playing: false, t: 3 });
    expect(w.reload).toBe(true); // travou de novo mais tarde: recarrega de novo antes de desistir
    expect(w.state).toBe('trocando');
  });
  it('1.3.7: canal no ar com o player parado nunca é encerrado: recarrega de novo com espera crescente', () => {
    const w = new L.LiveWatch({ offlineSamples: 2 });
    const reloads = [];
    for (let i = 1; i <= 30; i++) {
      expect(w.observe({ video: true, playing: false, t: 0, air: true })).toBe('trocando');
      if (w.reload) reloads.push(i);
    }
    expect(reloads).toEqual([2, 4, 8, 16, 24]); // 2, 2, 4, 8, 8 amostras: não fica recarregando sem parar
    w.observe({ video: true, playing: true, t: 1, air: true });
    expect(w.observe({ video: true, playing: true, t: 2, air: true })).toBe('ao-vivo');
    // depois a live acaba de verdade
    w.observe({ video: false, air: false });
    expect(w.observe({ video: false, air: false })).toBe('encerrada');
    expect(w.reload).toBe(false);
  });
  it('1.3.7: canal offline reprisando um vídeo antigo não conta como ao vivo e encerra sem recarregar', () => {
    const w = new L.LiveWatch({ offlineSamples: 3 });
    expect(w.observe({ video: true, playing: true, t: 1, air: false })).toBe('trocando');
    expect(w.observe({ video: true, playing: true, t: 9, air: false })).toBe('trocando');
    expect(w.observe({ video: true, playing: true, t: 20, air: false })).toBe('encerrada');
    expect(w.reload).toBe(false);
    expect(L.sampleIssue({ video: true, playing: true, air: false })).toBe('canal offline, tocando reprise');
    expect(L.sampleIssue({ video: true, playing: false, air: false })).toBe('canal offline');
    expect(L.cleanProbe({ air: 'sim' }).air).toBe(null);
    expect(L.cleanProbe({ air: false }).air).toBe(false);
  });
  it('1.3.7: o vídeo não depende do processo de GPU dividido com os jogos', () => {
    expect(fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8')).toMatch(/^app\.commandLine\.appendSwitch\('disable-accelerated-video-decode'\);$/m);
  });
  it('1.3.5: contador configuradas/abertas/ao vivo por conta e no total; aba da janela', () => {
    const snap = {
      accounts: {
        [A]: {
          items: {
            'twitch:a': { state: 'ao-vivo', open: true },
            'twitch:b': { state: 'trocando', open: true },
            'kick:c': { state: 'ao-vivo', open: true },
            'kick:d': { state: 'ao-vivo', open: true },
            'twitch:e': { state: 'encerrada', open: false },
            'twitch:f': { state: 'reserva', open: false },
          },
        },
        [B]: { items: {} },
      },
    };
    const t = L.tallyLives(snap);
    expect(t.byAccount[A]).toEqual({ total: 6, open: 4, live: 3, platform: 'kick' });
    expect(t.byAccount[B]).toBeUndefined(); // sem lives: sem contador
    expect(t.sum).toEqual({ total: 6, open: 4, live: 3 });
    expect(L.tallyLives(null)).toEqual({ byAccount: {}, sum: { total: 0, open: 0, live: 0 } });
    expect(L.tallyLives({ accounts: { [A]: { items: { 'twitch:x': { state: 'reserva', open: false } } } } }).byAccount[A].platform).toBe('twitch');
    expect(L.liveTallyText(t.byAccount[A])).toEqual({ text: '6/4/3', title: '6 lives configuradas · 4 abertas · 3 ao vivo agora' });
    expect(L.liveTallyText({ total: 1, open: 1, live: 0 }).title).toBe('1 live configurada · 1 aberta · 0 ao vivo agora');
    expect(L.liveTallyText({ total: 0, open: 0, live: 0 })).toEqual({ text: '', title: '' });
  });
  it('sampleIssue: motivo legível para o registro', () => {
    expect(L.sampleIssue(null)).toBe('a página não respondeu');
    expect(L.sampleIssue({ video: false })).toBe('sem vídeo na página');
    expect(L.sampleIssue({ video: true, playing: false })).toBe('vídeo pausado ou carregando');
    expect(L.sampleIssue({ video: true, playing: true, t: 3 })).toBe('vídeo parado');
  });
  it('textos de estado explicam o que acontece', () => {
    expect(L.liveStateInfo('encerrada', { recheckMin: 7 }).detail).toBe('Encerrada: volta sozinha quando o canal entrar ao vivo (confere a cada 7 min).');
    expect(L.liveStateInfo('reserva').label).toBe('reserva');
    // 1.3.8: offline e reprise ditos com todas as letras
    expect(L.liveStateInfo('encerrada', { offline: 'reprise' })).toMatchObject({ label: 'offline (reprise)', detail: expect.stringMatching(/vídeo antigo, não é ao vivo/) });
    expect(L.liveStateInfo('encerrada', { offline: 'offline' }).label).toBe('offline');
    expect(L.liveStateInfo('encerrada').label).toBe('encerrada');
  });
});

describe('IPC e preload da janela Lives', () => {
  it('canais validados: nome pela regra da plataforma, plataforma conhecida, limites', () => {
    const add = LIVES_VALIDATORS['lives:add'];
    expect(add({ accountId: A, platform: 'twitch', channel: 'abc', url: 'https://evil/' })).toEqual({ accountId: A, platform: 'twitch', channel: 'abc' });
    expect(() => add({ accountId: A, platform: 'twitch', channel: 'a-b' })).toThrow();
    expect(() => add({ accountId: A, platform: 'youtube', channel: 'abc' })).toThrow();
    expect(() => add({ accountId: 'x', platform: 'kick', channel: 'abc' })).toThrow();
    expect(LIVES_VALIDATORS['lives:setAll']({ accountId: A, platform: 'kick', enabled: true })).toEqual({ accountId: A, platform: 'kick', enabled: true });
    expect(() => LIVES_VALIDATORS['lives:settings']({ maxOpen: 0 })).toThrow();
    expect(() => LIVES_VALIDATORS['lives:settings']({ recheckMin: 61 })).toThrow();
    expect(LIVES_VALIDATORS['lives:accountSettings']({ accountId: A, ordered: false, max: null })).toEqual({ accountId: A, ordered: false, max: null });
    expect(() => LIVES_VALIDATORS['lives:copyTo']({ accountId: A, targets: [] })).toThrow();
    expect(LIVES_VALIDATORS['lives:bounds'](null)).toBe(null);
    expect(LIVES_VALIDATORS['lives:select']({ accountId: null })).toEqual({ accountId: null });
    expect(() => LIVES_VALIDATORS['lives:state']({ x: 1 })).toThrow();
    // a UI principal só abre a janela; os canais lives:* não estão na allowlist dela
    expect(VALIDATORS['app:openLives']()).toBe(null);
    expect(VALIDATORS['app:openLives']({ accountId: A })).toEqual({ accountId: A }); // 1.3.5: contador da conta
    expect(() => VALIDATORS['app:openLives']({ accountId: 'x' })).toThrow();
    expect(() => VALIDATORS['app:openLives']({ accountId: A, url: 'https://evil/' })).toThrow();
    expect(Object.keys(VALIDATORS).some((c) => c.startsWith('lives:'))).toBe(false);
  });
  it('só a página da janela Lives chama os canais lives:* (a UI principal é recusada)', async () => {
    const livesWc = { mainFrame: {} };
    const uiWc = { mainFrame: {} };
    const handlers = Object.fromEntries(LIVES_CHANNELS.map((c) => [c, vi.fn(() => 'ok')]));
    const registered = new Map();
    registerIpc({ handle: (c, fn) => registered.set(c, fn) }, () => livesWc, handlers, LIVES_VALIDATORS);
    const call = registered.get('lives:state');
    expect(await call({ sender: livesWc, senderFrame: livesWc.mainFrame })).toEqual({ ok: true, value: 'ok' });
    expect(await call({ sender: uiWc, senderFrame: uiWc.mainFrame })).toEqual({ ok: false, error: 'remetente não autorizado' });
    expect(isTrustedSender({ sender: livesWc, senderFrame: {} }, livesWc)).toBe(false);
  });
  it('preload mínimo: expõe window.lives e só chama canais da allowlist', async () => {
    const invoked = [];
    let name = null;
    let api = null;
    const electron = {
      contextBridge: { exposeInMainWorld: (n, a) => ((name = n), (api = a)) },
      ipcRenderer: { invoke: async (c, p) => (invoked.push([c, p]), { ok: true, value: null }), on() {}, removeListener() {} },
    };
    const code = fs.readFileSync(path.join(here, '../src/preload/lives.cjs'), 'utf8');
    vm.runInNewContext(code, { require: (m) => (m === 'electron' ? electron : (() => { throw new Error(m); })()) });
    expect(name).toBe('lives');
    for (const [k, fn] of Object.entries(api)) {
      if (k.startsWith('on')) continue;
      await fn(A, 'twitch', 'abc', true).catch(() => {});
    }
    expect(invoked.length).toBeGreaterThan(10);
    for (const [c] of invoked) expect(LIVES_CHANNELS).toContain(c);
  });
  it('lives.html: mesma CSP estrita da UI', () => {
    const html = fs.readFileSync(path.join(here, '../src/renderer/lives.html'), 'utf8');
    expect(html).toContain("default-src 'none'; script-src 'self'; style-src 'self'");
    expect(html).not.toMatch(/unsafe-inline|unsafe-eval/);
  });
});

describe('check-security (1.2.0)', () => {
  it('o código atual passa', () => {
    expect(checkSources(loadSources())).toEqual([]);
  });
  it('view de live sem a fábrica, janela em lives.js ou webPreferences solto no main são recusados', () => {
    const files = loadSources();
    const swap = (rel, fn) => files.map((f) => (f.rel === rel ? { ...f, text: fn(f.text) } : f));
    const bad1 = swap('main/lives.js', (t) => t.replace('new WebContentsView({ webPreferences: webPrefsForAccount(accountId) })', 'new WebContentsView({ webPreferences: { sandbox: true } })'));
    expect(checkSources(bad1).join('\n')).toMatch(/S12 main\/lives\.js/);
    const bad2 = swap('main/main.js', (t) => t.replace("webPreferences: webPrefsForAccount(accountId),", 'webPreferences: { partition: x },'));
    expect(checkSources(bad2).join('\n')).toMatch(/webPreferences fora da fábrica/);
    const bad3 = swap('main/lives.js', (t) => `${t}\nconst x = wc.executeJavaScript('1');\n`);
    expect(checkSources(bad3).join('\n')).toMatch(/S37/);
  });
});

describe('LiveManager (electron falso)', () => {
  const play = (t) => ({ video: true, playing: true, t });
  function setup(items, { maxOpen = 2, ordered = true, sampleMs, onEvent } = {}) {
    globalThis.__views = [];
    const config = { accounts: [{ id: A, name: 'Jogo', lives: { ordered, max: null, items } }], lives: { maxOpen, recheckMin: 5, memLimitMB: 1536 } };
    let now = 0;
    const host = { contentView: { children: new Set(), addChildView(v) { this.children.add(v); }, removeChildView(v) { this.children.delete(v); } }, isDestroyed: () => false, destroy() { this.dead = true; }, showInactive() {} };
    const m = new LiveManager({
      getConfig: () => config,
      createHostWindow: () => host,
      onEvent,
      bases: { twitch: 'http://t.test/tw', kick: 'http://k.test/k' },
      timings: { offlineSamples: 2, recheckOverrideMs: 1000, priorityMs: 1000, returnAfterInputMs: 0, ...(sampleMs ? { sampleMs } : {}) },
      now: () => now,
    });
    return { m, config, host, setNow: (n) => (now = n), wc: (k) => m.runs.get(`${A}|${k}`)?.view.webContents };
  }

  it('abre até o limite com a fábrica segura, sem som e com a URL montada no main', () => {
    const { m, wc } = setup([it_('twitch', 'tw1'), it_('kick', 'k1'), it_('twitch', 'tw2')]);
    m.reconcile();
    expect([...m.runs.keys()]).toEqual([`${A}|twitch:tw1`, `${A}|twitch:tw2`]);
    expect(wc('twitch:tw1').url).toBe('http://t.test/tw/tw1');
    expect(wc('twitch:tw1').muted).toBe(true);
    const view = m.runs.get(`${A}|twitch:tw1`).view;
    expect(view.opts.webPreferences).toMatchObject({ partition: `persist:acct-${A}`, sandbox: true, contextIsolation: true });
    expect(view.opts.webPreferences.preload).toBeUndefined();
    expect(wc('twitch:tw1').openHandler({ url: 'https://www.twitch.tv/x' })).toEqual({ action: 'deny' }); // sem popups
    expect(m.snapshot().accounts[A].items['kick:k1'].state).toBe('reserva');
  });

  it('encerrada: fecha, a reserva entra; depois do intervalo reconfere e a de cima volta', async () => {
    const events = [];
    const { m, wc, setNow } = setup([it_('twitch', 'tw1'), it_('twitch', 'tw2'), it_('kick', 'k1')], { onEvent: (...e) => events.push(e) });
    m.reconcile();
    const tw1 = wc('twitch:tw1');
    tw1.sample = { video: false, playing: false, t: 0 }; // sem vídeo
    wc('twitch:tw2').sample = play(1);
    await m.tick();
    wc('twitch:tw2').sample = play(2);
    await m.tick();
    // 1.3.4: primeiro recarrega a página parada (player travado volta assim)
    expect(m.runs.has(`${A}|twitch:tw1`)).toBe(true);
    expect(tw1.loads).toBe(2);
    expect(m.snapshot().accounts[A].items['twitch:tw1'].state).toBe('trocando');
    wc('twitch:tw2').sample = play(3);
    await m.tick();
    wc('twitch:tw2').sample = play(4);
    await m.tick();
    expect(m.runs.has(`${A}|twitch:tw1`)).toBe(false);
    const texts = events.filter(([id, type]) => id === A && type === 'live').map(([, , d]) => d);
    expect(texts).toEqual(expect.arrayContaining([
      'twitch/tw1: aberta',
      'twitch/tw2: ao vivo (vídeo andando)',
      expect.stringMatching(/^twitch\/tw1: vídeo sem andar há \d+ s \(sem vídeo na página\): recarregando a página$/),
      expect.stringMatching(/^twitch\/tw1: encerrada \(sem vídeo na página há \d+ s, mesmo depois de recarregar\): confere de novo em \d+ min$/),
    ]));
    expect([...m.runs.keys()]).toEqual([`${A}|twitch:tw2`, `${A}|kick:k1`]);
    expect(m.snapshot().accounts[A].items['twitch:tw1'].state).toBe('encerrada');
    expect(m.snapshot().accounts[A].items['twitch:tw2'].state).toBe('ao-vivo');
    setNow(1500); // passou o intervalo (retryAt e preemptAt)
    m.reconcile();
    expect([...m.runs.keys()]).toEqual([`${A}|twitch:tw2`, `${A}|twitch:tw1`]);
  });

  it('1.3.8: anúncios no registro, também na linha da travada; reprise em canal offline marcada', async () => {
    const events = [];
    const { m, wc, setNow } = setup([it_('twitch', 'tw1'), it_('twitch', 'tw2')], { onEvent: (...e) => events.push(e) });
    m.reconcile();
    const at = async (sec, one, two) => {
      setNow(sec * 1000);
      wc('twitch:tw1').sample = one;
      if (wc('twitch:tw2')) wc('twitch:tw2').sample = two;
      await m.tick();
    };
    await at(0, { ...play(1), air: true, ad: true }, { ...play(1), air: false, ad: true });
    await at(0.5, { ...play(9), air: true, ad: true }, { ...play(9), air: false, ad: true });
    expect(m.snapshot().accounts[A].items['twitch:tw2']).toMatchObject({ state: 'encerrada', open: false, offline: 'reprise' });
    expect(m.snapshot().accounts[A].items['twitch:tw1'].offline).toBe(null);
    await at(30, { ...play(30), air: true, ad: false }, { ...play(1), air: false });
    await at(45, { video: true, playing: false, t: 30, air: true, ad: false }, { ...play(2), air: false });
    await at(60, { video: true, playing: false, t: 30, air: true, ad: false }, { ...play(3), air: false });
    const texts = events.map(([, , d]) => d);
    expect(texts.filter((d) => d.startsWith('twitch/tw1: '))).toEqual([
      'twitch/tw1: aberta',
      'twitch/tw1: anúncio na tela',
      'twitch/tw1: ao vivo (vídeo andando)',
      'twitch/tw1: anúncio acabou (cerca de 30 s)',
      expect.stringMatching(/^twitch\/tw1: vídeo sem andar há \d+ s \(vídeo pausado ou carregando, canal no ar, anúncio acabou há 30 s\): recarregando a página$/),
    ]);
    expect(texts.filter((d) => /tw2: anúncio/.test(d))).toEqual([]); // anúncio da reprise não interessa
    expect(texts).toContainEqual(expect.stringMatching(/^twitch\/tw2: encerrada \(canal offline, tocando reprise há/));
  });

  it('sonda que nunca responde não trava o acompanhamento (conta como "não andou")', async () => {
    const { m, wc } = setup([it_('twitch', 'tw1')], { sampleMs: 30 });
    m.reconcile();
    wc('twitch:tw1').sample = 'trava';
    await m.tick();
    expect(m.ticking).toBe(false);
    expect(m.runs.get(`${A}|twitch:tw1`).watch.stalls).toBe(1);
  });

  it('raid: a página foi para outro canal → volta ao canal certo', async () => {
    const { m, wc } = setup([it_('twitch', 'tw1')]);
    m.reconcile();
    const w = wc('twitch:tw1');
    w.url = 'http://t.test/tw/outro_canal';
    await m.tick();
    expect(w.url).toBe('http://t.test/tw/tw1');
  });

  it('pontos e login vêm da sonda; "Pausar tudo" fecha todas e retomar reabre', async () => {
    const { m, wc, host } = setup([it_('twitch', 'tw1')]);
    m.reconcile();
    wc('twitch:tw1').sample = { ...play(1), points: '1.234', login: true };
    await m.tick();
    const snap = m.snapshot().accounts[A];
    expect(snap.items['twitch:tw1'].points).toBe(1234);
    expect(snap.login).toEqual({ twitch: true, kick: null });
    const w = wc('twitch:tw1');
    await m.pause();
    expect(w.destroyed).toBe(true);
    expect(m.runs.size).toBe(0);
    expect(host.dead).toBe(true);
    expect(m.snapshot().accounts[A].items['twitch:tw1'].state).toBe('pausada');
    m.resume();
    expect(m.runs.size).toBe(1);
  });

  it('a selecionada vai para a janela Lives; o resto fica na janela fora da tela', () => {
    const { m, host } = setup([it_('twitch', 'tw1'), it_('twitch', 'tw2')]);
    m.reconcile();
    const win = { contentView: { children: new Set(), addChildView(v) { this.children.add(v); }, removeChildView(v) { this.children.delete(v); } }, isDestroyed: () => false };
    m.attachWindow(win);
    m.setRect({ x: 300, y: 40, width: 800, height: 450 });
    m.select(`${A}|twitch:tw2`);
    const v2 = m.runs.get(`${A}|twitch:tw2`).view;
    expect(win.contentView.children.has(v2)).toBe(true);
    expect(v2.bounds).toEqual({ x: 300, y: 40, width: 800, height: 450 });
    expect(host.contentView.children.has(m.runs.get(`${A}|twitch:tw1`).view)).toBe(true);
    m.setWindowShown(false); // minimizada: volta para fora da tela
    expect(host.contentView.children.has(v2)).toBe(true);
    m.attachWindow(null);
    expect(win.contentView.children.size).toBe(0);
  });

  it('conta sendo removida: as lives dela fecham e não reabrem', async () => {
    const { m } = setup([it_('twitch', 'tw1')]);
    m.reconcile();
    await m.exclude(A);
    expect(m.runs.size).toBe(0);
    m.reconcile();
    expect(m.runs.size).toBe(0);
  });

  it('RAM acima do limite: recarrega (no máximo 1× por intervalo)', () => {
    const { m, wc, setNow } = setup([it_('twitch', 'tw1')]);
    m.reconcile();
    const w = wc('twitch:tw1');
    const before = w.loads;
    setNow(11 * 60_000);
    m.onMetrics({ [`${A}|twitch:tw1`]: { ramMB: 2000, cpu: 3 } });
    expect(w.loads).toBe(before + 1);
    m.onMetrics({ [`${A}|twitch:tw1`]: { ramMB: 2000, cpu: 3 } });
    expect(w.loads).toBe(before + 1);
    expect(m.snapshot().totals).toEqual({ ramMB: 2000, cpu: 3 });
  });
});
