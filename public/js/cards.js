// Karten und Stapel: eigene Hand, Stapel zum Ziehen, Karten auf dem Tisch (der Karte).
// Für DM und Spieler gleich; der DM sieht zusätzlich die Hände aller Spieler.
// Die Stapel selbst legt der DM unter „Inhalte → Karten“ an.

import { icon } from './icons.js';
import { h, toast, assetUrl, dialog } from './util.js';

/** Kleine Karte als HTML (Hand, Ablage, Vorschau). */
export function cardTile(state, c, { big = false, onclick = null, selected = false } = {}) {
  const face = c.face;
  const back = c.back || {};
  const img = (id) => { const u = id && assetUrl(state, id); return u ? h('img', { src: u, alt: '', loading: 'lazy', draggable: false }) : null; };
  const cls = `div.card-tile${big ? '.big' : ''}${face ? '.face' : '.back'}${selected ? '.selected' : ''}${onclick ? '.clickable' : ''}`;
  const attrs = { onclick, title: face ? face.name : back.deckName, role: onclick ? 'button' : null, tabindex: onclick ? 0 : null,
    onkeydown: onclick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onclick(e); } } : null };
  if (face) {
    return h(cls, attrs,
      face.assetId ? h('div.card-img', {}, img(face.assetId)) : null,
      h('b.card-name', { 'data-raw': '' }, face.name || ''),
      face.text ? h('div.card-text', { 'data-raw': '' }, face.text) : null);
  }
  return h(cls, { ...attrs, style: { background: back.color || '#7a2e22' } },
    back.assetId ? img(back.assetId) : h('span.card-deck', { 'data-raw': '' }, back.deckName || ''));
}

export class CardsUI {
  /**
   * opts: { isDM, act(action), session, mySeat(), getState(), sceneId() (Szene für „auf den Tisch“),
   *         viewCenter() → {x,y} Mitte des Kartenausschnitts }
   */
  constructor(opts) {
    this.opts = opts;
    this.open = false;
    this.badge = h('span.fab-badge.hidden');
    this.button = h('button.fab.cards-fab', { title: 'Karten', 'aria-label': 'Karten', onclick: () => this.toggle() }, icon('cards', 26), this.badge);
    this.panel = h('div.cards-panel.hidden', { role: 'dialog', 'aria-label': 'Karten' });
    document.body.append(this.button, this.panel);
    this.clickTimer = null;
  }

  get me() { return this.opts.isDM ? 'dm' : String(this.opts.mySeat()); }

  toggle(force) {
    this.open = force ?? !this.open;
    this.panel.classList.toggle('hidden', !this.open);
    this.button.classList.toggle('active', this.open);
    if (this.open) this.render();
  }

  update(state) {
    this.state = state;
    const n = ((state.hands || {})[this.me] || []).length;
    this.badge.textContent = String(n);
    this.badge.classList.toggle('hidden', !n);
    // Ohne Stapel und ohne Handkarten braucht es den Knopf nicht
    this.button.classList.toggle('hidden', !(state.decks || []).length && !n && !(state.table || []).length);
    if (this.open) this.render();
    if (this.detail) this.#refreshDetail();
  }

  holderName(hld) {
    if (hld === 'dm') return 'DM';
    const st = this.state;
    const seat = Number(hld);
    const ch = (st.characters || []).find((c) => c.seat === seat);
    const s = (st.seats || []).find((x) => x.seat === seat);
    return (ch && ch.name) || (s && s.playerName) || `Platz ${seat}`;
  }

  /** Mögliche Empfänger beim Weitergeben: DM und alle Plätze außer dem eigenen. */
  holders() {
    const seats = (this.state.seats || []).map((s) => String(s.seat));
    return ['dm', ...seats].filter((x) => x !== this.me);
  }

  async act(a) {
    const r = await this.opts.act(a);
    return r;
  }

