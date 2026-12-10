// Evo Assistente: estado do painel (funções puras). Junta os eventos saneados do socket, o que foi aprendido na
// janela Caçadas do jogo e o que o usuário informou. Só uma parte vai para o chrome.storage.local (paraGuardar):
// zonas e atributos aprendidos, critérios, registro e preferências do painel. Nunca token, nunca nome de jogador.
(function (raiz) {
  'use strict';

  const ATRIBUTOS = ['Vaccine', 'Data', 'Virus'];
  const RE_ID = /^[A-Za-z0-9_:().-]{1,80}$/; // ids de mapa do jogo (há espécies com parênteses no nome)
  const LIMITES = { zonas: 1200, especiesPorZona: 40, atributos: 2000, log: 200, texto: 60 };
  const ABAS = ['digimons', 'cacadas', 'mercado', 'registro'];

  const ehObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const txt = (v, max = LIMITES.texto) => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null);
  const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  function novoEstado() {
    return {
      party: [],
      ativo: null,
      storage: [],
      zonaAtual: null,
      zonas: {},
      atributos: {},
      elementos: {},
      zonasWiki: [],
      mercado: [],
      criterios: null,
      log: [],
      posicao: null,
      recolhido: false,
      aba: 'digimons',
      escolhido: null,
      socket: 'aguardando',
    };
  }

  /** Revalida um Digimon vindo do MAIN world (defesa em profundidade: só campos e tipos esperados). */
  function limparDigimon(d) {
    if (!ehObj(d) || !txt(d.especie, 48)) return null;
    return {
      especie: d.especie.trim(),
      nivel: int(d.nivel, 1, 1000),
      raridade: txt(d.raridade, 16),
      bonus: num(d.bonus),
      roll: num(d.roll),
      prismatic: d.prismatic === true,
      tracos: Array.isArray(d.tracos)
        ? d.tracos.slice(0, 8).filter((t) => ehObj(t) && txt(t.t, 32) && int(t.v, 1, 5)).map((t) => ({ t: t.t, v: t.v }))
        : [],
      hpMax: int(d.hpMax, 0, 1e9),
      atk: int(d.atk, 0, 1e9),
      def: int(d.def, 0, 1e9),
      vel: int(d.vel, 0, 1e9),
      xp: int(d.xp, 0, 1e12),
      xpProx: int(d.xpProx, 0, 1e12),
      atributo: ATRIBUTOS.includes(d.atributo) ? d.atributo : null,
    };
  }

  const limparLista = (v, max) => (Array.isArray(v) ? v.slice(0, max).map(limparDigimon).filter(Boolean) : []);

  function aprenderAtributo(atributos, especie, attr) {
    if (!txt(especie, 48) || !ATRIBUTOS.includes(attr)) return atributos;
    if (atributos[especie] === attr) return atributos;
    if (!(especie in atributos) && Object.keys(atributos).length >= LIMITES.atributos) return atributos;
    return { ...atributos, [especie]: attr };
  }

  /**
   * Modo do mapa pelo id que o próprio jogo usa no botão "IR" e no zone_changed: cada modo é um mapa com id
   * próprio, terminado em _hard, _hard_pesadelo ou _hard_inferno. Sem sufixo = Normal.
   */
  function modoDaZona(id) {
    const m = /_hard(?:_(pesadelo|inferno))?$/.exec(typeof id === 'string' ? id : '');
    return m ? m[1] ?? 'hard' : 'normal';
  }

  /** Espécie de uma caçada dedicada pelo id (hunt_<Espécie>[_hard[_modo]]), só para casar com a wiki. */
  function especieDaZona(id) {
    const m = /^hunt_(.+?)(?:_hard(?:_(?:pesadelo|inferno))?)?$/.exec(typeof id === 'string' ? id : '');
    return m ? m[1] : null;
  }

  /** Junta uma zona nova/atualizada. Faixa vinda da janela Caçadas vale mais que a observada nos selvagens. */
  function aprenderZona(zonas, z) {
    if (!ehObj(z) || !RE_ID.test(z.id ?? '')) return zonas;
    const antiga = zonas[z.id];
    if (!antiga && Object.keys(zonas).length >= LIMITES.zonas) return zonas;
    const especies = [...new Set([...(antiga?.especies ?? []), ...(z.especies ?? []).filter((e) => txt(e, 48))])].slice(0, LIMITES.especiesPorZona);
    const daJanela = z.fonte === 'cacadas';
    const manterFaixa = antiga?.fonte === 'cacadas' && !daJanela;
    const nova = {
      id: z.id,
      nome: txt(z.nome) ?? antiga?.nome ?? z.id,
      min: manterFaixa ? antiga.min : int(z.min, 1, 1000) ?? antiga?.min ?? null,
      max: manterFaixa ? antiga.max : int(z.max, 1, 1000) ?? antiga?.max ?? null,
      especies,
      segura: z.segura === true || antiga?.segura === true,
      modo: modoDaZona(z.id),
      fonte: daJanela || antiga?.fonte === 'cacadas' ? 'cacadas' : 'visita',
    };
    if (!daJanela && !manterFaixa && antiga && Number.isInteger(antiga.min) && Number.isInteger(nova.min)) {
      nova.min = Math.min(antiga.min, nova.min);
      nova.max = Math.max(antiga.max, nova.max);
    }
    return { ...zonas, [z.id]: nova };
  }

  /** Zona a partir dos selvagens vistos nela (zone_changed / login_ok / wild_respawned). */
  function zonaDosSelvagens(id, selvagens, segura) {
    const niveis = selvagens.map((s) => s.nivel).filter((n) => Number.isInteger(n));
    return {
      id,
      especies: selvagens.map((s) => s.especie),
      min: niveis.length ? Math.min(...niveis) : null,
      max: niveis.length ? Math.max(...niveis) : null,
      segura,
      fonte: 'visita',
    };
  }

  function limparSelvagens(v) {
    return Array.isArray(v)
      ? v
          .slice(0, 300)
          .filter((s) => ehObj(s) && txt(s.especie, 48))
          .map((s) => ({ especie: s.especie.trim(), nivel: int(s.nivel, 1, 1000), atributo: ATRIBUTOS.includes(s.atributo) ? s.atributo : null }))
      : [];
  }

  function aprenderAtributosDe(atributos, itens) {
    let a = atributos;
    for (const it of itens) if (it?.atributo) a = aprenderAtributo(a, it.especie, it.atributo);
    return a;
  }

  /** Aplica um evento saneado do socket. Devolve um novo estado. */
  function aplicarEvento(estado, nome, dados) {
    if (!ehObj(dados)) return estado;
    const e = { ...estado };
    switch (nome) {
      case 'login_ok':
      case 'zone_changed': {
        const zonaId = RE_ID.test(dados.zonaId ?? '') ? dados.zonaId : null;
        if (zonaId) e.zonaAtual = zonaId;
        if (ehObj(dados.party)) {
          e.party = limparLista(dados.party.membros, 12);
          e.ativo = int(dados.party.ativo, 0, 11);
        }
        if (ehObj(dados.storage)) e.storage = limparLista(dados.storage.slots, 1000);
        const selvagens = limparSelvagens(dados.selvagens);
        if (zonaId) e.zonas = aprenderZona(e.zonas, zonaDosSelvagens(zonaId, selvagens, dados.zonaSegura === true));
        e.atributos = aprenderAtributosDe(e.atributos, [...selvagens, ...e.party, ...e.storage]);
        return e;
      }
      case 'party_rebuilt':
      case 'box_update':
        if (ehObj(dados.party)) {
          e.party = limparLista(dados.party.membros, 12);
          e.ativo = int(dados.party.ativo, 0, 11);
        }
        if (ehObj(dados.storage)) e.storage = limparLista(dados.storage.slots, 1000);
        e.atributos = aprenderAtributosDe(e.atributos, [...e.party, ...e.storage]);
        return e;
      case 'evolved': {
        const i = int(dados.indice, 0, 11);
        if (i === null || !e.party[i] || !txt(dados.especie, 48)) return estado;
        const d = { ...e.party[i], especie: dados.especie.trim() };
        for (const k of ['nivel', 'hpMax', 'atk', 'def', 'vel']) if (Number.isInteger(dados[k])) d[k] = dados[k];
        if (typeof dados.prismatic === 'boolean') d.prismatic = dados.prismatic;
        d.atributo = e.atributos[d.especie] ?? null;
        e.party = e.party.map((x, j) => (j === i ? d : x));
        return e;
      }
      case 'wild_respawned': {
        const s = limparSelvagens([dados]);
        if (!s.length || !e.zonaAtual) return estado;
        e.zonas = aprenderZona(e.zonas, zonaDosSelvagens(e.zonaAtual, s, false));
        e.atributos = aprenderAtributosDe(e.atributos, s);
        return e;
      }
      case 'market_results':
        e.mercado = Array.isArray(dados.anuncios) ? dados.anuncios.slice(0, 200).filter(ehObj) : [];
        return e;
      default:
        return estado;
    }
  }

  /**
   * Lê uma linha da janela Caçadas do jogo (texto já extraído do DOM). `onde` é o subtítulo:
   * "Zona · Lv 30-38" (caçada dedicada de UMA espécie, o título é a espécie) ou "Lv 21-40" (área).
   */
  function lerLinhaCacada({ zonaId, titulo, onde }) {
    if (typeof zonaId !== 'string' || !RE_ID.test(zonaId)) return null;
    const nome = txt(typeof titulo === 'string' ? titulo.replace(/\s+/g, ' ') : null);
    const sub = typeof onde === 'string' ? onde.slice(0, 200) : '';
    const m = /Lv\.?\s*(\d{1,4})\s*[-–]\s*(\d{1,4})/.exec(sub);
    if (!nome || !m) return null;
    const min = Number(m[1]);
    const max = Number(m[2]);
    if (min < 1 || max < min) return null;
    const dedicada = sub.slice(0, m.index).includes('·');
    return { id: zonaId, nome, min, max, especies: dedicada ? [nome] : [], fonte: 'cacadas', modo: modoDaZona(zonaId) };
  }

  const chaveCatalogo = (modo, nome) => `${modo}|${nome}`;

  /**
   * Caçadas para o ranqueamento: o catálogo gerado pela wiki (sem id) unido às zonas aprendidas (com o id real do
   * mapa, da janela Caçadas ou do zone_changed). Mesma caçada (modo + espécie/área) = uma linha com o id aprendido.
   */
  function catalogo(estado) {
    const porChave = new Map();
    for (const w of estado.zonasWiki ?? []) porChave.set(chaveCatalogo(w.modo, w.nome), { ...w, id: null, fonte: 'wiki' });
    for (const z of Object.values(estado.zonas)) {
      const nome = especieDaZona(z.id) ?? (z.nome !== z.id ? z.nome : null);
      const k = nome ? chaveCatalogo(z.modo ?? modoDaZona(z.id), nome) : `id|${z.id}`;
      const w = porChave.get(k);
      const faixaAprendida = z.fonte === 'cacadas' || !w || !w.confirmada;
      porChave.set(k, {
        ...(w ?? {}),
        ...z,
        nome: w?.nome ?? z.nome,
        min: faixaAprendida && Number.isInteger(z.min) ? z.min : w?.min ?? z.min,
        max: faixaAprendida && Number.isInteger(z.max) ? z.max : w?.max ?? z.max,
        especies: z.especies?.length ? z.especies : w?.especies ?? [],
        confirmada: true,
      });
    }
    return [...porChave.values()];
  }

  /** Lista unificada para o painel: party primeiro, depois storage. Chave estável "party:0", "storage:3". */
  function listaDigimons(estado) {
    return [
      ...estado.party.map((d, i) => ({ ...d, chave: `party:${i}`, ativo: i === estado.ativo, local: 'party' })),
      ...estado.storage.map((d, i) => ({ ...d, chave: `storage:${i}`, ativo: false, local: 'storage' })),
    ].map((d) => ({ ...d, atributo: d.atributo ?? estado.atributos[d.especie] ?? null, elemento: estado.elementos?.[d.especie] ?? null }));
  }

  function digimonEscolhido(estado) {
    const esc = estado.escolhido;
    if (!esc) return null;
    return listaDigimons(estado).find((d) => d.chave === esc.chave && d.especie === esc.especie) ?? null;
  }

  function nivelMinimoParty(estado) {
    const n = estado.party.map((d) => d.nivel).filter((x) => Number.isInteger(x));
    return n.length ? Math.min(...n) : null;
  }

  /** Espécies citadas (zonas aprendidas, party, storage) que ainda não têm atributo conhecido. */
  function especiesSemAtributo(estado) {
    const todas = new Set([...Object.values(estado.zonas).flatMap((z) => z.especies), ...listaDigimons(estado).map((d) => d.especie)]);
    return [...todas].filter((e) => !estado.atributos[e]).sort((a, b) => a.localeCompare(b));
  }

  function registrar(estado, texto, agora = Date.now()) {
    const t = typeof texto === 'string' ? texto.slice(0, 240) : '';
    if (!t) return estado;
    return { ...estado, log: [...estado.log, { quando: agora, texto: t }].slice(-LIMITES.log) };
  }

  /** O que vai para o chrome.storage.local. */
  function paraGuardar(e) {
    return {
      versao: 1,
      zonas: e.zonas,
      atributos: e.atributos,
      criterios: e.criterios,
      log: e.log,
      posicao: e.posicao,
      recolhido: e.recolhido,
      aba: e.aba,
      escolhido: e.escolhido,
    };
  }

  /** Volta o que foi guardado, revalidando tudo. */
  function restaurar(estado, g) {
    if (!ehObj(g)) return estado;
    const e = { ...estado };
    let zonas = {};
    if (ehObj(g.zonas)) for (const z of Object.values(g.zonas).slice(0, LIMITES.zonas)) zonas = aprenderZona(zonas, z);
    e.zonas = zonas;
    let atributos = {};
    if (ehObj(g.atributos)) for (const [k, v] of Object.entries(g.atributos).slice(0, LIMITES.atributos)) atributos = aprenderAtributo(atributos, k, v);
    e.atributos = atributos;
    e.criterios = ehObj(g.criterios) ? g.criterios : null;
    e.log = Array.isArray(g.log)
      ? g.log
          .filter((x) => ehObj(x) && Number.isFinite(x.quando) && typeof x.texto === 'string')
          .slice(-LIMITES.log)
          .map((x) => ({ quando: x.quando, texto: x.texto.slice(0, 240) }))
      : [];
    if (ehObj(g.posicao) && Number.isFinite(g.posicao.x) && Number.isFinite(g.posicao.y)) e.posicao = { x: g.posicao.x, y: g.posicao.y };
    e.recolhido = g.recolhido === true;
    e.aba = ABAS.includes(g.aba) ? g.aba : 'digimons';
    if (ehObj(g.escolhido) && /^(party|storage):\d{1,4}$/.test(g.escolhido.chave ?? '') && txt(g.escolhido.especie, 48)) {
      e.escolhido = { chave: g.escolhido.chave, especie: g.escolhido.especie };
    }
    return e;
  }

  raiz.EvoLogica = raiz.EvoLogica ?? {};
  raiz.EvoLogica.estado = Object.freeze({
    ATRIBUTOS,
    ABAS,
    LIMITES,
    novoEstado,
    modoDaZona,
    especieDaZona,
    catalogo,
    aplicarEvento,
    aprenderZona,
    aprenderAtributo,
    lerLinhaCacada,
    listaDigimons,
    digimonEscolhido,
    nivelMinimoParty,
    especiesSemAtributo,
    registrar,
    paraGuardar,
    restaurar,
  });
})(globalThis);
