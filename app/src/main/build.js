// M3 (auditoria rodada 5): "é desenvolvimento?" não pode depender só de app.isPackaged, que o Electron deriva do
// NOME do executável (renomear IdleX.exe para electron.exe o tornaria false). Desenvolvimento exige os três:
// - RELEASE === false (constante gravada pelo empacotamento em build-flags.js, dentro do app.asar);
// - isPackaged === false;
// - process.defaultApp === true (o app foi passado na linha de comando, `electron .`; o executável empacotado
//   carrega o resources/app.asar e nunca define defaultApp, com qualquer nome).
// Sem import do Electron: testado em test/build.test.js.

export function isDevBuild({ release, isPackaged, defaultApp }) {
  return release === false && isPackaged === false && defaultApp === true;
}

/** Conteúdo de build-flags.js para o empacotamento (release=true) ou para voltar ao desenvolvimento. */
export function buildFlagsSource(release) {
  if (typeof release !== 'boolean') throw new TypeError('release precisa ser booleano');
  return [
    '// Gerado/alterado pelo empacotamento (scripts/build-flags.js release): no app distribuído RELEASE = true.',
    '// Em desenvolvimento fica false. Não editar à mão para o instalador; ver docs/ARQUITETURA.md (M3, rodada 5).',
    `export const RELEASE = ${release};`,
    '',
  ].join('\n');
}
