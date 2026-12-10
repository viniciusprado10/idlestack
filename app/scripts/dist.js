// `npm run dist`: gera o instalador Windows (NSIS) em dist/.
// 1) grava RELEASE = true em src/main/build-flags.js; 2) roda o electron-builder (config em package.json → build:
//    sem publicação/auto-update, sem telemetria); 3) confere que o app.asar empacotado tem RELEASE = true;
// 4) lê os fuses gravados no IdleStack.exe empacotado e falha se divergirem do exigido (S19, scripts/fuses.js);
// 5) volta build-flags.js para o desenvolvimento (RELEASE = false), mesmo se algo falhar.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { checkFuseWire, checkPackageFuses } from './fuses.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} falhou (código ${r.status})`);
};

let failed = false;
try {
  run('node', ['scripts/build-flags.js', 'release']);
  run('npx', ['electron-builder', '--win', 'nsis', '--x64', '--publish', 'never']);
  const asar = createRequire(import.meta.url)('@electron/asar');
  const packed = path.join(root, 'dist', 'win-unpacked', 'resources', 'app.asar');
  const flags = asar.extractFile(packed, path.join('src', 'main', 'build-flags.js')).toString();
  if (!/export const RELEASE = true;/.test(flags)) throw new Error('o app.asar empacotado não está com RELEASE = true');
  const listed = asar.listPackage(packed).map((f) => f.replace(/\\/g, '/'));
  const extra = listed.filter((f) => /^\/(e2e|test|scripts|re|docs|node_modules|build)(\/|$)/.test(f));
  if (extra.length) throw new Error(`arquivos que não deviam ir no pacote: ${extra.slice(0, 5).join(', ')}`);
  const pkgProblems = checkPackageFuses(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')));
  if (pkgProblems.length) throw new Error(pkgProblems.join('; '));
  const { getCurrentFuseWire, FuseV1Options } = createRequire(import.meta.url)('@electron/fuses');
  const wire = await getCurrentFuseWire(path.join(root, 'dist', 'win-unpacked', 'IdleStack.exe'));
  const fuseProblems = checkFuseWire(wire, FuseV1Options);
  if (fuseProblems.length) throw new Error(`fuses do IdleStack.exe divergem do exigido: ${fuseProblems.join('; ')}`);
  console.log('ok: fuses do IdleStack.exe conferidos (S19)');
  const setup = fs.readdirSync(path.join(root, 'dist')).filter((f) => /^IdleStack-Setup.exe$/.test(f));
  console.log(`\nok: RELEASE = true no app.asar; instalador: ${setup.map((f) => path.join('dist', f)).join(', ')}`);
} catch (err) {
  failed = true;
  console.error(`\nerro: ${err.message}`);
} finally {
  run('node', ['scripts/build-flags.js', 'dev']);
}
process.exit(failed ? 1 : 0);