  tableSpot() {
    const c = this.opts.viewCenter ? this.opts.viewCenter() : { x: 200, y: 200 };
    // leicht streuen, damit Karten nicht genau übereinander liegen
    return { x: Math.round(c.x + (Math.random() - 0.5) * 60), y: Math.round(c.y + (Math.random() - 0.5) * 40) };
  }

  render() {
    const st = this.state;
    if (!st) return;
    const myHand = (st.hands || {})[this.me] || [];
    const decks = st.decks || [];
    const head = h('div.cards-head', {}, h('b', {}, 'Karten'), h('button.icon', { title: 'Schließen', 'aria-label': 'Schließen', onclick: () => this.toggle(false) }, '×'));
    const handBox = h('section.cards-hand', {},
      h('h4', {}, `Deine Hand (${myHand.length})`),
      myHand.length
        ? h('div.card-row', {}, ...myHand.map((c) => cardTile(st, c, { onclick: () => this.openCard(c, 'hand', this.me) })))
        : h('p.hint', {}, decks.length ? 'Noch keine Karten. Zieh eine von einem Stapel.' : 'Der DM hat noch keine Kartenstapel angelegt.'));
    const deckBox = h('section.cards-decks', {}, h('h4', {}, 'Stapel'),
      ...decks.map((d) => {
        const canDraw = this.opts.isDM || d.playersDraw;
        const top = d.discardTop;
        return h('div.deck-row', {},
          cardTile(st, { back: { deckName: d.name, color: d.backColor, assetId: d.backAssetId } }),
          h('div.deck-info', {},
            h('b', { 'data-raw': '' }, d.name),
            h('span.hint', {}, `Stapel ${d.pileCount} · Ablage ${d.discardCount}`),
            h('div.row.wrap', {},
              canDraw ? h('button.small.primary', { disabled: !d.pileCount, dataset: { draw: d.id }, onclick: () => this.draw(d, { zone: 'hand', holder: this.me }) }, 'Ziehen') : h('span.hint', {}, 'Zieht nur der DM'),
              canDraw ? h('button.small', { disabled: !d.pileCount, title: 'Oberste Karte offen auf den Tisch', onclick: () => this.draw(d, { zone: 'table', faceUp: true, sceneId: this.opts.sceneId(), ...this.tableSpot() }) }, 'Aufdecken') : null,
              this.opts.isDM ? h('button.small', { disabled: !d.pileCount, title: 'Oberste Karte verdeckt auf den Tisch', onclick: () => this.draw(d, { zone: 'table', faceUp: false, sceneId: this.opts.sceneId(), ...this.tableSpot() }) }, 'Verdeckt hinlegen') : null)),
          top ? h('div.deck-discard', { title: 'Oberste Karte der Ablage' }, cardTile(st, top, { onclick: () => this.openCard(top, 'discard', null) })) : null);
      }));
    const others = [];
    if (this.opts.isDM) {
      // Hände aller Spieler, mit Vorderseiten
      for (const [hld, list] of Object.entries(st.hands || {})) {
        if (hld === 'dm' || !list.length) continue;
        others.push(h('div.other-hand', {}, h('b', { 'data-raw': '' }, `${this.holderName(hld)} (${list.length})`),
          h('div.card-row.small', {}, ...list.map((c) => cardTile(st, c, { onclick: () => this.openCard(c, 'hand', hld) })))));
      }
    } else {
      const counts = Object.entries(st.handCounts || {}).filter(([k, n]) => k !== this.me && n);
      if (counts.length) others.push(h('p.hint', { 'data-raw': '' }, counts.map(([k, n]) => `${this.holderName(k)}: ${n}`).join(' · ')));
    }
    this.panel.replaceChildren(...[head, handBox, deckBox,
      others.length ? h('section.cards-others', {}, h('h4', {}, this.opts.isDM ? 'Hände der Spieler' : 'Karten der anderen'), ...others) : null,
      h('p.hint.cards-tip', {}, 'Auf der Karte: Karte antippen für Aktionen, doppelt tippen zum Umdrehen, ziehen zum Verschieben.')].filter(Boolean));
  }

