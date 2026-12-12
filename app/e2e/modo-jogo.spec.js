// 1.3.0 — 🎮 Modo jogo: medição de CPU (app.getAppMetrics) com o modo desligado e ligado, relógio do jogo (Date.now)
// correto depois de retomar, desencontro do ciclo, conta "Rodar sempre normal", ligar sozinho ao minimizar (e parar de
// desenhar), e nada congelado nem com prioridade baixa depois de sair do modo / Pausar tudo.
// Página falsa local (127.0.0.1): um loop de CPU (setInterval de 50 ms ocupando 30 ms), animação em
// requestAnimationFrame num canvas e um "progresso" que soma os intervalos de Date.now (como um jogo idle).
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import electronPath from 'electron';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let server;
let base;

const PAGE = `<!doctype html><title>Jogo falso</title><body style="margin:0;background:#123">
<canvas id="c" width="64" height="64"></canvas>
<script>
window.raf = 0; window.tick = 0; window.progress = 0; window.freezes = 0; window.resumes = 0;
window.t0 = Date.now(); let last = Date.now();
window.saved = localStorage.getItem('salvo');
const ctx = document.getElementById('c').getContext('2d');
function quadro() { window.raf++; ctx.fillStyle = 'hsl(' + (window.raf % 360) + ',60%,50%)'; ctx.fillRect(0, 0, 64, 64); requestAnimationFrame(quadro); }
requestAnimationFrame(quadro);
setInterval(() => {
  const n = Date.now(); window.progress += n - last; last = n; window.tick++;
  const end = performance.now() + 30; while (performance.now() < end) {}
  document.title = JSON.stringify({ tick: window.tick, raf: window.raf, progress: window.progress, freezes: window.freezes, resumes: window.resumes, vis: document.visibilityState, now: n });
}, 50);
document.addEventListener('freeze', () => { window.freezes++; });
document.addEventListener('resume', () => { window.resumes++; });
addEventListener('pagehide', () => { localStorage.setItem('salvo', String(Date.now())); });
</script></body>`;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/favicon.ico') {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
});
test.afterAll(() => server?.close());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'idlestack-e2e-jogo-'));

async function launch() {
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(tmpDir()) });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  return { app, win };
}

const getState = (win) => win.evaluate(() => window.deck.getState());
const snap = (app) => app.evaluate(() => globalThis.__idlexGameMode.snapshot());
const bg = (app) => app.evaluate(() => globalThis.__multideckBackground());
const mainWin = (app, fn) => app.evaluate(({ BrowserWindow }, src) => new Function('w', `return (${src})(w)`)(BrowserWindow.getAllWindows()[0]), fn.toString());

/** fn(wc, arg, view) no webContents da conta (e a view dela). */
function onAcc(app, id, fnSrc, arg) {
  return app.evaluate(
    async ({ webContents, session, BaseWindow }, [accId, src, a]) => {
      const ses = session.fromPartition(`persist:acct-${accId}`);
      const wc = webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.session === ses).sort((x, y) => y.id - x.id)[0];
      if (!wc) throw new Error(`conta ${accId} sem webContents`);
      let view = null;
      for (const w of BaseWindow.getAllWindows()) view ??= w.contentView.children.find((c) => c.webContents === wc) ?? null;
      return new Function('wc', 'arg', 'view', `return (${src})(wc, arg, view);`)(wc, a, view);
    },
    [id, fnSrc, arg],
  );
}
const page = (app, id) =>
  onAcc(app, id, `(wc) => wc.executeJavaScript('({ raf, tick, progress, t0, freezes, resumes, saved, vis: document.visibilityState, now: Date.now() })', true)`);
const pidOf = (app, id) => onAcc(app, id, `(wc) => wc.getOSProcessId()`);
const debuggerOn = (app, id) => onAcc(app, id, `(wc) => wc.debugger.isAttached()`);
const viewVisible = (app, id) => onAcc(app, id, `(_wc, _a, view) => view?.getVisible() ?? null`);
const priorityOf = (app, pid) => app.evaluate((_e, p) => globalThis.__idlexGameMode.priorityOf(p), pid);

