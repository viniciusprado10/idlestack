// Evo Assistente: leitura das páginas PÚBLICAS da wiki do próprio jogo (funções puras).
// A extensão não leva nenhuma tabela do jogo: estágio, atributo, elemento e caçada de cada espécie e as regras que
// geram as caçadas são lidos em tempo de execução da wiki (/wiki/digimon, /wiki/digimon/<slug> e
// /wiki/sistemas/cacadas) e guardados só em cache local (chrome.storage.local).
(function (raiz) {
  'use strict';

  const ATRIBUTOS = ['Vaccine', 'Data', 'Virus'];
  const LIMITES = { especies: 2000, nome: 48, slug: 48, rotulo: 24 };
  const RE_SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;

  const ENTIDADES = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' };
  const decodificar = (t) => t.replace(/&(amp|quot|#39|apos|lt|gt|nbsp);/g, (m) => ENTIDADES[m]);
  const texto = (v, max) => {
    if (typeof v !== 'string') return null;
    const t = decodificar(v).replace(/\s+/g, ' ').trim();
    return t && t.length <= max && !/[<>]/.test(t) ? t : null;
  };
  const atributo = (v) => (ATRIBUTOS.includes(v) ? v : null);

  /** Atributos HTML de uma tag de abertura (só aspas duplas, como a wiki gera). */
  function attrs(tag) {
    const out = {};
    for (const m of tag.matchAll(/([a-z-]{1,30})="([^"]{0,200})"/g)) out[m[1]] = m[2];
    return out;
  }

  /**
   * Página /wiki/digimon: um cartão por espécie, com data-name, data-stage, data-attr e o link /wiki/digimon/<slug>.
   * Devolve [{ nome, estagio, atributo, slug }].
   */
  function lerLista(html) {
    if (typeof html !== 'string') return [];
    const out = [];
    const vistos = new Set();
    const re = /<div\s([^>]*\bdata-name="[^"]*"[^>]*)>\s*<a\s[^>]*href="\/wiki\/digimon\/([^"/?#]{1,48})"/g;
    for (const m of html.matchAll(re)) {
      const a = attrs(m[1]);
      const nome = texto(a['data-name'], LIMITES.nome);
      const slug = RE_SLUG.test(m[2]) ? m[2] : null;
      if (!nome || !slug || vistos.has(nome)) continue;
      vistos.add(nome);
      out.push({ nome, estagio: texto(a['data-stage'] ?? '', LIMITES.rotulo), atributo: atributo(a['data-attr']), slug });
      if (out.length >= LIMITES.especies) break;
    }
    return out;
  }

  /** Página /wiki/digimon/<slug>: chips de estágio, atributo e elemento logo abaixo do nome. */
  function lerDetalhe(html) {
    if (typeof html !== 'string') return null;
    const chip = (tipo) => {
      const m = html.match(new RegExp(`<span class="chip chip-${tipo}" data-k="([^"]{1,30})">(?:<i[^>]*></i>)?([^<]{1,40})</span>`));
      return m ? { chave: m[1], rotulo: texto(m[2], LIMITES.rotulo) } : null;
    };
    const st = chip('stage');
    const at = chip('attr');
    const el = chip('element');
    if (!st && !at && !el) return null;
    return { estagio: st?.rotulo ?? null, atributo: atributo(at?.chave), elemento: el?.rotulo ?? null, cacada: lerOndeEncontrar(html) };
  }

  /**
   * Seção "Onde encontrar" da ficha: {tem:true, min, max} se a espécie tem caçada dedicada (faixa normal),
   * {tem:false} se a seção existe sem caçada, null se a página não diz.
   */
  function lerOndeEncontrar(html) {
    const m = html.match(/<h2>\s*Onde encontrar\s*<\/h2>([\s\S]{0,1500}?)(?:<\/section>|<h2>)/);
    if (!m) return null;
    const t = decodificar(m[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ');
    if (!/Caçada dedicada/i.test(t)) return { tem: false };
    const f = faixa(t.match(/Nv\.?\s*(\d{1,3}\s*[–-]\s*\d{1,3})/)?.[1]);
    return f ? { tem: true, min: f[0], max: f[1] } : { tem: true };
  }

  /** "21–40" -> [21, 40] (1..500), senão null. */
  function faixa(v) {
    const m = typeof v === 'string' ? v.match(/^\s*(\d{1,3})\s*[–-]\s*(\d{1,3})\s*$/) : null;
    if (!m) return null;
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a >= 1 && b >= a && b <= 500 ? [a, b] : null;
  }

  /** Tabelas <table class="tbl"> da página: [{ cab: [..], linhas: [[..]] }] só com texto. */
  function lerTabelas(html) {
    const celulas = (trecho, tag) => [...trecho.matchAll(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))].map((c) => decodificar(c[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim());
    const out = [];
    for (const t of html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/g)) {
      const cab = celulas(t[1].match(/<thead>([\s\S]*?)<\/thead>/)?.[1] ?? '', 'th');
      const corpo = t[1].match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? '';
      const linhas = [...corpo.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => celulas(r[1], 'td'));
      out.push({ cab, linhas });
      if (out.length >= 40) break;
    }
    return out;
  }

  const ESTAGIOS = ['Baby', 'In-Training', 'Rookie', 'Champion', 'Ultimate', 'Mega'];
  const MODOS_ACIMA = { 'Difícil': 'hard', Pesadelo: 'pesadelo', Inferno: 'inferno' };
  const mesmo = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  /**
   * Página /wiki/sistemas/cacadas: as REGRAS que geram as caçadas (bloco de nível por estágio, faixa por estágio
   * em cada modo) e as áreas com chefe (faixa por modo). Devolve null se a página não tiver as tabelas.
   */
  function lerCacadas(html) {
    if (typeof html !== 'string') return null;
    const r = { estagios: {}, cacadas: { hard: {}, pesadelo: {}, inferno: {} }, areas: [] };
    const areas = new Map();
    const area = (nome) => {
      if (!areas.has(nome) && areas.size < 40) areas.set(nome, { nome, boss: null, faixas: {} });
      return areas.get(nome);
    };
    for (const { cab, linhas } of lerTabelas(html)) {
      if (mesmo(cab, ['Estágio', 'Bloco de nível'])) {
        for (const [st, f] of linhas) if (ESTAGIOS.includes(st) && faixa(f)) r.estagios[st] = faixa(f);
      } else if (mesmo(cab, ['Estágio', 'Difícil', 'Pesadelo', 'Inferno'])) {
        for (const l of linhas) {
          if (!ESTAGIOS.includes(l[0])) continue;
          cab.slice(1).forEach((c, i) => {
            if (faixa(l[i + 1])) r.cacadas[MODOS_ACIMA[c]][l[0]] = faixa(l[i + 1]);
          });
        }
      } else if (mesmo(cab, ['Área', 'Difícil', 'Pesadelo', 'Inferno'])) {
        for (const l of linhas) {
          const nome = texto(l[0], LIMITES.nome);
          const a = nome && area(nome);
          if (a) cab.slice(1).forEach((c, i) => faixa(l[i + 1]) && (a.faixas[MODOS_ACIMA[c]] = faixa(l[i + 1])));
        }
      } else if (cab[0] === 'Zona' && cab[1] === 'Faixa de nível' && cab[2] === 'Boss') {
        // só as áreas com chefe (a rota de farm); andares da Torre e entradas de dungeon ficam de fora
        for (const l of linhas) {
          const nome = texto(l[0], LIMITES.nome);
          const boss = texto((l[2] ?? '').replace(/\s*\(Lv\.?\s*\d+\)\s*$/, ''), LIMITES.nome);
          if (!nome || !boss || boss === '—' || !faixa(l[1])) continue;
          const a = area(nome);
          if (a) {
            a.boss = boss;
            a.faixas.normal = faixa(l[1]);
          }
        }
      }
    }
    r.areas = [...areas.values()].filter((a) => Object.keys(a.faixas).length);
    return Object.keys(r.estagios).length || r.areas.length ? r : null;
  }

  /**
   * Catálogo de caçadas e áreas GERADO pelas regras da wiki (sem ids de mapa: a wiki não publica).
   * Caçada dedicada: uma por espécie que aparece selvagem; faixa normal da ficha (ou o bloco do estágio enquanto a
   * ficha não foi lida); Hard/Pesadelo/Inferno pela faixa do estágio. Áreas: faixa de cada modo.
   */
  function zonasDaWiki(cache) {
    const sis = cache?.sistema;
    if (!sis) return [];
    const out = [];
    for (const [nome, e] of Object.entries(cache.especies)) {
      if (!e.estagio || e.cacada?.tem === false) continue;
      const confirmada = e.cacada?.tem === true;
      const normal = confirmada && Number.isInteger(e.cacada.min) ? [e.cacada.min, e.cacada.max] : sis.estagios[e.estagio];
      if (normal) out.push({ nome, modo: 'normal', min: normal[0], max: normal[1], especies: [nome], confirmada });
      for (const modo of ['hard', 'pesadelo', 'inferno']) {
        const f = sis.cacadas[modo]?.[e.estagio];
        if (f) out.push({ nome, modo, min: f[0], max: f[1], especies: [nome], confirmada });
      }
    }
    for (const a of sis.areas) {
      for (const [modo, f] of Object.entries(a.faixas)) out.push({ nome: a.nome, modo, min: f[0], max: f[1], especies: [], boss: a.boss, area: true, confirmada: true });
    }
    return out;
  }

  /** Espécies cuja caçada (em algum modo, pela regra do estágio) cobre o nível: candidatas a ler a ficha. */
  function candidatas(cache, nivel) {
    const sis = cache?.sistema;
    if (!sis || !Number.isInteger(nivel)) return [];
    const cobre = (f) => f && nivel >= f[0] - 2 && nivel <= f[1] + 5;
    return Object.entries(cache.especies)
      .filter(([, e]) => e.estagio && e.cacada?.tem !== false && (cobre(sis.estagios[e.estagio]) || ['hard', 'pesadelo', 'inferno'].some((m) => cobre(sis.cacadas[m]?.[e.estagio]))))
      .map(([n]) => n);
  }

  /** Cache local: { listaEm, especies: { [nome]: { estagio, atributo, slug, elemento, detalheEm } } }. */
  function cacheVazio() {
    return { listaEm: 0, especies: {}, sistema: null, sistemaEm: 0 };
  }

  function juntarLista(cache, lista, agora = Date.now()) {
    const especies = { ...cache.especies };
    for (const e of lista) {
      if (!(e.nome in especies) && Object.keys(especies).length >= LIMITES.especies) continue;
      especies[e.nome] = { ...especies[e.nome], estagio: e.estagio, atributo: e.atributo, slug: e.slug };
    }
    return { ...cache, listaEm: agora, especies };
  }

  function juntarDetalhe(cache, nome, det, agora = Date.now()) {
    const atual = cache.especies[nome];
    if (!atual) return cache;
    const novo = { ...atual, detalheEm: agora };
    if (det?.elemento) novo.elemento = det.elemento;
    if (det?.atributo) novo.atributo = det.atributo;
    if (det?.estagio) novo.estagio = det.estagio;
    if (det?.cacada) novo.cacada = det.cacada;
    return { ...cache, especies: { ...cache.especies, [nome]: novo } };
  }

  function juntarCacadas(cache, sistema, agora = Date.now()) {
    return sistema ? { ...cache, sistema, sistemaEm: agora } : cache;
  }

  const faixaOk = (f) => (Array.isArray(f) && f.length === 2 ? faixa(`${f[0]}-${f[1]}`) : null);
  function restaurarCacada(v) {
    if (!v || typeof v !== 'object' || typeof v.tem !== 'boolean') return null;
    const f = faixaOk([v.min, v.max]);
    return v.tem && f ? { tem: true, min: f[0], max: f[1] } : { tem: v.tem };
  }
  function restaurarSistema(g) {
    if (!g || typeof g !== 'object') return null;
    const r = { estagios: {}, cacadas: { hard: {}, pesadelo: {}, inferno: {} }, areas: [] };
    for (const st of ESTAGIOS) {
      if (faixaOk(g.estagios?.[st])) r.estagios[st] = faixaOk(g.estagios[st]);
      for (const m of Object.keys(r.cacadas)) if (faixaOk(g.cacadas?.[m]?.[st])) r.cacadas[m][st] = faixaOk(g.cacadas[m][st]);
    }
    for (const a of Array.isArray(g.areas) ? g.areas.slice(0, 40) : []) {
      const nome = texto(a?.nome ?? '', LIMITES.nome);
      if (!nome) continue;
      const faixas = {};
      for (const m of ['normal', 'hard', 'pesadelo', 'inferno']) if (faixaOk(a.faixas?.[m])) faixas[m] = faixaOk(a.faixas[m]);
      if (Object.keys(faixas).length) r.areas.push({ nome, boss: texto(a.boss ?? '', LIMITES.nome), faixas });
    }
    return Object.keys(r.estagios).length || r.areas.length ? r : null;
  }

  /** Revalida o que veio do chrome.storage.local. */
  function restaurarCache(g) {
    const c = cacheVazio();
    if (g === null || typeof g !== 'object' || Array.isArray(g)) return c;
    c.listaEm = Number.isFinite(g.listaEm) ? g.listaEm : 0;
    c.sistema = restaurarSistema(g.sistema);
    c.sistemaEm = c.sistema && Number.isFinite(g.sistemaEm) ? g.sistemaEm : 0;
    if (g.especies && typeof g.especies === 'object') {
      for (const [k, v] of Object.entries(g.especies).slice(0, LIMITES.especies)) {
        const nome = texto(k, LIMITES.nome);
        if (!nome || !v || typeof v !== 'object') continue;
        c.especies[nome] = {
          estagio: texto(v.estagio ?? '', LIMITES.rotulo),
          atributo: atributo(v.atributo),
          slug: RE_SLUG.test(v.slug ?? '') ? v.slug : null,
          elemento: texto(v.elemento ?? '', LIMITES.rotulo),
          detalheEm: Number.isFinite(v.detalheEm) ? v.detalheEm : 0,
        };
        const cac = restaurarCacada(v.cacada);
        if (cac) c.especies[nome].cacada = cac;
      }
    }
    return c;
  }

  /** Espécies dos Digimons da conta cujo elemento ainda não foi buscado (ou cuja busca venceu). */
  function faltamDetalhes(cache, especies, agora = Date.now(), validade = 7 * 864e5) {
    return [...new Set(especies)].filter((n) => {
      const e = cache.especies[n];
      return e?.slug && (!e.elemento || !e.cacada || agora - (e.detalheEm ?? 0) > validade) && agora - (e.detalheEm ?? 0) > 3600e3;
    });
  }

  raiz.EvoLogica = raiz.EvoLogica ?? {};
  raiz.EvoLogica.wiki = Object.freeze({
    lerLista,
    lerDetalhe,
    lerCacadas,
    cacheVazio,
    juntarLista,
    juntarDetalhe,
    juntarCacadas,
    restaurarCache,
    faltamDetalhes,
    zonasDaWiki,
    candidatas,
    RE_SLUG,
  });
})(globalThis);
