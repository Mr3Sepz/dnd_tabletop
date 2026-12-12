'use strict';
/**
 * Karten, Stapel und Spezialwürfel.
 *
 * Datenmodell (im Spielstand):
 *   decks:      [{ id, name, backColor, backAssetId, playersDraw, size, cards: [Vorlage], pile: [Karte], discard: [Karte] }]
 *               Vorlage = { id, name, text, assetId, count }   (wie oft die Karte im Stapel steckt)
 *               Karte   = { id, cardId }                      (ein einzelnes Exemplar; pile: letzte = oben)
 *   hands:      { dm: [Karte+deckId], '1': [...], ... }        Handkarten je DM bzw. Platz
 *   cardTable:  [{ id, deckId, cardId, sceneId, x, y, faceUp, owner }]   Karten auf der Karte (dem Tisch)
 *   customDice: [{ id, name, sides: [Beschriftung] }]
 *
 * Sichtbarkeit: Spieler sehen von Stapeln nur Anzahl und oberste Karte der Ablage, von fremden Händen
 * nur die Anzahl, auf dem Tisch verdeckte Karten nur von hinten (außer ihre eigenen).
 */
const crypto = require('crypto');

const LIMITS = { decks: 40, templates: 300, copies: 60, instances: 800, dice: 40, sides: 60 };
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

function emptyCardState() {
  return { decks: [], hands: {}, cardTable: [], customDice: [] };
}

/** Geladene Daten in Form bringen. */
function normalizeCards(raw) {
  const out = emptyCardState();
  out.decks = (Array.isArray(raw.decks) ? raw.decks : []).map((d) => ({
    id: d.id, name: d.name || 'Stapel', backColor: d.backColor || '#7a2e22', backAssetId: d.backAssetId || null,
    playersDraw: !!d.playersDraw, size: typeof d.size === 'number' ? d.size : 1.5,
    cards: Array.isArray(d.cards) ? d.cards : [], pile: Array.isArray(d.pile) ? d.pile : [], discard: Array.isArray(d.discard) ? d.discard : [],
  }));
  const hands = raw.hands && typeof raw.hands === 'object' ? raw.hands : {};
  for (const [k, v] of Object.entries(hands)) if (Array.isArray(v)) out.hands[k] = v;
  out.cardTable = Array.isArray(raw.cardTable) ? raw.cardTable : [];
  out.customDice = Array.isArray(raw.customDice) ? raw.customDice : [];
  return out;
}

/** Wo liegt ein Kartenexemplar gerade? Gibt { card, deck, zone, holder, take() } oder null. */
function locate(state, id) {
  for (const deck of state.decks) {
    for (const zone of ['pile', 'discard']) {
      const i = deck[zone].findIndex((c) => c.id === id);
      if (i >= 0) return { card: { ...deck[zone][i], deckId: deck.id }, deck, zone, holder: null, take: () => deck[zone].splice(i, 1) };
    }
  }
  for (const [holder, list] of Object.entries(state.hands)) {
    const i = list.findIndex((c) => c.id === id);
    if (i >= 0) return { card: list[i], deck: state.decks.find((d) => d.id === list[i].deckId), zone: 'hand', holder, take: () => list.splice(i, 1) };
  }
  const i = state.cardTable.findIndex((c) => c.id === id);
  if (i >= 0) {
    const c = state.cardTable[i];
    return { card: c, deck: state.decks.find((d) => d.id === c.deckId), zone: 'table', holder: c.owner, take: () => state.cardTable.splice(i, 1) };
  }
  return null;
}

/** Alle Exemplare eines Stapels (oder einer Vorlage) überall entfernen. */
function purge(state, deckId, cardId = null) {
  const hit = (c) => c.deckId === deckId && (!cardId || c.cardId === cardId);
  for (const k of Object.keys(state.hands)) state.hands[k] = state.hands[k].filter((c) => !hit(c));
  state.cardTable = state.cardTable.filter((c) => !hit(c));
  const deck = state.decks.find((d) => d.id === deckId);
  if (deck && cardId) for (const z of ['pile', 'discard']) deck[z] = deck[z].filter((c) => c.cardId !== cardId);
}

const instancesOf = (state, deck) => deck.pile.length + deck.discard.length
  + Object.values(state.hands).reduce((n, l) => n + l.filter((c) => c.deckId === deck.id).length, 0)
  + state.cardTable.filter((c) => c.deckId === deck.id).length;

