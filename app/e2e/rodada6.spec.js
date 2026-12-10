// Rodada 6 de ponta a ponta (modo quieto): alertas, limpar dados pelo Editar conta, backup e janela lembrada.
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
let dead; // porta fechada: a conta fica sem conexão

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Jogo</title><h1>Jogo</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  const tmp = http.createServer();
  await new Promise((r) => tmp.listen(0, '127.0.0.1', r));
  dead = `http://127.0.0.1:${tmp.address().port}/`;
  await new Promise((r) => tmp.close(r));
});
test.afterAll(() => server?.close());

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-e2e-r6-'));

async function launch(userData) {
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  return { app, win };
}
const getState = (win) => win.evaluate(() => window.deck.getState());
const statusOf = (win, id) => getState(win).then((s) => s.status[id]?.status);
const alertLog = (app) => app.evaluate(() => globalThis.__multideckAlerts.log());
const tray = (app) => app.evaluate(() => globalThis.__multideckBackground().trayMenu);

test('alertas, limpar dados pelo Editar conta, backup sem credenciais e janela lembrada', async () => {
  test.setTimeout(90_000);
  const userData = tmpDir();
  const { app, win } = await launch(userData);
  try {
    // intervalos curtos só no teste (o padrão é 3 s de agrupamento e 5 min por conta)
    await app.evaluate(() => {
      const t = globalThis.__multideckAlerts.tracker;
      t.cooldownMs = 0;
      t.batchMs = 200;
    });
    const a = await win.evaluate((u) => window.deck.addAccount('A', u), base);
    await expect.poll(() => statusOf(win, a.id), { timeout: 20_000 }).toBe('ok');

    // 1) queda: aviso + bandeja em alerta; volta: aviso + bandeja normal; clique foca a conta
    const b = await win.evaluate((u) => window.deck.addAccount('B', u), dead);
    await expect.poll(() => alertLog(app).then((l) => l.map((n) => n.title)), { timeout: 20_000 }).toContain('B: sem conexão');
    await expect.poll(() => tray(app)).toMatchObject({ tooltip: 'IdleStack: 1 precisa de atenção', alert: true });
    await win.evaluate(([id, u]) => window.deck.updateAccount({ id, url: u }), [b.id, base]);
    await expect.poll(() => alertLog(app).then((l) => l.at(-1)?.title), { timeout: 20_000 }).toBe('B: voltou');
    await expect.poll(() => tray(app).then((t) => t.alert)).toBe(false);
    await win.evaluate((id) => window.deck.focusAccount(id), a.id);
    await app.evaluate(() => globalThis.__multideckAlerts.click(0));
    await expect.poll(() => getState(win).then((s) => s.config.focusedId)).toBe(b.id);

    // 2) "Limpar dados desta conta…" no Editar conta: confirmação nativa no main
    await app.evaluate(({ dialog }) => {
      globalThis.__asked = [];
      dialog.showMessageBox = async (_w, opts) => {
        globalThis.__asked.push(opts);
        return { response: opts.title === 'Importar configurações' ? 0 : 1 };
      };
    });
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('command', { type: 'edit-account', id }), b.id);
    await win.click('#account-clear');
    await expect(win.locator('#account-clear-status')).toBeVisible();
    expect((await app.evaluate(() => globalThis.__asked))[0].message).toContain('"B"');
    await win.click('#dlg-account .js-cancel');

    // 3) backup: exporta sem ids/credenciais; importa com confirmação e partições novas
    const file = path.join(userData, 'backup.json');
    await app.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    }, file);
    await win.click('#btn-settings');
    await win.click('#settings-export');
    await expect(win.locator('#settings-backup-status')).toContainText('Backup salvo (2 contas');
    const text = fs.readFileSync(file, 'utf8');
    expect(text).not.toContain(a.id);
    expect(text).not.toContain(b.id);
    expect(text).not.toMatch(/acct-|cookie|partition/i);
    await win.click('#settings-import');
    await expect(win.locator('#settings-backup-status')).toContainText('Importado: 2 contas');
    const asked = await app.evaluate(() => globalThis.__asked.at(-1));
    expect(asked.detail).toContain('partição nova');
    const ids = (await getState(win)).config.accounts.map((x) => x.id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    await win.click('#dlg-settings .js-cancel');

    // 4) janela: alertas ligados por padrão e o plano usado ao abrir
    expect((await getState(win)).config.alerts).toEqual({ enabled: true, sound: false });
  } finally {
    await app.close();
  }

  // janela gravada fora de todas as telas → centralizada na principal
  const dir2 = tmpDir();
  fs.writeFileSync(path.join(dir2, 'config.json'), JSON.stringify({ version: 1, window: { x: 90_000, y: 90_000, width: 900, height: 600, maximized: false } }));
  const second = await launch(dir2);
  try {
    const plan = await second.app.evaluate(() => globalThis.__multideckBackground().windowPlan);
    expect(plan).toMatchObject({ centered: true, width: 900, height: 600 });
  } finally {
    await second.app.close();
  }
});
