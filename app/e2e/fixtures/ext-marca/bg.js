// Service worker: usa chrome.windows no topo, como o Rotom. Sem a camada de compatibilidade do IdleStack
// isso lançaria erro no Electron e o listener abaixo nunca seria registrado.
chrome.windows.getAll({ populate: true }, () => {});
chrome.action.onClicked.addListener(() => chrome.windows.create({ url: 'painel.html' }));
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg && msg.tipo === 'sw') reply({ vivo: true, windows: typeof chrome.windows, action: typeof chrome.action });
});