/**
 * Aktionen rund um Karten und Spezialwürfel. ctx: { isDM, who, ActionError, newId, str, num, bool, color, clampInt,
 * seatCount, sceneIdForSeat, assetExists }. Gibt undefined zurück, wenn die Aktion nicht hierher gehört.
 */
function applyCardAction(state, action, ctx) {
  const { isDM, who, newId, str, num, bool, color, clampInt } = ctx;
  const deny = (msg = 'Keine Berechtigung') => { throw new ctx.ActionError(msg); };
  const must = (cond, msg = 'Nicht gefunden') => { if (!cond) throw new ctx.ActionError(msg); };
  const findDeck = (id) => state.decks.find((d) => d.id === id);
  const me = isDM ? 'dm' : String(who.seat);
  const holderOk = (h) => h === 'dm' || (/^\d+$/.test(h) && Number(h) >= 1 && Number(h) <= ctx.seatCount());
  const asset = (id) => (id && ctx.assetExists(id) ? id : null);
  const hand = (h) => (state.hands[h] = state.hands[h] || []);
  const sceneFor = (sceneId) => {
    if (isDM) { must(state.scenes.some((s) => s.id === sceneId), 'Szene nicht gefunden'); return sceneId; }
    return ctx.sceneIdForSeat(state, who.seat); // Spieler legen immer in ihre eigene Szene
  };
  const place = (card, deckId, to) => {
    const z = to && to.zone;
    if (z === 'hand') {
      const h = String(to.holder);
      must(holderOk(h), 'Unbekannte Hand');
      hand(h).push({ id: card.id, deckId, cardId: card.cardId });
    } else if (z === 'table') {
      state.cardTable.push({ id: card.id, deckId, cardId: card.cardId, sceneId: sceneFor(to.sceneId),
        x: Math.round(num(to.x, 0)), y: Math.round(num(to.y, 0)), faceUp: bool(to.faceUp), owner: me });
    } else if (z === 'discard' || z === 'pile') {
      const deck = findDeck(deckId); must(deck);
      if (z === 'discard') deck.discard.push({ id: card.id, cardId: card.cardId });
      else if (to.bottom) deck.pile.unshift({ id: card.id, cardId: card.cardId });
      else deck.pile.push({ id: card.id, cardId: card.cardId });
    } else deny('Ziel unbekannt');
  };

  switch (action.type) {
    // ---------- Stapel verwalten (DM) ----------
    case 'deck.create': {
      if (!isDM) deny();
      must(state.decks.length < LIMITS.decks, 'Zu viele Stapel');
      const deck = { id: newId('dk_'), name: str(action.name, 60).trim() || 'Stapel', backColor: '#7a2e22', backAssetId: null, playersDraw: false, size: 1.5, cards: [], pile: [], discard: [] };
      state.decks.push(deck);
      return { id: deck.id };
    }
    case 'deck.update': {
      if (!isDM) deny();
      const deck = findDeck(action.id); must(deck);
      const p = action.patch || {};
      if ('name' in p) deck.name = str(p.name, 60).trim() || deck.name;
      if ('backColor' in p) deck.backColor = color(p.backColor, deck.backColor);
      if ('backAssetId' in p) deck.backAssetId = asset(p.backAssetId);
      if ('playersDraw' in p) deck.playersDraw = bool(p.playersDraw);
      if ('size' in p) deck.size = Math.round(Math.max(0.5, Math.min(6, num(p.size, 1.5))) * 10) / 10;
      return {};
    }
    case 'deck.delete': {
      if (!isDM) deny();
      must(findDeck(action.id));
      purge(state, action.id);
      state.decks = state.decks.filter((d) => d.id !== action.id);
      return {};
    }
    case 'deck.cardAdd': case 'deck.cardUpdate': {
      if (!isDM) deny();
      const deck = findDeck(action.deckId); must(deck);
      const c = action.card || {};
      let tpl;
      if (action.type === 'deck.cardAdd') {
        must(deck.cards.length < LIMITS.templates, 'Zu viele Karten in diesem Stapel');
        tpl = { id: newId('cd_'), name: '', text: '', assetId: null, count: 0 };
        deck.cards.push(tpl);
      } else { tpl = deck.cards.find((x) => x.id === action.cardId); must(tpl); }
      if ('name' in c || action.type === 'deck.cardAdd') tpl.name = str(c.name, 60).trim() || tpl.name || 'Karte';
      if ('text' in c) tpl.text = str(c.text, 800);
      if ('assetId' in c) tpl.assetId = asset(c.assetId);
      if ('count' in c || action.type === 'deck.cardAdd') {
        const want = clampInt(c.count ?? 1, 0, LIMITS.copies, 1);
        const all = [...deck.pile, ...deck.discard, ...Object.values(state.hands).flat().filter((x) => x.deckId === deck.id), ...state.cardTable.filter((x) => x.deckId === deck.id)];
        let have = all.filter((x) => x.cardId === tpl.id).length;
        // mehr: neue Exemplare an zufälliger Stelle in den Stapel; weniger: zuerst aus Stapel, dann Ablage
        while (have < want) {
          must(instancesOf(state, deck) < LIMITS.instances, 'Zu viele Karten in diesem Stapel');
          deck.pile.splice(crypto.randomInt(deck.pile.length + 1), 0, { id: newId('k_'), cardId: tpl.id });
          have++;
        }
        for (const z of ['pile', 'discard']) {
          for (let i = deck[z].length - 1; i >= 0 && have > want; i--) if (deck[z][i].cardId === tpl.id) { deck[z].splice(i, 1); have--; }
        }
        tpl.count = Math.max(want, have); // was gerade auf Händen oder auf dem Tisch liegt, bleibt
      }
      return { id: tpl.id };
    }
    case 'deck.cardRemove': {
      if (!isDM) deny();
      const deck = findDeck(action.deckId); must(deck);
      purge(state, deck.id, action.cardId);
      deck.cards = deck.cards.filter((x) => x.id !== action.cardId);
      return {};
    }
    case 'deck.shuffle': {
      if (!isDM) deny();
      const deck = findDeck(action.id); must(deck);
      if (bool(action.withDiscard)) { deck.pile.push(...deck.discard); deck.discard = []; }
      shuffle(deck.pile);
      return {};
    }
    case 'deck.reset': {
      // alle Exemplare zurück in den Stapel (auch von Händen und vom Tisch) und mischen
      if (!isDM) deny();
      const deck = findDeck(action.id); must(deck);
      const back = [...Object.values(state.hands).flat(), ...state.cardTable].filter((c) => c.deckId === deck.id).map((c) => ({ id: c.id, cardId: c.cardId }));
      purge(state, deck.id);
      deck.pile = shuffle([...deck.pile, ...deck.discard, ...back]);
      deck.discard = [];
      return {};
    }

    // ---------- Karten bewegen ----------
    case 'card.draw': {
      const deck = findDeck(action.deckId); must(deck);
      if (!isDM && !deck.playersDraw) deny('Von diesem Stapel zieht nur der DM');
      const to = action.to || { zone: 'hand', holder: me };
      if (!isDM && to.zone === 'hand' && String(to.holder) !== me) deny('Spieler ziehen nur auf die eigene Hand');
      const n = clampInt(action.count ?? 1, 1, 20, 1);
      must(deck.pile.length > 0, 'Der Stapel ist leer');
      const drawn = [];
      for (let i = 0; i < n && deck.pile.length; i++) {
        const card = deck.pile.pop();
        // mehrere Karten auf den Tisch: leicht versetzt nebeneinander
        const spot = to.zone === 'table' ? { ...to, x: num(to.x, 0) + i * 30, y: num(to.y, 0) + i * 8 } : to;
        place(card, deck.id, spot);
        drawn.push(card.id);
      }
      return { ids: drawn };
    }
    case 'card.move': {
      const loc = locate(state, action.id); must(loc, 'Karte nicht gefunden');
      const to = action.to || {};
      if (!isDM) {
        // Spieler: nur eigene Handkarten und eigene Tischkarten
        if (!((loc.zone === 'hand' || loc.zone === 'table') && String(loc.holder) === me)) deny('Das ist nicht deine Karte');
        if (to.zone === 'pile') deny('Nur der DM legt Karten zurück in den Stapel');
      }
      // auf dem Tisch nur verschieben: Lage und Besitzer bleiben
      if (loc.zone === 'table' && to.zone === 'table' && !('faceUp' in to)) {
        loc.card.x = Math.round(num(to.x, loc.card.x)); loc.card.y = Math.round(num(to.y, loc.card.y));
        return {};
      }
      const card = loc.card;
      loc.take();
      place(card, card.deckId, to);
      return {};
    }
    case 'card.flip': {
      const loc = locate(state, action.id); must(loc && loc.zone === 'table', 'Karte liegt nicht auf dem Tisch');
      if (!isDM && String(loc.card.owner) !== me) deny('Das ist nicht deine Karte');
      loc.card.faceUp = 'faceUp' in action ? bool(action.faceUp) : !loc.card.faceUp;
      return {};
    }

    // ---------- Spezialwürfel ----------
    case 'die.create': case 'die.update': {
      if (!isDM) deny();
      let die;
      if (action.type === 'die.create') {
        must(state.customDice.length < LIMITS.dice, 'Zu viele Spezialwürfel');
        die = { id: newId('sw_'), name: '', sides: [] };
        state.customDice.push(die);
      } else { die = state.customDice.find((d) => d.id === action.id); must(die); }
      const p = action.die || {};
      if ('name' in p || action.type === 'die.create') die.name = str(p.name, 40).trim() || die.name || 'Spezialwürfel';
      if ('sides' in p || action.type === 'die.create') {
        const sides = (Array.isArray(p.sides) ? p.sides : []).map((s) => str(s, 40).trim()).filter(Boolean).slice(0, LIMITS.sides);
        must(sides.length >= 2, 'Ein Würfel braucht mindestens zwei Seiten');
        die.sides = sides;
      }
      return { id: die.id };
    }
    case 'die.delete': {
      if (!isDM) deny();
      state.customDice = state.customDice.filter((d) => d.id !== action.id);
      return {};
    }
    default:
      return undefined;
  }
}