async function setup(win) {
  const ids = [];
  for (const name of ['Jogo A', 'Jogo B', 'Normal']) ids.push((await win.evaluate(([n, u]) => window.deck.addAccount(n, u), [name, `${base}${name.at(-1)}`])).id);
  await win.evaluate((id) => window.deck.updateAccount({ id, alwaysNormal: true }), ids[2]);
  await expect.poll(async () => Object.values((await getState(win)).status).filter((x) => x.status === 'ok').length, { timeout: 30_000 }).toBe(3);
  await sleep(1_500); // páginas assentam
  return ids;
}

/**
 * Medição SEM o Playwright ligado às páginas: o Playwright liga a emulação de foco do DevTools em toda página que
 * acompanha, e com ela o Chromium não congela nada (medido: o mesmo app congela fora do Playwright). Aqui o Electron
 * sobe direto, com o inspetor do Node (só em desenvolvimento), e o teste fala com o main pelas funções de
 * globalThis.__idlexGameMode.
 */
async function launchBare() {
  const child = spawn(electronPath, ['--inspect=0', '.'], { cwd: appDir, env: e2eEnv(tmpDir()), stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('inspetor não respondeu')), 20_000);
    child.stderr.on('data', (d) => {
      buf += d;
      const m = /ws:\/\/[^\s]+/.exec(buf);
      if (m) {
        clearTimeout(t);
        resolve(m[0]);
      }
    });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let seq = 0;
  const waiting = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  };
  /** Avalia `globalThis.__idlexGameMode.<expr>` no main e devolve o valor. */
  const gm = async (expr) => {
    const id = ++seq;
    const res = await new Promise((r) => {
      waiting.set(id, r);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `globalThis.__idlexGameMode.${expr}`, awaitPromise: true, returnByValue: true } }));
    });
    if (res.result?.exceptionDetails) throw new Error(res.result.exceptionDetails.exception?.description ?? 'erro no main');
    return res.result?.result?.value;
  };
  await expect.poll(async () => {
    const id = ++seq;
    const res = await new Promise((r) => {
      waiting.set(id, r);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: 'typeof globalThis.__idlexGameMode', returnByValue: true } }));
    });
    return res.result?.result?.value;
  }, { timeout: 20_000 }).toBe('object');
  const close = async () => {
    await gm('quit()').catch(() => {});
    await Promise.race([new Promise((r) => child.once('exit', r)), sleep(10_000)]);
    if (child.exitCode === null) child.kill();
    ws.close();
  };
  return { gm, close };
}

