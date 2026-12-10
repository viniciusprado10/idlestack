// "Pausar tudo" (docs/ARQUITETURA.md, "Pausar tudo"): fecha de verdade as páginas das contas ligadas sem mexer no
// config; "Retomar" religa as ligadas como estavam. Electron real no modo quieto + jogo falso em 127.0.0.1 que
// faz uma requisição a cada 200 ms (rede do jogo) e grava no localStorage ao sair (pagehide).
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let server;
let base;
const pings = new Map(); // caminho da conta → requisições /ping recebidas

const PAGE = `<!doctype html><title>Jogo</title><body style="margin:0;background:#234">
<script>
const conta = location.pathname;
setInterval(() => fetch('/ping?c=' + encodeURIComponent(conta)).catch(() => {}), 200);
addEventListener('pagehide', () => { localStorage.setItem('salvo', String(Date.now())); });
</script></body>`;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/ping') {
      const c = u.searchParams.get('c') ?? '';
      pings.set(c, (pings.get(c) ?? 0) + 1);
      res.writeHead(204);
      res.end();
      return;
    }
    if (u.pathname === '/favicon.ico') {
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

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-e2e-pausa-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const totalPings = () => [...pings.values()].reduce((s, n) => s + n, 0);

async function launch(userData = tmpDir()) {
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  await win.evaluate(() => {
    window.__m = [];
    window.deck.onMetrics((m) => window.__m.push(m));
  });
  return { app, win, userData };
}

const getState = (win) => win.evaluate(() => window.deck.getState());
const bg = (app) => app.evaluate(() => globalThis.__multideckBackground());
const statusOf = async (win, id) => (await getState(win)).status[id]?.status;

/** webContents vivos da partição da conta (página, popups, extensões). */
const accountContents = (app, id) =>
  app.evaluate(({ webContents, session }, accId) => {
    const ses = session.fromPartition(`persist:acct-${accId}`);
    return webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.session === ses).length;
  }, id);

/** fn(wc, arg, view) na página da conta, com a view onde ela mora. */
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

const viewInfo = (app, id) =>
  onAcc(app, id, `(wc, _a, view) => ({ bounds: view?.getBounds() ?? null, visible: view?.getVisible() ?? null, zoom: wc.getZoomFactor(), muted: wc.isAudioMuted(), url: wc.getURL(), pid: wc.getOSProcessId() })`);

/** RAM total do app (MB) e se algum dos pids ainda existe. */
const appRam = (app, pids = []) =>
  app.evaluate(({ app: a }, list) => {
    const metrics = a.getAppMetrics();
    const kb = (m) => (typeof m.memory.privateBytes === 'number' ? m.memory.privateBytes : m.memory.workingSetSize);
    return { mb: Math.round(metrics.reduce((s, m) => s + kb(m), 0) / 1024), alive: metrics.filter((m) => list.includes(m.pid)).map((m) => m.pid) };
  }, pids);

/** Tecla enviada à página da conta (o foco está dentro do jogo). */
const keyToAccount = (app, id, keyCode, modifiers) =>
  onAcc(app, id, `async (wc, { keyCode, modifiers }) => { wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); await new Promise((r) => setTimeout(r, 150)); return true; }`, { keyCode, modifiers });
const keyToUi = (app, keyCode, modifiers) =>
  app.evaluate(
    async ({ BrowserWindow }, [k, m]) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: m });
      wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: m });
      await new Promise((r) => setTimeout(r, 300));
      return true;
    },
    [keyCode, modifiers],
  );

const configOnDisk = (userData) => JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
const runningMap = (config) => Object.fromEntries(config.accounts.map((a) => [a.id, a.running]));

