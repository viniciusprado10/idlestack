// Painel: lista as abas que enxerga (chrome.tabs.query), fala com o content script e com o service worker.
const cb = (fn) => new Promise((res) => fn(res));
window.resultado = (async () => {
  const out = {};
  const tabs = await cb((r) => chrome.tabs.query({}, r));
  out.abas = (tabs || []).filter((t) => t.url && t.url.startsWith('http')).map((t) => t.url);
  const jogo = (tabs || []).find((t) => t.url && t.url.startsWith('http'));
  if (jogo) out.ping = await cb((r) => chrome.tabs.sendMessage(jogo.id, { tipo: 'ping' }, r));
  out.sw = await cb((r) => chrome.runtime.sendMessage({ tipo: 'sw' }, r));
  return out;
})();