test('medição (sem Playwright nas páginas): CPU cai forte; relógio do jogo certo; desencontro; tudo volta ao normal', async () => {
  test.setTimeout(120_000);
  const { gm, close } = await launchBare();
  try {
    await sleep(1_500); // a UI carrega antes das contas
    const ids = [];
    for (const name of ['Jogo A', 'Jogo B', 'Normal']) ids.push((await gm(`addAccount(${JSON.stringify(name)}, ${JSON.stringify(`${base}${name.at(-1)}`)})`)).id);
    const [a, b, normal] = ids;
    await gm(`updateAccount({ id: ${JSON.stringify(normal)}, alwaysNormal: true })`);
    await expect.poll(async () => Object.values(await gm('status()')).filter((x) => x.status === 'ok').length, { timeout: 30_000 }).toBe(3);
    await sleep(2_000);
    const pids = {};
    for (const [k, id] of Object.entries({ a, b, normal })) pids[k] = await gm(`pidOf(${JSON.stringify(id)})`);
    expect(new Set(Object.values(pids)).size).toBe(3);
    const title = async (id) => JSON.parse(await gm(`titleOf(${JSON.stringify(id)})`));
    /** CPU (% de um núcleo) de cada conta em `ms`: diferença do tempo de CPU acumulado (getAppMetrics). */
    const cpu = async (ms) => {
      const t0 = Date.now();
      const c0 = await gm('cpuSeconds()');
      await sleep(ms);
      const c1 = await gm('cpuSeconds()');
      const span = (Date.now() - t0) / 1000;
      return Object.fromEntries(Object.entries(pids).map(([k, pid]) => [k, ((c1[pid] - c0[pid]) / span) * 100]));
    };
    const fmt = (c) => `A ${c.a.toFixed(1)}% · B ${c.b.toFixed(1)}% · normal ${c.normal.toFixed(1)}%`;

    const off = await cpu(8_000);
    console.log(`[medição] Modo jogo DESLIGADO: ${fmt(off)} (de um núcleo)`);
    expect(off.a + off.b).toBeGreaterThan(40);

    expect(await gm('set(true)')).toMatchObject({ on: true, by: 'manual' });
    const before = { a: await title(a), at: Date.now() };
    const seen = new Set();
    for (let i = 0; i < 30; i++) {
      const s = await gm('snapshot()');
      const st = (id) => s.entries.find((e) => e.id === id)?.state;
      seen.add(`${st(a)}/${st(b)}`);
      expect(st(normal) ?? 'active').toBe('active'); // "Rodar sempre normal" nunca congela
      await sleep(100);
    }
    console.log(`[medição] estados vistos (A/B): ${[...seen].join(', ')}`);
    expect(seen.has('frozen/active') || seen.has('active/frozen')).toBe(true);
    expect(seen.has('active/active')).toBe(false); // desencontradas

    const on = await cpu(9_000);
    const drop = 100 - ((on.a + on.b) / (off.a + off.b)) * 100;
    console.log(`[medição] Modo jogo LIGADO:    ${fmt(on)} (de um núcleo) → queda de ${drop.toFixed(0)}% nas contas de jogo`);
    expect(on.a + on.b).toBeLessThan((off.a + off.b) * 0.5);
    expect(on.normal).toBeGreaterThan(off.normal * 0.6);
    expect(await gm(`priorityOf(${pids.a})`)).toBe(os.constants.priority.PRIORITY_BELOW_NORMAL);
    expect(await gm(`priorityOf(${pids.b})`)).toBe(os.constants.priority.PRIORITY_BELOW_NORMAL);
    expect(await gm(`priorityOf(${pids.normal})`)).toBe(os.constants.priority.PRIORITY_NORMAL);
    expect(Object.values(await gm('status()')).map((x) => x.status)).toEqual(['ok', 'ok', 'ok']); // nenhum "travou"
    expect((await title(a)).freezes).toBeGreaterThan(0); // o Chromium congelou de verdade

    expect(await gm('set(false)')).toMatchObject({ on: false });
    const s = await gm('snapshot()');
    expect(s).toMatchObject({ on: false, frozen: 0, entries: [], lowered: [] });
    for (const id of ids) expect(await gm(`lifecycleAttached(${JSON.stringify(id)})`)).toBe(false);
    for (const pid of Object.values(pids)) expect(await gm(`priorityOf(${pid})`)).toBe(os.constants.priority.PRIORITY_NORMAL);
    await sleep(300);
    const after = { a: await title(a), at: Date.now() };
    expect(after.a.resumes).toBe(after.a.freezes); // cada congelamento retomado
    expect(after.a.vis).toBe('visible');
    const real = after.at - before.at;
    const game = after.a.progress - before.a.progress;
    console.log(`[medição] relógio do jogo (Date.now) durante o modo: ${game} ms de progresso em ${real} ms reais; ${after.a.freezes} congelamentos`);
    expect(Math.abs(game - real)).toBeLessThan(1_500);
    const back = await cpu(4_000);
    console.log(`[medição] depois de sair: ${fmt(back)}`);
    expect(back.a).toBeGreaterThan(off.a * 0.6);
    const t0 = await title(a);
    await sleep(2_000);
    const t1 = await title(a);
    expect((t1.tick - t0.tick) / ((t1.now - t0.now) / 1000)).toBeGreaterThan(8);
    expect((t1.raf - t0.raf) / ((t1.now - t0.now) / 1000)).toBeGreaterThan(20);
  } finally {
    await close();
  }
});