/** Wurf mit einem Spezialwürfel: Seiten zufällig, Summe nur, wenn alle Seiten Zahlen sind. */
function rollCustom(die, count) {
  const faces = Array.from({ length: count }, () => die.sides[crypto.randomInt(die.sides.length)]);
  const numeric = die.sides.every((s) => /^[+-]?\d+$/.test(s));
  return { faces, total: numeric ? faces.reduce((a, b) => a + Number(b), 0) : null };
}

// ---------------------------------------------------------------- Sichten

const faceOf = (deck, cardId) => {
  const t = deck && deck.cards.find((c) => c.id === cardId);
  return t ? { name: t.name, text: t.text, assetId: t.assetId } : { name: '?', text: '', assetId: null };
};
const backOf = (deck) => (deck ? { deckName: deck.name, color: deck.backColor, assetId: deck.backAssetId, size: deck.size } : { deckName: '?', color: '#555555', assetId: null, size: 1.5 });

/**
 * Karten für eine Sicht. seat = Platznummer, 'dm' oder null (Zuschauer).
 * usedAssets bekommt die Bilder, die diese Sicht braucht.
 */
function cardsView(state, seat, sceneId, usedAssets) {
  const dm = seat === 'dm';
  const me = dm ? 'dm' : seat ? String(seat) : null;
  const deckById = new Map(state.decks.map((d) => [d.id, d]));
  const use = (id) => { if (id) usedAssets.add(id); };
  const view = (c, visible) => {
    const deck = deckById.get(c.deckId);
    const back = backOf(deck); use(back.assetId);
    const out = { id: c.id, deckId: c.deckId, back };
    if (visible) { out.face = faceOf(deck, c.cardId); use(out.face.assetId); }
    return out;
  };
  const decks = state.decks.map((d) => {
    use(d.backAssetId);
    const top = d.discard[d.discard.length - 1];
    const base = {
      id: d.id, name: d.name, backColor: d.backColor, backAssetId: d.backAssetId, playersDraw: d.playersDraw, size: d.size,
      pileCount: d.pile.length, discardCount: d.discard.length,
      discardTop: top ? view({ ...top, deckId: d.id }, true) : null,
    };
    if (dm) {
      base.cards = d.cards;
      for (const t of d.cards) use(t.assetId);
    }
    return base;
  });
  const hands = {};
  const handCounts = {};
  for (const [h, list] of Object.entries(state.hands)) {
    handCounts[h] = list.length;
    if (dm || h === me) hands[h] = list.map((c) => view(c, true));
  }
  const table = state.cardTable
    .filter((c) => dm || c.sceneId === sceneId)
    .map((c) => ({ ...view(c, dm || c.faceUp || String(c.owner) === me), sceneId: c.sceneId, x: c.x, y: c.y, faceUp: !!c.faceUp, owner: c.owner }));
  return { decks, hands, handCounts, table, customDice: state.customDice };
}

module.exports = { emptyCardState, normalizeCards, applyCardAction, cardsView, rollCustom, LIMITS };