test('pausar fecha as páginas (sem processo, RAM e rede), não mexe no config; retomar religa só as ligadas', async () => {
  const { app, win, userData } = await launch();
  const add = (name, p) => win.evaluate(([n, u]) => window.deck.addAccount(n, u), [name, `${base}${p}`]);
  const a = (await add('A', 'a')).id;
  const b = (await add('B', 'b')).id;
  const c = (await add('C', 'c')).id;
  const d = (await add('D', 'd')).id;
  for (const id of [c, d]) await win.evaluate((x) => window.deck.updateAccount({ id: x, running: false }), id);
  await win.evaluate((id) => window.deck.updateAccount({ id, fit: false, zoom: 1.25, muted: true }), a);
  await win.evaluate((id) => window.deck.focusAccount(id), a);
  for (const id of [a, b]) await expect.poll(() => statusOf(win, id), { timeout: 30_000 }).toBe('ok');
  await expect.poll(() => win.evaluate(() => window.__m.length), { timeout: 10_000 }).toBeGreaterThan(0);
  await sleep(1_000);

  const before = { a: await viewInfo(app, a), b: await viewInfo(app, b) };
  expect(before.a).toMatchObject({ zoom: 1.25, muted: true, visible: true });
  const configBefore = (await getState(win)).config;
  const ramBefore = await appRam(app, [before.a.pid, before.b.pid]);
  expect(ramBefore.alive.length).toBeGreaterThan(0);
  expect(await win.locator('#btn-pause').textContent()).toBe('⏸ Pausar tudo');
  expect((await bg(app)).trayMenu.pauseItem).toEqual({ label: 'Pausar tudo', enabled: true });
  expect((await bg(app)).power).toBe(true);
  expect(pings.get('/a')).toBeGreaterThan(0);

  // ---- pausar pelo botão da barra
  await win.click('#btn-pause');
  await expect.poll(() => getState(win).then((s) => s.paused)).toBe(true);
  for (const id of [a, b]) await expect.poll(() => accountContents(app, id), { timeout: 10_000 }).toBe(0);
  // nenhum processo de renderer das contas e a RAM do app cai
  await expect.poll(() => appRam(app, [before.a.pid, before.b.pid]).then((r) => r.alive), { timeout: 10_000 }).toEqual([]);
  await expect.poll(async () => (await appRam(app)).mb, { timeout: 10_000 }).toBeLessThan(ramBefore.mb - 20);
  console.log(`[medição] RAM do app: ${ramBefore.mb} MB ligado → ${(await appRam(app)).mb} MB pausado`);
  // sem rede do jogo
  await sleep(500);
  const p0 = totalPings();
  await sleep(2_000);
  expect(totalPings()).toBe(p0);
  // config intacto (memória e disco): a pausa não desliga contas
  const paused = await getState(win);
  expect(paused.config.accounts).toEqual(configBefore.accounts);
  expect(paused.status).toEqual({});
  expect(runningMap(configOnDisk(userData))).toEqual({ [a]: true, [b]: true, [c]: false, [d]: false });
  // amostragem, suspensão e bandeja
  const s = await bg(app);
  expect(s).toMatchObject({ paused: true, sampling: false, power: false, tray: { tooltip: 'IdleStack: pausado' } });
  expect(s.trayMenu.pauseItem).toEqual({ label: 'Retomar', enabled: true });
  expect(s.trayMenu.accounts).toEqual(['A: pausada', 'B: pausada', 'C: desligada', 'D: desligada']);
  const m0 = await win.evaluate(() => window.__m.length);
  await sleep(4_500);
  expect(await win.evaluate(() => window.__m.length)).toBe(m0);
  // UI: células "Pausada", aviso central, botão Retomar, ações que precisam da conta desabilitadas
  await expect(win.locator('#pause-notice')).toBeVisible();
  await expect(win.locator('#pause-notice-text')).toHaveText('IdleStack pausado — clique em Retomar');
  await expect(win.locator('#btn-pause')).toHaveText('▶ Retomar');
  await expect(win.locator(`.cell[data-id="${a}"] .st`)).toHaveText('Pausada');
  await expect(win.locator(`.cell[data-id="${b}"] .st`)).toHaveText('Pausada');
  await expect(win.locator(`.cell[data-id="${a}"] .optimize`)).toBeDisabled();
  await expect(win.locator(`.cell[data-id="${a}"] .reload`)).toBeDisabled();
  await expect(win.locator('#btn-optimize-all')).toBeDisabled();
  await expect(win.evaluate((id) => window.deck.optimizeAccount(id, 'light'), a)).rejects.toThrow(/pausado/);
  await expect(win.evaluate((id) => window.deck.reloadAccount(id), a)).rejects.toThrow(/pausado/);
  await expect(win.evaluate(() => window.deck.pauseAll({ x: 1 }))).resolves.toBe(true); // o preload não repassa dados

  // ---- ligar/desligar durante a pausa vale para o config; a conta continua pausada
  await win.evaluate((id) => window.deck.updateAccount({ id, running: false }), b);
  await win.evaluate((id) => window.deck.updateAccount({ id, running: true }), c);
  await sleep(2_000);
  for (const id of [a, b, c, d]) expect(await accountContents(app, id)).toBe(0);
  expect(runningMap((await getState(win)).config)).toEqual({ [a]: true, [b]: false, [c]: true, [d]: false });
  await expect(win.locator(`.cell[data-id="${c}"] .st`)).toHaveText('Pausada');

  // ---- retomar pelo botão do aviso
  await win.click('#pause-resume');
  await expect.poll(() => getState(win).then((st) => st.paused)).toBe(false);
  for (const id of [a, c]) await expect.poll(() => statusOf(win, id), { timeout: 30_000 }).toBe('ok');
  await sleep(2_000);
  expect(await accountContents(app, b)).toBe(0);
  expect(await accountContents(app, d)).toBe(0);
  const after = await viewInfo(app, a);
  expect(after).toMatchObject({ zoom: 1.25, muted: true, visible: true, url: `${base}a` });
  // o jogo gravou ao sair (pagehide) e a mesma partição continua com os dados
  expect(await onAcc(app, a, `(wc) => wc.executeJavaScript("localStorage.getItem('salvo')", true)`)).toMatch(/^\d+$/);
  const p1 = totalPings();
  await expect.poll(() => totalPings(), { timeout: 5_000 }).toBeGreaterThan(p1);
  const resumed = await bg(app);
  expect(resumed).toMatchObject({ paused: false, sampling: true, power: true, tray: { tooltip: 'IdleStack: 2 contas ligadas' } });
  const m1 = await win.evaluate(() => window.__m.length);
  await expect.poll(() => win.evaluate(() => window.__m.length), { timeout: 10_000 }).toBeGreaterThan(m1);
  await expect(win.locator('#pause-notice')).toBeHidden();
  await expect(win.locator('#btn-pause')).toHaveText('⏸ Pausar tudo');
  await expect(win.locator(`.cell[data-id="${a}"] .optimize`)).toBeEnabled();
  await app.close();
});