test('liga sozinho ao minimizar (estacionadas param de desenhar), desliga ao voltar; Pausar tudo retoma antes de fechar', async () => {
  test.setTimeout(120_000);
  const { app, win } = await launch();
  const [a, , normal] = await setup(win);
  expect((await getState(win)).config.gameMode).toEqual({ auto: true, frozenSec: 2, runSec: 1 });

  await mainWin(app, (w) => w.minimize());
  await expect.poll(() => bg(app).then((s) => s.parked)).toBe(true);
  await expect.poll(() => snap(app).then((s) => `${s.on}/${s.by}`)).toBe('true/auto');
  expect((await getState(win)).gameMode).toMatchObject({ on: true, by: 'auto' });
  // placa de vídeo: a conta de jogo estacionada fica invisível (sem quadros); a "normal" segue desenhando
  expect(await viewVisible(app, a)).toBe(false);
  expect(await viewVisible(app, normal)).toBe(true);
  const r0 = await page(app, a);
  await sleep(3_000);
  const r1 = await page(app, a);
  const raf = (r1.raf - r0.raf) / ((r1.now - r0.now) / 1000);
  console.log(`[medição] minimizada com Modo jogo: rAF ${raf.toFixed(1)}/s`);
  expect(raf).toBeLessThan(5);
  const tray = (await bg(app)).trayMenu.gameModeItem;
  expect(tray).toEqual({ label: '🎮 Modo jogo', checked: true, accelerator: 'Ctrl+Shift+G' });

  await mainWin(app, (w) => w.showInactive());
  await expect.poll(() => bg(app).then((s) => s.parked)).toBe(false);
  await expect.poll(() => snap(app).then((s) => s.on)).toBe(false);
  expect(await viewVisible(app, a)).toBe(true);
  expect(await debuggerOn(app, a)).toBe(false);

  // ligado à mão não desliga sozinho ao voltar; Pausar tudo com a conta congelando: o pagehide roda (o jogo grava)
  await win.evaluate(() => window.deck.setGameMode(true));
  await mainWin(app, (w) => w.minimize());
  await mainWin(app, (w) => w.showInactive());
  await expect.poll(() => bg(app).then((s) => s.parked)).toBe(false);
  expect((await snap(app)).on).toBe(true);
  await expect.poll(() => snap(app).then((s) => s.entries.find((e) => e.id === a)?.state), { timeout: 5_000 }).toBe('frozen');
  const pausedAt = Date.now();
  await win.evaluate(() => window.deck.pauseAll());
  await win.evaluate(() => window.deck.resumeAll());
  await expect.poll(async () => (await getState(win)).status[a]?.status, { timeout: 30_000 }).toBe('ok');
  const p = await page(app, a);
  expect(Number(p.saved)).toBeGreaterThanOrEqual(pausedAt - 50); // gravou ao sair, mesmo estando congelada
  await win.evaluate(() => window.deck.setGameMode(false));
  expect(await debuggerOn(app, a)).toBe(false);
  await app.close();
});

test('UI: botão, dica ⓘ por teclado (sem tapar com os jogos), configurações e atalho Ctrl+Shift+G', async () => {
  const { app, win } = await launch();
  await expect(win.locator('#btn-game-mode')).toHaveText('🎮 Modo jogo');
  await expect(win.locator('#game-mode-info')).toHaveAttribute('aria-describedby', 'game-mode-tip');
  expect(await win.locator('#game-mode-info').getAttribute('title')).toContain('lives continuam');
  await win.focus('#game-mode-info');
  await expect(win.locator('#game-mode-tip')).toBeVisible();
  await expect(win.locator('#game-mode-tip')).toContainText('rodar sempre normal');
  await win.keyboard.press('Escape');
  await expect(win.locator('#game-mode-tip')).toBeHidden();

  // atalho pelo mesmo caminho de uma tecla real (before-input-event da UI)
  await mainWin(app, (w) => {
    w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'G', modifiers: ['control', 'shift'] });
    w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'G', modifiers: ['control', 'shift'] });
  });
  await expect(win.locator('#btn-game-mode')).toHaveAttribute('aria-pressed', 'true');
  await win.click('#btn-game-mode');
  await expect(win.locator('#btn-game-mode')).toHaveAttribute('aria-pressed', 'false');

  await win.click('#btn-settings');
  await win.uncheck('#settings-game-auto');
  await win.fill('#settings-game-frozen', '20');
  await win.click('#settings-submit');
  await expect(win.locator('#settings-error')).toContainText('entre 1 e 10');
  await win.fill('#settings-game-frozen', '4,5');
  await win.fill('#settings-game-run', '0.5');
  await win.click('#settings-submit');
  await expect(win.locator('#dlg-settings')).toBeHidden();
  expect((await getState(win)).config.gameMode).toEqual({ auto: false, frozenSec: 4.5, runSec: 0.5 });
  await expect(win.evaluate(() => window.deck.updateSettings({ gameMode: { auto: true, frozenSec: 0.2, runSec: 1 } }))).rejects.toThrow(/congelado/);
  await app.close();
});
