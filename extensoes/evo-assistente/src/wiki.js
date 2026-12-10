// Evo Assistente: ÚNICO ponto de rede da extensão. Só lê páginas públicas da wiki do próprio jogo, no mesmo site
// da página (/wiki/digimon, /wiki/digimon/<slug> e /wiki/sistemas/cacadas), sem cookies, sem seguir redirecionamentos e com limite de
// tamanho. Nada é enviado: são GETs simples de páginas públicas.
(function (raiz) {
  'use strict';

  const MAX_BYTES = 1_500_000;
  const RE_CAMINHO = /^\/wiki\/(digimon(\/[a-z0-9][a-z0-9-]{0,47})?|sistemas\/cacadas)$/;

  async function baixarWiki(caminho) {
    if (typeof caminho !== 'string' || !RE_CAMINHO.test(caminho)) throw new Error('caminho da wiki inválido');
    const url = new URL(caminho, location.origin);
    const r = await fetch(url.href, { method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error(`wiki respondeu ${r.status}`);
    if (new URL(r.url).origin !== location.origin) throw new Error('wiki fora do site do jogo');
    if (!/^text\/html\b/i.test(r.headers.get('content-type') ?? '')) throw new Error('wiki não respondeu HTML');
    const t = await r.text();
    if (t.length > MAX_BYTES) throw new Error('página da wiki grande demais');
    return t;
  }

  raiz.EvoRede = Object.freeze({ baixarWiki });
})(globalThis);