  async draw(deck, to) {
    const r = await this.act({ type: 'card.draw', deckId: deck.id, to });
    if (r && to.zone === 'hand') toast(`Gezogen von „${deck.name}“`);
  }

  // ------------------------------------------------------------ Karte auf dem Tisch

  /** Einfach antippen öffnet die Karte; doppelt tippen dreht sie nur um. */
  tableClick(c) {
    clearTimeout(this.clickTimer);
    this.clickTimer = setTimeout(() => this.openCard(c, 'table', c.owner), 260);
  }

  async tableFlip(c) {
    clearTimeout(this.clickTimer);
    if (!this.canHandle(c, 'table', c.owner)) return;
    await this.act({ type: 'card.flip', id: c.id });
  }

  tableMove(c, x, y) {
    this.act({ type: 'card.move', id: c.id, to: { zone: 'table', x, y } });
  }

  canDrag(c) { return this.opts.isDM || String(c.owner) === this.me; }

  canHandle(c, zone, holder) {
    if (this.opts.isDM) return zone !== 'discard';
    return (zone === 'hand' || zone === 'table') && String(holder) === this.me;
  }

  // ------------------------------------------------------------ Kartendetail mit Aktionen

  openCard(c, zone, holder) {
    this.closeDetail();
    this.detail = { id: c.id, zone, holder };
    this.detailEl = h('div.overlay.card-overlay', { onclick: (e) => { if (e.target === this.detailEl) this.closeDetail(); } });
    document.body.append(this.detailEl);
    this.#refreshDetail(c);
  }

  closeDetail() {
    if (this.detailEl) this.detailEl.remove();
    this.detailEl = null; this.detail = null;
  }

  /** Karte im aktuellen Zustand wiederfinden (sie kann inzwischen woanders liegen). */
  #find(id) {
    const st = this.state;
    for (const [hld, list] of Object.entries(st.hands || {})) { const c = list.find((x) => x.id === id); if (c) return { c, zone: 'hand', holder: hld }; }
    const t = (st.table || []).find((x) => x.id === id);
    if (t) return { c: t, zone: 'table', holder: t.owner };
    for (const d of st.decks || []) if (d.discardTop && d.discardTop.id === id) return { c: d.discardTop, zone: 'discard', holder: null };
    return null;
  }

  #refreshDetail(initial) {
    if (!this.detail || !this.detailEl) return;
    const found = this.#find(this.detail.id) || (initial ? { c: initial, zone: this.detail.zone, holder: this.detail.holder } : null);
    if (!found) { this.closeDetail(); return; }
    const { c, zone, holder } = found;
    const st = this.state;
    const can = this.canHandle(c, zone, holder);
    const move = async (to, msg) => { const r = await this.act({ type: 'card.move', id: c.id, to }); if (r) { if (msg) toast(msg); this.closeDetail(); } };
    const btn = (label, fn, cls = '') => h(`button.small${cls}`, { type: 'button', onclick: fn }, label);
    const actions = [];
    if (can && zone === 'hand') {
      actions.push(
        btn('Offen auf den Tisch', () => move({ zone: 'table', faceUp: true, sceneId: this.opts.sceneId(), ...this.tableSpot() }), '.primary'),
        btn('Verdeckt auf den Tisch', () => move({ zone: 'table', faceUp: false, sceneId: this.opts.sceneId(), ...this.tableSpot() })),
        btn('Ablegen', () => move({ zone: 'discard' }, 'Abgelegt')));
    }
    if (can && zone === 'table') {
      actions.push(
        btn(c.faceUp ? 'Verdecken' : 'Aufdecken', async () => { await this.act({ type: 'card.flip', id: c.id }); }, '.primary'),
        btn('Auf meine Hand', () => move({ zone: 'hand', holder: this.me })),
        btn('Ablegen', () => move({ zone: 'discard' }, 'Abgelegt')));
    }
    if (can && (zone === 'hand' || zone === 'table')) {
      const sel = h('select', { 'aria-label': 'An wen?' }, ...this.holders().map((x) => h('option', { value: x }, this.holderName(x))));
      actions.push(h('span.give', {}, sel, btn('Geben', () => move({ zone: 'hand', holder: sel.value }, `An ${this.holderName(sel.value)} gegeben`))));
    }
    if (this.opts.isDM && zone !== 'discard') {
      actions.push(btn('Oben auf den Stapel', () => move({ zone: 'pile' })), btn('Unter den Stapel', () => move({ zone: 'pile', bottom: true })));
    }
    const where = zone === 'hand' ? (holder === this.me ? 'Deine Hand' : `Hand von ${this.holderName(holder)}`)
      : zone === 'table' ? `Auf dem Tisch, ${c.faceUp ? 'offen' : 'verdeckt'}${String(c.owner) === this.me ? '' : ` · gehört ${this.holderName(String(c.owner))}`}`
        : 'Oberste Karte der Ablage';
    this.detailEl.replaceChildren(h('div.dialog.card-dialog', { role: 'dialog', 'aria-label': (c.face && c.face.name) || 'Karte' },
      cardTile(st, c, { big: true }),
      h('p.hint', { 'data-raw': '' }, `${where} · ${c.back ? c.back.deckName : ''}`),
      actions.length ? h('div.card-actions', {}, ...actions) : null,
      h('div.dialog-buttons', {}, h('button', { type: 'button', onclick: () => this.closeDetail() }, 'Schließen'))));
  }
}

