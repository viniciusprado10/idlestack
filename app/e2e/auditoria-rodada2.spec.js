// Ponta a ponta das correções da auditoria da rodada 2 (docs/auditorias/rodada-2.md).
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let server;
let base;
const seenUA = [];

// Jogo falso: dá um cookie na 1ª visita e, ao sair da página, tenta "salvar progresso" num cookie.
const PAGE = `<!doctype html><title>Jogo</title><h1>Jogo</h1>
<script>addEventListener('pagehide', () => { document.cookie = 'save=progresso; path=/; max-age=86400'; });</script>`;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    seenUA.push(req.headers['user-agent'] || '');
    const headers = { 'content-type': 'text/html; charset=utf-8' };
    if (!/acct=/.test(req.headers.cookie || '')) headers['set-cookie'] = `acct=${crypto.randomUUID()}; Path=/; Max-Age=86400`;
    res.writeHead(200, headers);
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
});
test.afterAll(() => server?.close());

async function launch(userData = fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-e2e-aud-'))) {
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  return { app, win, userData };
}
const okCount = (win) =>
  win.evaluate(() => window.deck.getState().then((s) => Object.values(s.status).filter((x) => x.status === 'ok').length));
const cookies = (app, id) =>
  app.evaluate(({ session }, i) => session.fromPartition(`persist:acct-${i}`).cookies.get({}), id);
const inGame = (app, code) =>
  app.evaluate(
    ({ webContents }, [url, js]) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(url)).executeJavaScript(js, true),
    [base, code],
  );

test('M1/S5: o jogo vê um Chrome comum (sem meu-deck nem Electron)', async () => {
  const { app, win } = await launch();
  seenUA.length = 0;
  await win.evaluate((u) => window.deck.addAccount('A', u), base);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  const ua = await inGame(app, 'navigator.userAgent');
  expect(ua).toMatch(/Chrome\//);
  expect(ua).not.toMatch(/Electron|meu-deck|multi[- ]?deck|multi[- ]?idle|idlex|idle-?stack/i);
  expect(seenUA.length).toBeGreaterThan(0);
  for (const h of seenUA) expect(h).not.toMatch(/Electron|meu-deck|multi[- ]?deck|multi[- ]?idle|idlex|idle-?stack/i);
  await app.close();
});

test('S13: câmera, microfone e localização negados para o jogo', async () => {
  const { app, win } = await launch();
  await win.evaluate((u) => window.deck.addAccount('A', u), base);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  const out = await inGame(
    app,
    `(async () => {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'liberado', (e) => e.name);
      const geo = await new Promise((r) => navigator.geolocation.getCurrentPosition(() => r('liberado'), (e) => r('negado:' + e.code), { timeout: 3000 }));
      const notif = await Notification.requestPermission();
      return { media, geo, notif };
    })()`,
  );
  expect(out.media).not.toBe('liberado');
  expect(out.geo).toBe('negado:1'); // PERMISSION_DENIED
  expect(out.notif).toBe('denied');
  await app.close();
});

test('M3: remover a conta não deixa o jogo regravar dados e a pasta some no próximo início', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-e2e-aud-'));
  let { app, win } = await launch(userData);
  const a = await win.evaluate((u) => window.deck.addAccount('A', u), base);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  const dir = path.join(userData, 'Partitions', `acct-${a.id}`);
  expect(fs.existsSync(dir)).toBe(true);

  await win.evaluate((id) => window.deck.removeAccount(id), a.id);
  expect(await cookies(app, a.id)).toEqual([]); // nem o "save" do pagehide sobreviveu
  const cfg = await win.evaluate(() => window.deck.getState().then((s) => s.config));
  expect(cfg.pendingDeletes).toContain(a.id);
  await app.close();

  ({ app, win } = await launch(userData));
  expect(fs.existsSync(dir)).toBe(false);
  const cfg2 = await win.evaluate(() => window.deck.getState().then((s) => s.config));
  expect(cfg2.pendingDeletes).toEqual([]);
  await app.close();
});

test('M3: "Limpar dados" sai da página antes de apagar e volta com sessão nova', async () => {
  const { app, win } = await launch();
  const a = await win.evaluate((u) => window.deck.addAccount('A', u), base);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  const [before] = await cookies(app, a.id);
  expect(before.name).toBe('acct');

  // confirma o diálogo nativo e captura o menu de contexto sem abrir o popup do sistema
  await app.evaluate(({ dialog, Menu }) => {
    dialog.showMessageBox = async () => ({ response: 1 });
    const build = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (tpl) => {
      globalThis.__lastMenu = tpl;
      const m = build(tpl);
      m.popup = () => {};
      return m;
    };
  });
  await app.evaluate(({ webContents }, url) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(url));
    wc.emit('context-menu', {}, { pageURL: wc.getURL(), linkURL: '' });
    globalThis.__lastMenu.find((i) => i.label === 'Limpar dados desta conta…').click();
  }, base);

  // 1.3.0: espera o cookie NOVO (antes o poll aceitava o cookie antigo, ainda não apagado, e o teste oscilava)
  await expect
    .poll(async () => (await cookies(app, a.id)).map((c) => `${c.name}=${c.value}`).join(';'), { timeout: 15_000 })
    .toMatch(new RegExp(`^acct=(?!${before.value.replace(/[^\w]/g, '\\$&')}$)`));
  // estado final estável: um só cookie, novo (nada do "save" do pagehide; o servidor viu um visitante novo).
  // A leitura logo após o recarregamento pode pegar a sessão vazia por um instante: espera estabilizar.
  await expect
    .poll(async () => (await cookies(app, a.id)).map((c) => `${c.name}=${c.value === before.value ? 'ANTIGO' : 'novo'}`).join(';'), { timeout: 15_000 })
    .toBe('acct=novo');
  await new Promise((r) => setTimeout(r, 1_000));
  expect((await cookies(app, a.id)).map((c) => c.name)).toEqual(['acct']);
  await expect.poll(() => okCount(win), { timeout: 15_000 }).toBe(1);
  await app.close();
});

test('M2/S14: popup do jogo não navega para outro site', async () => {
  const { app, win } = await launch();
  await win.evaluate((u) => window.deck.addAccount('A', u), base);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  // M2 (rodada 5): popup só logo depois de um clique real na conta
  await app.evaluate(({ webContents }, url) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(url));
    wc.sendInputEvent({ type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 });
  }, base);
  await inGame(app, `window.__p = window.open('${base}popup', 'p', 'width=400,height=400'); 1`);
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2);
  const popupUrl = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()).find((u) => u.includes('/popup')) ?? '');
  await expect.poll(popupUrl).toBe(`${base}popup`);
  const other = base.replace('127.0.0.1', 'localhost') + 'login-falso';
  const url = await app.evaluate(async ({ BrowserWindow }, target) => {
    const popup = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/popup'));
    await popup.webContents.executeJavaScript(`location.href = '${target}'; 1`);
    await new Promise((r) => setTimeout(r, 1500));
    return popup.webContents.getURL();
  }, other);
  expect(url).toBe(`${base}popup`);
  await app.close();
});

test('I4: iframe navegando não deixa o status preso em "carregando"', async () => {
  const { app, win } = await launch();
  const a = await win.evaluate((u) => window.deck.addAccount('A', u), base);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  await inGame(app, `const f = document.createElement('iframe'); f.src = '${base}frame'; document.body.append(f); 1`);
  await win.waitForTimeout(1_500);
  const st = await win.evaluate((id) => window.deck.getState().then((s) => s.status[id].status), a.id);
  expect(st).toBe('ok');
  await app.close();
});
