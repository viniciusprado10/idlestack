// Endereço atual de uma conta/popup (auditoria rodada 8, achado 2). Compartilhado: o main calcula a origem
// (security.js/accounts.js) e a UI só mostra o texto. Puro: testado em test/rodada8.test.js.

/**
 * Auditoria rodada 8 (achado 2): origem atual de uma conta/popup, calculada no main a partir da URL real
 * (did-navigate/did-navigate-in-page) e mostrada num lugar que a página não controla (barra da célula, título
 * do popup). `secure` = https; http vira aviso; o resto (about:blank, página de erro) mostra só o esquema.
 */
export function originInfo(url) {
  let u;
  try {
    u = new URL(String(url ?? ''));
  } catch {
    return { host: '', secure: false, scheme: '' };
  }
  const scheme = u.protocol.replace(/:$/, '');
  if (scheme === 'https' || scheme === 'http') {
    const port = u.port ? `:${u.port}` : '';
    return { host: `${u.hostname}${port}`, secure: scheme === 'https', scheme };
  }
  return { host: '', secure: false, scheme };
}

/** Texto do endereço: "🔒 host" (https), "⚠ host (sem https)" (http) ou "⚠ esquema". */
export function originLabel(info) {
  if (!info?.host) return info?.scheme ? `⚠ ${info.scheme}` : '';
  return info.secure ? `🔒 ${info.host}` : `⚠ ${info.host} (sem https)`;
}