// ---------------------------------------------------------------- DM: Stapel verwalten

/** Inhalt des Unterreiters „Inhalte → Karten“. */
export function deckManager(state, { act, pickImage }) {
  const decks = state.decks || [];
  const imgOptions = (current) => [h('option', { value: '' }, '– kein Bild –'),
    ...(state.assets || []).filter((a) => !a.purpose).map((a) => h('option', { value: a.id, selected: a.id === current }, a.name || a.file))];
  const editCard = async (deck, tpl) => {
    const r = await dialog({
      title: tpl ? 'Karte bearbeiten' : 'Neue Karte',
      fields: [
        { name: 'name', label: 'Name', value: tpl ? tpl.name : '' },
        { name: 'text', label: 'Text (optional)', type: 'textarea', value: tpl ? tpl.text : '' },
        { name: 'count', label: 'Wie oft im Stapel?', type: 'number', min: 0, max: 60, value: tpl ? tpl.count : 1 },
        { name: 'assetId', label: 'Bild (aus „Bilder“)', type: 'select', value: tpl ? tpl.assetId || '' : '', options: [{ value: '', label: '– kein Bild –' }, ...(state.assets || []).filter((a) => !a.purpose).map((a) => ({ value: a.id, label: a.name || a.file }))] },
      ],
      okText: tpl ? 'Speichern' : 'Hinzufügen',
    });
    if (!r) return;
    const card = { name: r.name, text: r.text, count: r.count ?? 1, assetId: r.assetId || null };
    if (tpl) await act({ type: 'deck.cardUpdate', deckId: deck.id, cardId: tpl.id, card });
    else await act({ type: 'deck.cardAdd', deckId: deck.id, card });
  };
  const out = [
    h('p.hint', {}, 'Eigene Kartenstapel, z. B. Beute, Ereignisse, Zauberkarten oder das Deck of Many Things. Karten ziehen, auf die Hand nehmen und auf den Tisch legen geht über den Knopf „Karten“ unten links.'),
    h('div.row.wrap', {}, h('button.small.primary', { onclick: async () => {
      const r = await dialog({ title: 'Neuer Stapel', fields: [{ name: 'name', label: 'Name', value: '' }], okText: 'Anlegen' });
      if (r) await act({ type: 'deck.create', name: r.name });
    } }, '+ Neuer Stapel')),
  ];
  for (const d of decks) {
    const total = (d.cards || []).reduce((n, c) => n + c.count, 0);
    out.push(h('fieldset.deck-box', { dataset: { deck: d.id } },
      h('legend', {}, icon('cards', 18), ' ', h('span', { 'data-raw': '' }, d.name)),
      h('div.row.wrap.deck-settings', {},
        h('label.field', {}, h('span', {}, 'Name'), h('input', { value: d.name, onchange: (e) => act({ type: 'deck.update', id: d.id, patch: { name: e.target.value } }) })),
        h('label.field.paint-color', {}, h('span', {}, 'Rückseite'), h('input', { type: 'color', value: d.backColor, onchange: (e) => act({ type: 'deck.update', id: d.id, patch: { backColor: e.target.value } }) })),
        h('label.field', {}, h('span', {}, 'Bild der Rückseite'), h('select', { onchange: (e) => act({ type: 'deck.update', id: d.id, patch: { backAssetId: e.target.value || null } }) }, ...imgOptions(d.backAssetId))),
        h('label.field', {}, h('span', {}, 'Kartengröße (Felder)'), h('input', { type: 'number', min: 0.5, max: 6, step: 0.5, value: d.size, onchange: (e) => act({ type: 'deck.update', id: d.id, patch: { size: Number(e.target.value) } }) })),
        h('label.check', {}, h('input', { type: 'checkbox', checked: d.playersDraw, onchange: (e) => act({ type: 'deck.update', id: d.id, patch: { playersDraw: e.target.checked } }) }), 'Spieler dürfen ziehen')),
      h('p.hint', {}, `${total} Karte(n) · im Stapel ${d.pileCount} · Ablage ${d.discardCount} · unterwegs ${Math.max(0, total - d.pileCount - d.discardCount)}`),
      h('ul.deck-cards', {}, ...(d.cards || []).map((c) => h('li', {},
        cardTile(state, { face: { name: c.name, text: '', assetId: c.assetId } }),
        h('span.deck-card-name', { 'data-raw': '' }, c.name),
        h('span.deck-card-count', { title: 'Anzahl im Stapel' }, `× ${c.count}`),
        h('button.icon', { title: 'Bearbeiten', 'aria-label': `${c.name} bearbeiten`, onclick: () => editCard(d, c) }, '✎'),
        h('button.icon', { title: 'Entfernen', 'aria-label': `${c.name} entfernen`, onclick: async () => {
          if (await dialog({ title: `„${c.name}“ entfernen?`, body: 'Alle Exemplare verschwinden auch von Händen und vom Tisch.', okText: 'Entfernen', danger: true })) act({ type: 'deck.cardRemove', deckId: d.id, cardId: c.id });
        } }, '×')))),
      h('div.row.wrap', {},
        h('button.small', { onclick: () => editCard(d, null) }, '+ Karte'),
        h('button.small', { onclick: async () => {
          const imgs = await pickImage();
          for (const a of imgs || []) await act({ type: 'deck.cardAdd', deckId: d.id, card: { name: a.name.replace(/\.[a-z0-9]+$/i, ''), assetId: a.id, count: 1 } });
          if (imgs && imgs.length) toast(`${imgs.length} Karte(n) aus Bildern angelegt`);
        } }, '+ Karten aus Bildern'),
        h('button.small', { onclick: () => act({ type: 'deck.shuffle', id: d.id }) }, 'Mischen'),
        h('button.small', { disabled: !d.discardCount, onclick: () => act({ type: 'deck.shuffle', id: d.id, withDiscard: true }) }, 'Ablage einmischen'),
        h('button.small', { onclick: async () => {
          if (await dialog({ title: 'Alle Karten zurück?', body: 'Alle Karten dieses Stapels kommen von Händen, Tisch und Ablage zurück und werden gemischt.', okText: 'Zurück und mischen' })) act({ type: 'deck.reset', id: d.id });
        } }, 'Alle zurück und mischen'),
        h('button.small.danger', { onclick: async () => {
          if (await dialog({ title: `Stapel „${d.name}“ löschen?`, body: 'Alle seine Karten verschwinden, auch von Händen und vom Tisch.', okText: 'Löschen', danger: true })) act({ type: 'deck.delete', id: d.id });
        } }, 'Löschen'))));
  }
  return out;
}
