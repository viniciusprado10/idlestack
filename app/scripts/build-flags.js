// Empacotamento: `node scripts/build-flags.js release` antes de gerar o app.asar; `dev` volta ao normal.
// No app distribuído RELEASE = true desliga para sempre o modo de teste e2e, MEU_DECK_USER_DATA e os ganchos de
// teste, e liga a recusa de depuração (S18), mesmo que o executável seja renomeado (M3, rodada 5).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFlagsSource } from '../src/main/build.js';

const mode = process.argv[2];
if (mode !== 'release' && mode !== 'dev') {
  console.error('uso: node scripts/build-flags.js release|dev');
  process.exit(2);
}
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'build-flags.js');
fs.writeFileSync(file, buildFlagsSource(mode === 'release'));
console.log(`build-flags: RELEASE = ${mode === 'release'}`);
