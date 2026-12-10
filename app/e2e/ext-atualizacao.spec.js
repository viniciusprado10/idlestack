// Atualização automática de extensão instalada por pasta (docs/ARQUITETURA.md, "Atualização de extensões").
// Cópia temporária da fixture ext-marca: mudar um arquivo reinstala e recarrega a conta sozinho; pedir host
// novo no manifest fica pendente para revisão. A loja é coberta só por unitários (test/ext-atualizacao.test.js).
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..');
const FIXTURE = path.join(here, 'fixtures', 'ext-marca');

let server;
let port;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(req.url === '/favicon.ico' ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Jogo falso</title><h1>Jogo</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
test.afterAll(() => server?.close());

const marca = (app, id) =>
  app.evaluate(async ({ webContents, session }, accId) => {
    const ses = session.fromPartition(`persist:acct-${accId}`);
    const wc = webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.session === ses && w.getURL().startsWith('http')).sort((a, b) => b.id - a.id)[0];
    return wc ? wc.executeJavaScript('document.documentElement.getAttribute("data-marca")', true) : null;
  }, id);

test('pasta: arquivo mudou → reinstala e recarrega sozinho; host novo → pendente', async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'multideck-ext-pasta-'));
  fs.cpSync(FIXTURE, src, { recursive: true });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'multideck-e2e-extup-'));
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');

  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, src);
  const { token } = await win.evaluate(() => window.deck.analyzeExtension('folder'));
  const { id: extId } = await win.evaluate((t) => window.deck.installExtension(t, false, [], true), token);
  const acc = await win.evaluate((u) => window.deck.addAccount('A', u), `http://127.0.0.1:${port}/jogo`);
  await win.evaluate(([e, a]) => window.deck.setExtensionEnabled(e, a, true), [extId, acc.id]);
  await expect.poll(() => marca(app, acc.id).catch(() => null), { timeout: 20_000 }).toBe('sim');

  const ext = () => win.evaluate((e) => window.deck.getState().then((s) => ({ cfg: s.config.extensions.find((x) => x.id === e), info: s.extensions[e] })), extId);
  let s = await ext();
  expect(s.cfg).toMatchObject({ autoUpdate: true, version: '1.0.0', enabledAccounts: [acc.id] });
  expect(s.cfg.sourcePath.toLowerCase()).toBe(fs.realpathSync(src).toLowerCase());

  // 1) só o content script mudou (mesma versão): reinstala, a conta continua ligada e a página recarrega
  fs.writeFileSync(path.join(src, 'cs.js'), fs.readFileSync(path.join(src, 'cs.js'), 'utf8').replace("'data-marca', 'sim'", "'data-marca', 'v2'"));
  await expect.poll(() => marca(app, acc.id).catch(() => null), { timeout: 30_000 }).toBe('v2');
  s = await ext();
  expect(s.info.folderNote).toMatchObject({ kind: 'updated' });
  expect(s.cfg.enabledAccounts).toEqual([acc.id]);
  await win.locator('#btn-extensions').click();
  await expect(win.locator(`[data-ext-note="${extId}"]`)).toContainText(/Atualizada de .* às \d\d:\d\d/);

  // 2) manifest pede host novo: NÃO aplica; fica pendente com o diff no diálogo
  const man = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
  man.host_permissions.push('https://novo.example/*');
  man.version = '1.0.1';
  fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify(man, null, 2));
  await expect.poll(() => ext().then((x) => x.info.update?.hosts ?? null), { timeout: 30_000 }).toEqual(['https://novo.example/*']);
  s = await ext();
  expect(s.cfg.version).toBe('1.0.0');
  expect(s.info.update).toMatchObject({ kind: 'folder', version: '1.0.1' });
  await expect(win.locator(`[data-ext-update="${extId}"]`)).toContainText('pendente — revise');
  await expect(win.locator('#btn-extensions')).toHaveText('🧩 Extensões (1)');

  // confirmar no diálogo aplica pelo mesmo pipeline
  await win.locator(`[data-ext-update="${extId}"] button`).click();
  await expect.poll(() => ext().then((x) => x.cfg.version), { timeout: 15_000 }).toBe('1.0.1');
  expect((await ext()).info.update).toBeNull();
  await app.close();
  fs.rmSync(src, { recursive: true, force: true });
});
