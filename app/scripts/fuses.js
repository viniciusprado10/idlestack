// Fuses do Electron (S19, docs/SEGURANCA.md): a configuração obrigatória do IdleStack num lugar só.
// - check-security confere que package.json → build.electronFuses é exatamente esta;
// - dist.js lê os fuses gravados no IdleStack.exe empacotado (@electron/fuses) e falha se algum divergir.
// Módulo puro (sem Electron): testado em test/fuses.test.js.

/** Chave do electron-builder → [nome do fuse no @electron/fuses (FuseV1Options), valor exigido]. */
export const REQUIRED_FUSES = Object.freeze({
  runAsNode: ['RunAsNode', false],
  enableCookieEncryption: ['EnableCookieEncryption', true],
  enableNodeOptionsEnvironmentVariable: ['EnableNodeOptionsEnvironmentVariable', false],
  enableNodeCliInspectArguments: ['EnableNodeCliInspectArguments', false],
  enableEmbeddedAsarIntegrityValidation: ['EnableEmbeddedAsarIntegrityValidation', true],
  onlyLoadAppFromAsar: ['OnlyLoadAppFromAsar', true],
  grantFileProtocolExtraPrivileges: ['GrantFileProtocolExtraPrivileges', true],
});

/** Estado de cada fuse no fio do executável: o byte ASCII '0' (desligado) ou '1' (ligado) — o FuseState do
 * @electron/fuses, que o pacote não exporta na raiz. */
export const FUSE_STATE = Object.freeze({ DISABLE: '0'.charCodeAt(0), ENABLE: '1'.charCodeAt(0) });

/** Problemas no package.json (build.electronFuses diferente do exigido). Lista vazia = ok. */
export function checkPackageFuses(pkg) {
  const fuses = pkg?.build?.electronFuses;
  if (!fuses || typeof fuses !== 'object') return ['S19 package.json: build.electronFuses ausente'];
  const problems = [];
  for (const [key, [, want]] of Object.entries(REQUIRED_FUSES)) {
    if (fuses[key] !== want) problems.push(`S19 package.json: build.electronFuses.${key} precisa ser ${want} (está ${JSON.stringify(fuses[key])})`);
  }
  return problems;
}

/**
 * Compara o fio de fuses lido do executável (getCurrentFuseWire) com o exigido.
 * `options` = FuseV1Options do @electron/fuses; `states` = FUSE_STATE.
 */
export function checkFuseWire(wire, options, states = FUSE_STATE) {
  const problems = [];
  for (const [key, [name, want]] of Object.entries(REQUIRED_FUSES)) {
    const index = options[name];
    const got = wire?.[index];
    const expected = want ? states.ENABLE : states.DISABLE;
    if (got !== expected) problems.push(`fuse ${name} (${key}) no executável: ${got === states.ENABLE ? 'ligado' : got === states.DISABLE ? 'desligado' : String(got)}, exigido ${want ? 'ligado' : 'desligado'}`);
  }
  return problems;
}
