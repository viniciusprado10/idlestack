// Testes ponta a ponta com o Electron real e um "jogo" falso servido em 127.0.0.1.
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

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const headers = { 'content-type': 'text/html; charset=utf-8' };
    if (!/acct=/.test(req.headers.cookie || '')) {
      headers['set-cookie'] = `acct=${crypto.randomUUID()}; Path=/; HttpOnly; SameSite=Lax`;
    }
    res.writeHead(200, headers);
    res.end('<!doctype html><title>Jogo falso</title><h1>Jogo idle de teste</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
});

test.afterAll(() => server?.close());

async function launch(extraArgs = []) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-e2e-'));
  const app = await electron.launch({
    args: ['.', ...extraArgs],
    cwd: appDir,
    env: e2eEnv(userData),
  });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  return { app, win, userData };
}

const okCount = (win) =>
  win.evaluate(() => window.deck.getState().then((s) => Object.values(s.status).filter((x) => x.status === 'ok').length));

const cookiesOf = (app, ids) =>
  app.evaluate(({ session }, list) => Promise.all(list.map((id) => session.fromPartition(`persist:acct-${id}`).cookies.get({}))), ids);

test('S6: cada conta tem cookies próprios e remover a conta apaga os dados', async () => {
  const { app, win } = await launch();
  const a = await win.evaluate((u) => window.deck.addAccount('A', u), base);
  const b = await win.evaluate((u) => window.deck.addAccount('B', u), base);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(2);

  const [ca, cb] = await cookiesOf(app, [a.id, b.id]);
  expect(ca).toHaveLength(1);
  expect(cb).toHaveLength(1);
  expect(ca[0].value).not.toBe(cb[0].value); // o servidor viu dois visitantes diferentes

  await win.evaluate((id) => window.deck.removeAccount(id), a.id);
  const [after] = await cookiesOf(app, [a.id]);
  expect(after).toHaveLength(0);
  await app.close();
});

test('S12/S16: a página do jogo não enxerga o app nem o Node', async () => {
  const { app, win } = await launch();
  await win.evaluate((u) => window.deck.addAccount('A', u), base);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  const seen = await app.evaluate(({ webContents }, url) => {
    const game = webContents.getAllWebContents().find((wc) => wc.getURL() === url);
    return game.executeJavaScript('[typeof window.deck, typeof require, typeof process].join(",")');
  }, base);
  expect(seen).toBe('undefined,undefined,undefined');
  await app.close();
});

test('S14: página do jogo não abre file:// nem sites aleatórios', async () => {
  const { app, win } = await launch();
  await win.evaluate((u) => window.deck.addAccount('A', u), base);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  const count = await app.evaluate(async ({ BrowserWindow, webContents }, url) => {
    const game = webContents.getAllWebContents().find((wc) => wc.getURL() === url);
    await game.executeJavaScript(
      "window.open('file:///C:/Windows/win.ini'); window.open('https://propaganda.example/'); location.href='file:///C:/'; 1",
      true,
    );
    await new Promise((r) => setTimeout(r, 1000));
    return { windows: BrowserWindow.getAllWindows().length, url: game.getURL() };
  }, base);
  expect(count).toEqual({ windows: 1, url: base });
  await app.close();
});

test('layout: cada jogo fica exatamente sobre a sua célula; diálogo esconde os jogos', async () => {
  const { app, win } = await launch();
  for (const n of ['A', 'B', 'C']) await win.evaluate(([name, u]) => window.deck.addAccount(name, u), [n, base]);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(3);
  await win.waitForTimeout(300);

  const cells = await win.evaluate(() =>
    [...document.querySelectorAll('.view-host')].map((h) => {
      const r = h.getBoundingClientRect();
      return { id: h.dataset.accountId, x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
    }),
  );
  const views = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children.map((v) => ({ ...v.getBounds(), visible: v.getVisible() })),
  );
  expect(cells).toHaveLength(3);
  for (const c of cells) {
    expect(views.some((v) => v.visible && Math.abs(v.x - c.x) <= 1 && Math.abs(v.y - c.y) <= 1 && Math.abs(v.width - c.width) <= 1)).toBe(true);
  }

  fs.mkdirSync(path.join(appDir, '..', 'docs', 'img'), { recursive: true });
  const shot = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    const img = await w.webContents.capturePage();
    return img.toPNG().toString('base64');
  });
  fs.writeFileSync(path.join(appDir, '..', 'docs', 'img', 'ui-grade.png'), Buffer.from(shot, 'base64'));

  await win.click('#btn-add');
  await win.waitForTimeout(300);
  const visibleWhileDialog = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.getVisible()).length,
  );
  expect(visibleWhileDialog).toBe(0);
  await app.close();
});

async function netlogUrls(run) {
  const netlog = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-netlog-')), 'net.json');
  const { app, win } = await launch([`--log-net-log=${netlog}`]);
  await run(win);
  await app.close();
  const log = JSON.parse(fs.readFileSync(netlog, 'utf8'));
  const urls = new Set();
  for (const ev of log.events ?? []) {
    const u = ev.params?.url;
    if (typeof u === 'string' && /^(https?|wss?):/.test(u)) urls.add(u);
  }
  return [...urls];
}

test('S1: sem contas, o app não faz nenhuma requisição de rede', async () => {
  const urls = await netlogUrls(() => new Promise((r) => setTimeout(r, 8_000)));
  expect(urls).toEqual([]);
});

test('S1 (controle): o log de rede registra o jogo quando há conta', async () => {
  const urls = await netlogUrls(async (win) => {
    await win.evaluate((u) => window.deck.addAccount('A', u), base);
    await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  });
  expect(urls).toContain(base); // prova que o teste acima não passa "de graça"
  expect(urls.every((u) => u.startsWith(base))).toBe(true); // e nada além do jogo
});
