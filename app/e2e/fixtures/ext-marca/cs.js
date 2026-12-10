// Content script (ISOLATED): marca a página e responde ao painel.
document.documentElement.setAttribute('data-marca', 'sim');
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg && msg.tipo === 'ping') reply({ pong: location.href });
});
