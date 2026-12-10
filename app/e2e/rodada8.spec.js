// Ponta a ponta da auditoria de segurança da rodada 8: endereço atual na barra da célula (do main) e download
// negado por padrão com aviso discreto. Modo de teste quieto.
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

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url.startsWith('/arquivo')) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="save.txt"' });
      res.end('dados');
      return;
    }
    // a página tenta se passar por outro endereço no título: a barra da célula não usa o título
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>🔒 accounts.google.com</title><h1>Jogo</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
});
test.afterAll(() => server?.close());

test('rodada 8: endereço atual na célula (⚠ sem https) e download bloqueado com aviso', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'idlex-e2e-r8-'));
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  try {
    const win = await app.firstWindow();
    await win.waitForFunction(() => typeof window.deck?.getState === 'function');
    const acc = await win.evaluate((u) => window.deck.addAccount('A', u), base);
    const cell = win.locator(`.cell[data-id="${acc.id}"]`);
    const host = new URL(base).host;
    await expect(cell.locator('.origin')).toHaveText(`⚠ ${host} (sem https)`, { timeout: 20_000 });
    await expect(cell.locator('.origin')).toHaveClass(/insecure/);
    // navegação no mesmo documento (pushState) também atualiza
    await app.evaluate(({ webContents }, u) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(u));
      return wc.executeJavaScript("history.pushState({}, '', '/outra'); 1");
    }, base);
    await expect.poll(() => win.evaluate((id) => window.deck.getState().then((s) => s.status[id].origin), acc.id)).toEqual({ host, secure: false, scheme: 'http' });
    // download pedido pela página: cancelado e avisado na célula
    await app.evaluate(({ webContents }, u) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(u));
      wc.downloadURL(`${u}arquivo`);
    }, base);
    await expect(cell.locator('.dl-note')).toBeVisible({ timeout: 10_000 });
    await expect(cell.locator('.dl-note')).toHaveText('⬇ download bloqueado');
    expect(fs.readdirSync(userData).some((f) => f === 'save.txt')).toBe(false);
  } finally {
    await app.close();
  }
});