test('Ctrl+Shift+P com o foco no jogo pausa; na UI retoma com posição, zoom e som; reabrir após pausa = normal', async () => {
  const { app, win, userData } = await launch();
  const a = (await win.evaluate((u) => window.deck.addAccount('A', u), `${base}sa`)).id;
  const b = (await win.evaluate((u) => window.deck.addAccount('B', u), `${base}sb`)).id;
  await win.evaluate((id) => window.deck.updateAccount({ id, fit: false, zoom: 0.75 }), b);
  await win.evaluate((id) => window.deck.updateAccount({ id, muted: true }), a);
  for (const id of [a, b]) await expect.poll(() => statusOf(win, id), { timeout: 30_000 }).toBe('ok');
  await sleep(1_000);
  const before = { a: await viewInfo(app, a), b: await viewInfo(app, b) };

  // dentro do jogo: o atalho é do deck
  await keyToAccount(app, a, 'P', ['control', 'shift']);
  await expect.poll(() => getState(win).then((s) => s.paused)).toBe(true);
  for (const id of [a, b]) await expect.poll(() => accountContents(app, id), { timeout: 10_000 }).toBe(0);
  expect((await bg(app)).tray.tooltip).toBe('IdleStack: pausado');

  // repetição do atalho segurado não alterna de novo
  await app.evaluate(async ({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'P', modifiers: ['control', 'shift', 'isAutoRepeat'] });
    await new Promise((r) => setTimeout(r, 300));
  });
  expect((await getState(win)).paused).toBe(true);

  // na UI (sem jogo aberto): retoma
  await keyToUi(app, 'P', ['control', 'shift']);
  await expect.poll(() => getState(win).then((s) => s.paused)).toBe(false);
  for (const id of [a, b]) await expect.poll(() => statusOf(win, id), { timeout: 30_000 }).toBe('ok');
  await sleep(1_000);
  for (const id of ['a', 'b']) {
    const now = await viewInfo(app, id === 'a' ? a : b);
    expect(now.bounds).toEqual(before[id].bounds);
    expect(now.visible).toBe(before[id].visible);
    expect(now.zoom).toBeCloseTo(before[id].zoom);
    expect(now.muted).toBe(before[id].muted);
    expect(now.url).toBe(before[id].url);
    expect(now.pid).not.toBe(before[id].pid); // página nova de verdade
  }
  expect((await bg(app)).tray.tooltip).toBe('IdleStack: 2 contas ligadas');

  // pausa e fecha o app pausado: ao reabrir, tudo volta ao normal (a pausa não persiste)
  await win.evaluate(() => window.deck.pauseAll());
  expect((await getState(win)).paused).toBe(true);
  await app.close();
  expect(runningMap(configOnDisk(userData))).toEqual({ [a]: true, [b]: true });
  expect(JSON.stringify(configOnDisk(userData))).not.toMatch(/paus/i);

  const again = await launch(userData);
  expect((await getState(again.win)).paused).toBe(false);
  for (const id of [a, b]) await expect.poll(() => statusOf(again.win, id), { timeout: 30_000 }).toBe('ok');
  await expect(again.win.locator('#btn-pause')).toHaveText('⏸ Pausar tudo');
  await expect(again.win.locator('#pause-notice')).toBeHidden();
  expect(await bg(again.app)).toMatchObject({ paused: false, sampling: true, power: true });
  await again.app.close();
});
