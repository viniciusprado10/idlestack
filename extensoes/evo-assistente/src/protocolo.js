// Evo Assistente: leitura do protocolo do jogo (Engine.IO 4 + Socket.IO 5 sobre WebSocket).
// Lógica pura: sem DOM, sem rede, sem armazenamento. Roda no MAIN world (antes dos scripts da página) e nos
// testes. Só decodifica os eventos de uma lista permitida e devolve CÓPIAS com os campos que a extensão usa:
// tudo o que não está listado aqui (session_token, nome do jogador, e-mail, inventário...) fica de fora.
// O objeto global existe só até pagina.js capturá-lo (ele o apaga em seguida).
(function (raiz) {
  'use strict';

  /** Eventos do servidor que a extensão lê. */
  const EVENTOS = new Set([
    'login_ok',
    'zone_changed',
    'party_rebuilt',
    'box_update',
    'evolved',
    'wild_respawned',
    'market_results',
    'travel_denied',
  ]);

  const MAX_QUADRO = 4 * 1024 * 1024; // login_ok com storage cheio cabe com folga
  // 4 = mensagem Engine.IO, 2 = EVENT Socket.IO, namespace opcional, id de ack opcional, nome do evento
  const RE_CABECALHO = /^42(?:\/[^,]{0,64},)?\d{0,12}\["([a-z0-9_]{1,40})"/;
  const RE_ID_ZONA = /^[A-Za-z0-9_:().-]{1,80}$/; // há espécies com parênteses no nome (caçadas hunt_<Espécie>)
  const ATRIBUTOS = new Set(['Vaccine', 'Data', 'Virus']);
  const RARIDADES = new Set(['comum', 'incomum', 'raro', 'epico', 'lendario']);

  const ehObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  function texto(v, max) {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    return t && t.length <= max ? t : null;
  }

  function inteiro(v, min, max) {
    return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;
  }

  function numero(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  function atributo(v) {
    return typeof v === 'string' && ATRIBUTOS.has(v) ? v : null;
  }

  function lista(v, fn, max) {
    if (!Array.isArray(v)) return [];
    const out = [];
    for (const item of v.slice(0, max)) {
      const x = fn(item);
      if (x) out.push(x);
    }
    return out;
  }

  function tracos(v) {
    return lista(v, (x) => (ehObjeto(x) && texto(x.t, 32) && inteiro(x.v, 1, 5) ? { t: x.t.trim(), v: x.v } : null), 8);
  }

  /** Digimon do jogador (party/storage), só com os campos que a extensão usa. */
  function digimon(o) {
    if (!ehObjeto(o)) return null;
    const especie = texto(o.species_name ?? o.species, 48);
    if (!especie) return null;
    return {
      especie,
      nivel: inteiro(o.level, 1, 1000),
      raridade: RARIDADES.has(o.rarity) ? o.rarity : null,
      bonus: numero(o.rarity_bonus),
      roll: numero(o.base_roll),
      prismatic: o.prismatic === true,
      tracos: tracos(o.traits),
      hpMax: inteiro(o.max_hp, 0, 1e9),
      atk: inteiro(o.atk, 0, 1e9),
      def: inteiro(o.def_ ?? o.def, 0, 1e9),
      vel: inteiro(o.spd, 0, 1e9),
      xp: inteiro(o.xp, 0, 1e12),
      xpProx: inteiro(o.xp_to_next, 0, 1e12),
      // lacuna: não confirmado que o servidor mande o atributo; se mandar, é aproveitado
      atributo: atributo(o.attribute ?? o.type),
    };
  }

  function party(p) {
    if (!ehObjeto(p)) return null;
    return { membros: lista(p.members, digimon, 12), ativo: inteiro(p.active_index, 0, 11) };
  }

  function storage(s) {
    if (!ehObjeto(s)) return null;
    return { slots: lista(s.slots, digimon, 1000) };
  }

  function selvagem(w) {
    if (!ehObjeto(w)) return null;
    const especie = texto(w.species, 48);
    return especie ? { especie, nivel: inteiro(w.level, 1, 1000), atributo: atributo(w.attribute ?? w.type) } : null;
  }

  function idZona(v) {
    return typeof v === 'string' && RE_ID_ZONA.test(v) ? v : null;
  }

  function anuncio(x) {
    if (!ehObjeto(x)) return null;
    const d = ehObjeto(x.digimon) ? x.digimon : x;
    const tipo = texto(x.kind, 16);
    return {
      id: typeof x.id === 'string' || typeof x.id === 'number' ? String(x.id).slice(0, 40) : null,
      tipo,
      especie: texto(x.species ?? d.species_name ?? d.species, 48),
      item: texto(x.item_id, 64),
      nivel: inteiro(x.level ?? d.level, 1, 1000),
      raridade: RARIDADES.has(x.rarity ?? d.rarity) ? (x.rarity ?? d.rarity) : null,
      bonus: numero(x.rarity_bonus ?? d.rarity_bonus),
      roll: numero(x.base_roll ?? d.base_roll),
      prismatic: (x.prismatic ?? d.prismatic) === true,
      tracos: tracos(x.traits ?? d.traits),
      hpMax: inteiro(d.max_hp, 0, 1e9),
      atk: inteiro(d.atk, 0, 1e9),
      def: inteiro(d.def_ ?? d.def, 0, 1e9),
      vel: inteiro(d.spd, 0, 1e9),
      preco: numero(x.unit_price),
      moeda: x.currency === 'cash' ? 'cash' : 'bits',
      qtd: inteiro(x.qty, 1, 1e9) ?? 1,
      atributo: atributo(x.attribute ?? d.attribute ?? d.type),
    };
  }

  /** Cópia saneada do payload de um evento permitido (null = ignorar). */
  function sanitizar(nome, d) {
    if (!EVENTOS.has(nome) || !ehObjeto(d)) return null;
    switch (nome) {
      case 'login_ok':
      case 'zone_changed': {
        const jogador = ehObjeto(d.player) ? d.player : {};
        const zona = ehObjeto(d.zone) ? d.zone : {};
        return {
          zonaId: idZona(jogador.zone_id) ?? idZona(d.zone_id) ?? idZona(zona.id),
          zonaSegura: zona.safe === true,
          party: party(jogador.party),
          storage: storage(jogador.storage),
          selvagens: lista(d.wilds, selvagem, 300),
        };
      }
      case 'party_rebuilt':
        return { party: party(d.party) };
      case 'box_update':
        return { party: party(d.party), storage: storage(d.storage) };
      case 'evolved': {
        const especie = texto(d.species, 48);
        const indice = inteiro(d.index, 0, 11);
        if (!especie || indice === null) return null;
        return {
          indice,
          especie,
          nivel: inteiro(d.level, 1, 1000),
          hpMax: inteiro(d.max_hp, 0, 1e9),
          atk: inteiro(d.atk, 0, 1e9),
          def: inteiro(d.def_ ?? d.def, 0, 1e9),
          vel: inteiro(d.spd, 0, 1e9),
          prismatic: typeof d.prismatic === 'boolean' ? d.prismatic : null,
        };
      }
      case 'wild_respawned':
        return selvagem(d);
      case 'market_results':
        return {
          anuncios: lista(d.listings, anuncio, 200),
          total: inteiro(d.total, 0, 1e9),
          offset: inteiro(d.offset, 0, 1e9),
        };
      case 'travel_denied':
        return { motivo: texto(d.code, 80) ?? texto(d.msg, 160) ?? texto(d.message, 160) ?? 'viagem recusada' };
      default:
        return null;
    }
  }

  /** Divide um payload (WebSocket = 1 pacote; polling = vários separados por \x1e). */
  function separarPacotes(t) {
    if (typeof t !== 'string' || t.length > MAX_QUADRO) return [];
    return t.includes('\x1e') ? t.split('\x1e') : [t];
  }

  /** {nome, dados} de um pacote de EVENT de uma lista permitida, ou null. Não faz JSON.parse do resto. */
  function decodificar(pacote) {
    if (typeof pacote !== 'string' || pacote.length > MAX_QUADRO) return null;
    const m = RE_CABECALHO.exec(pacote);
    if (!m || !EVENTOS.has(m[1])) return null;
    let arr;
    try {
      arr = JSON.parse(pacote.slice(pacote.indexOf('[')));
    } catch {
      return null;
    }
    if (!Array.isArray(arr) || arr[0] !== m[1]) return null;
    return { nome: m[1], dados: arr[1] };
  }

  /** Atalho: pacote bruto -> evento saneado (ou null). */
  function lerEvento(pacote) {
    const e = decodificar(pacote);
    if (!e) return null;
    const dados = sanitizar(e.nome, e.dados);
    return dados ? { nome: e.nome, dados } : null;
  }

  /** O ÚNICO quadro que a extensão sabe montar: change_zone (só por clique do usuário). */
  function quadroMudarZona(zonaId) {
    if (!idZona(zonaId)) throw new Error('zona inválida');
    return `42${JSON.stringify(['change_zone', { zone_id: zonaId }])}`;
  }

  raiz.EvoProtocolo = Object.freeze({
    EVENTOS,
    separarPacotes,
    decodificar,
    sanitizar,
    lerEvento,
    quadroMudarZona,
    idZonaValido: (v) => idZona(v) !== null,
  });
})(globalThis);
