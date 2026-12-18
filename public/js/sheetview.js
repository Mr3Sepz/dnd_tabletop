// Charakterbogen-Ansicht: alles auf einen Blick, im Aufbau eines klassischen Charakterbogens
// (eigenes Design, kein Nachbau des offiziellen Bogens). Klein im Reiter, groß in der Bildmitte.
// Die Werte kommen aus denselben Daten wie die anderen Reiter; Trefferpunkte, Todesrettungswürfe,
// Zauberplätze und Zähler lassen sich hier direkt ändern.

import { h } from './util.js';
import { SKILLS, modifier, proficiencyBonus, signed, effectiveAbilities } from './charsheet.js';
import { loadSrd, rulesDb, nameOf, featuresAt, classLevel, resolveFeature, ABILITY_LABEL, ABILITY_SHORT, EXTRA_LABEL, COUNTER_KEYS, RULESETS } from './rules.js';

const AB = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const skillShort = (k) => ABILITY_SHORT[(SKILLS.find((s) => s.key === k) || {}).ab] || '';

/** Regeltext mit **fett** als Absätze. */
function paras(text) {
  return String(text || '').split('\n').filter(Boolean).map((p) => h('p', {}, ...String(p).split(/(\*\*[^*]+\*\*)/).map((x) => (/^\*\*[^*]+\*\*$/.test(x) ? h('b', {}, x.slice(2, -2)) : x))));
}

export class SheetView {
  /**
   * opts: { onPatch(patch), canEdit, onCreate(), onLevelUp(), getState() }
   */
  constructor(container, opts) {
    this.container = container;
    this.opts = opts;
    this.big = null; // Overlay, wenn groß angezeigt
    this.db = null;
    this.srd = {}; // je Regelwerk, wird bei Bedarf geladen
  }

  /** Regelwerk des Charakters (2024 oder 2014). */
  get rules() { const r = this.c && this.c.build && this.c.build.rules; return RULESETS[r] ? r : 'srd52'; }

  update(c) {
    this.c = c;
    const r = this.rules;
    if (!this.srd[r] && !this.loading) {
      this.loading = r;
      loadSrd(r).then((d) => { this.srd[r] = d; this.loading = null; this.refresh(); }).catch(() => { this.srdFailed = true; this.loading = null; this.refresh(); });
    }
    this.refresh();
  }

  refresh() {
    if (!this.c) return;
    const st = this.opts.getState();
    const srd = this.srd[this.rules];
    this.db = srd ? rulesDb(srd, st.homebrew || {}) : null;
    const keep = this.container.querySelector('.csv-scroll')?.scrollTop;
    this.container.replaceChildren(this.render(false));
    if (keep) { const s = this.container.querySelector('.csv-scroll'); if (s) s.scrollTop = keep; }
    if (this.big) {
      const body = this.big.querySelector('.csv-scroll');
      const top = body ? body.scrollTop : 0;
      this.big.replaceChildren(this.render(true));
      const nb = this.big.querySelector('.csv-scroll'); if (nb) nb.scrollTop = top;
    }
  }

  open() {
    if (this.big) return;
    this.big = h('div.overlay.csv-overlay', { onclick: (e) => { if (e.target === this.big) this.close(); } });
    this.onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.overlay:not(.csv-overlay)')) this.close(); };
    document.addEventListener('keydown', this.onKey);
    document.body.append(this.big);
    this.refresh();
  }
  close() {
    if (!this.big) return;
    this.big.remove(); this.big = null;
    document.removeEventListener('keydown', this.onKey);
  }

  render(big) {
    const c = this.c; const st = this.opts.getState(); const db = this.db;
    const b = c.build || {};
    const cls = db ? db.byClass.get(b.classId) : null;
    const sub = db ? db.bySubclass.get(b.subclassId) : null;
    const species = db ? db.bySpecies.get(b.speciesId) : null;
    const bg = db ? db.byBackground.get(b.backgroundId) : null;
    const lvl = c.level || 1;
    const pb = proficiencyBonus(lvl);
    const { scores: ab, delta } = effectiveAbilities(c, st.effects || [], (st.initiative || {}).round || 1);
    const m = (k) => modifier(ab[k]);
    const ac = (c.stats || []).find((s) => /^(RK|AC|Rüstungsklasse)$/i.test(s.label));
    const speed = (c.stats || []).find((s) => /^(Bewegung|Speed)$/i.test(s.label));
    const alert = (b.feats || []).some((f) => f.id === 'alert');
    const edit = this.opts.canEdit;
    const patch = (p) => this.opts.onPatch(p);

    const head = h('div.csv-head', {},
      h('div.csv-name', {},
        h('b', { 'data-raw': '' }, c.name),
        h('span', { 'data-raw': '' }, [cls ? nameOf(cls) : b.className, `Stufe ${lvl}`, sub ? sub.name : b.subclassName].filter(Boolean).join(' · ')),
        h('span.hint', { 'data-raw': '' }, [species ? nameOf(species) : b.speciesName, b.lineageName, bg ? nameOf(bg) : b.backgroundName, b.rules ? `Regeln von ${RULESETS[this.rules].short}` : ''].filter(Boolean).join(' · '))),
      h('div.csv-tools', {},
        edit && this.opts.onCreate ? h('button.small', { type: 'button', onclick: () => this.opts.onCreate() }, b.classId || b.className ? 'Neu erstellen' : 'Charakter erstellen') : null,
        edit && this.opts.onLevelUp && lvl < 20 && (b.classId || b.className) ? h('button.small.primary', { type: 'button', onclick: () => this.opts.onLevelUp() }, 'Stufe aufsteigen') : null,
        big ? h('button.icon', { type: 'button', title: 'Schließen', 'aria-label': 'Schließen', onclick: () => this.close() }, '×')
          : h('button.small', { type: 'button', title: 'Bogen groß in der Bildmitte zeigen', onclick: () => this.open() }, '⤢ Groß')));

    if (!b.classId && !b.className && !big) {
      // Noch nicht erstellt: kurzer Hinweis, Bogen trotzdem anzeigen
      head.append(h('p.tip', {}, 'Mit „Charakter erstellen“ führt dich ein Assistent Schritt für Schritt durch Regelwerk (2024 oder 2014), Klasse, Spezies, Hintergrund, Attribute, Fertigkeiten, Zauber und Ausrüstung.'));
    }

    // Attribute
    const abilities = h('section.csv-abilities', {}, ...AB.map((k) => h('div.csv-ab', { title: ABILITY_LABEL[k] },
      h('span.csv-ab-name', {}, ABILITY_LABEL[k]), h('b.csv-ab-mod', {}, signed(m(k))), h(`span.csv-ab-score${delta[k] ? '.boosted' : ''}`, { title: delta[k] ? `durch Effekt ${signed(delta[k])}` : null }, String(ab[k])))));

    // Rettungswürfe, Fertigkeiten
    const dot = (n) => h(`span.csv-dot${n === 2 ? '.exp' : n ? '.on' : ''}`, { 'aria-label': n === 2 ? 'Expertise' : n ? 'geübt' : 'nicht geübt' });
    const saves = h('section.csv-box.csv-saves', {}, h('h4', {}, 'Rettungswürfe'),
      ...AB.map((k) => h('div.csv-line', {}, dot(c.saveProf[k] ? 1 : 0), h('b', {}, signed(m(k) + (c.saveProf[k] ? pb : 0))), h('span', {}, ABILITY_LABEL[k]))));
    const skills = h('section.csv-box.csv-skills', {}, h('h4', {}, 'Fertigkeiten'),
      ...SKILLS.map((s) => { const n = c.skills[s.key] || 0; return h('div.csv-line', {}, dot(n), h('b', {}, signed(m(s.ab) + n * pb)), h('span', {}, s.label), h('small', {}, skillShort(s.key))); }),
      h('div.csv-passive', {}, h('b', {}, String(10 + m('wis') + (c.skills.perception || 0) * pb)), h('span', {}, 'Passive Wahrnehmung')));

    // Kampfwerte
    const stat = (label, value, cls2 = '') => h(`div.csv-stat${cls2}`, {}, h('b', {}, value), h('span', {}, label));
    const hpInput = h('input', { type: 'number', min: 0, inputmode: 'numeric', placeholder: 'Betrag', 'aria-label': 'Betrag' });
    const amt = () => Math.max(0, Number(hpInput.value) || 0);
    const hp = h('section.csv-box.csv-hp', {}, h('h4', {}, 'Trefferpunkte'),
      h('div.csv-hp-row', {},
        h('div', {}, h('b.csv-hp-cur', {}, String(c.hp.cur)), h('span', {}, `/ ${c.hp.max}`)),
        c.hp.temp ? h('div.csv-temp', {}, `+${c.hp.temp} temporär`) : null),
      edit ? h('div.csv-hp-edit', {}, hpInput,
        h('button.small.danger', { type: 'button', onclick: () => { const n = amt(); if (!n) return; const fromTemp = Math.min(c.hp.temp, n); patch({ hp: { temp: c.hp.temp - fromTemp, cur: Math.max(0, c.hp.cur - (n - fromTemp)) } }); hpInput.value = ''; } }, 'Schaden'),
        h('button.small.ok', { type: 'button', onclick: () => { const n = amt(); if (!n) return; patch({ hp: { cur: Math.min(c.hp.max, c.hp.cur + n) } }); hpInput.value = ''; } }, 'Heilung')) : null,
      h('div.csv-hd', {}, h('span', {}, 'Trefferwürfel'), h('b', {}, `${lvl} × W${cls ? cls.hitDie : b.hitDie || '?'}`)),
      h('div.csv-death', {}, h('span', {}, 'Todesrettungswürfe'),
        ...['success', 'fail'].map((k) => h('span.csv-death-row', {}, h('small', {}, k === 'success' ? 'Erfolg' : 'Fehlschlag'),
          ...[1, 2, 3].map((i) => h(`button.csv-death-box${c.deathSaves[k] >= i ? '.on' : ''}${k === 'fail' ? '.fail' : ''}`, {
            type: 'button', disabled: !edit, 'aria-label': `${k === 'success' ? 'Erfolg' : 'Fehlschlag'} ${i}`,
            onclick: () => patch({ deathSaves: { ...c.deathSaves, [k]: c.deathSaves[k] >= i ? i - 1 : i } }),
          }))))));
    const combat = h('section.csv-combat', {},
      stat('Rüstungsklasse', ac ? ac.value : '–', '.csv-ac'),
      stat('Initiative', signed(m('dex') + (alert ? pb : 0))),
      stat('Bewegung', speed ? speed.value : b.speed ? `${b.speed} ft` : '–'),
      stat('Übungsbonus', signed(pb)),
      b.size ? stat('Größe', b.size) : null);

    // Angriffe
    const attacks = h('section.csv-box.csv-attacks', {}, h('h4', {}, 'Angriffe'),
      (c.weapons || []).length || (c.spells || []).some((s) => s.attack || s.damage)
        ? h('table', {}, h('tbody', {}, ...[...(c.weapons || []), ...(c.spells || []).filter((s) => s.attack || s.damage)].map((w) => h('tr', {},
          h('td', { 'data-raw': '' }, w.name), h('td', {}, w.attack || ''), h('td', { 'data-raw': '' }, w.damage || '')))))
        : h('p.hint', {}, 'Waffen und Angriffszauber trägst du im Reiter „Inventar“ bzw. „Charakter“ ein.'));

    // Zähler
    const counters = (c.counters || []).length ? h('section.csv-box.csv-counters', {}, h('h4', {}, 'Ressourcen'),
      ...(c.counters || []).map((k) => h('div.csv-counter', {}, h('span', { 'data-raw': '' }, k.name),
        edit ? h('button.icon', { type: 'button', 'aria-label': 'weniger', disabled: k.cur <= 0, onclick: () => patch({ counters: c.counters.map((x) => (x.id === k.id ? { ...x, cur: x.cur - 1 } : x)) }) }, '−') : null,
        h('b', {}, `${k.cur} / ${k.max}`),
        edit ? h('button.icon', { type: 'button', 'aria-label': 'mehr', disabled: k.cur >= k.max, onclick: () => patch({ counters: c.counters.map((x) => (x.id === k.id ? { ...x, cur: x.cur + 1 } : x)) }) }, '+') : null))) : null;

    // Merkmale
    const featureList = [];
    if (db && cls) {
      for (let l = 1; l <= lvl; l++) for (const f of featuresAt(db, cls, sub, l)) if (!/Subclass$/.test(f.name) || !sub) featureList.push({ ...f, tag: `${f.source === 'subclass' ? 'Unterkl.' : 'Klasse'} ${l}` });
    }
    if (db && species) {
      for (const t of species.traits) { const r = resolveFeature(db, t); if (r) featureList.push({ ...r, tag: 'Spezies' }); }
      const lin = species.lineages.find((x) => x.id === b.lineageId);
      if (lin) for (const t of lin.traits) { const r = resolveFeature(db, t); if (r) featureList.push({ ...r, tag: 'Abstammung' }); }
    }
    if (db && bg && bg.feature) featureList.push({ ...bg.feature, tag: 'Hintergrund' });
    // Talente; 2014 auch die gewählte Option eines Merkmals (z. B. Kampfstil)
    if (db) for (const f of b.feats || []) { const x = db.byFeat.get(f.id) || db.features[f.id]; if (x) featureList.push({ name: `${x.name}${f.note ? ` (${f.note})` : ''}`, text: x.text, tag: db.byFeat.get(f.id) ? 'Talent' : 'Klasse' }); }
    const lv = classLevel(cls, lvl);
    const extras = lv && lv.extra ? Object.entries(lv.extra).filter(([k]) => !COUNTER_KEYS[k]).map(([k, v]) => h('span.csv-chip', {}, `${EXTRA_LABEL[k] || k}: ${v}`)) : [];
    const features = h('section.csv-box.csv-features', {}, h('h4', {}, 'Merkmale und Talente'),
      extras.length ? h('div.csv-chips', {}, ...extras) : null,
      featureList.length ? h('div.csv-feature-list', {}, ...featureList.map((f) => h('details.csv-feature', {},
        h('summary', {}, h('span', { 'data-raw': '' }, f.name), h('small', {}, f.tag)), h('div.rule-text', { 'data-raw': '' }, ...paras(f.text)))))
        : h('p.hint', {}, this.srdFailed ? 'Regeldaten konnten nicht geladen werden.' : db ? 'Merkmale erscheinen hier, sobald der Charakter mit dem Assistenten erstellt ist.' : 'Lädt Regeldaten …'));
    const profs = cls || bg ? h('section.csv-box.csv-profs', {}, h('h4', {}, 'Übung mit'),
      h('p', { 'data-raw': '' }, [...new Set([...(cls ? cls.profs : []), b.tool].filter(Boolean).map((x) => x.replace(/^Tool: /, '')))].join(', '))) : null;

    // Zauber
    let spells = null;
    const sAbKey = b.spellAbility || (cls && cls.spellAbility);
    const hasSlots = (c.slots || []).some((s) => s.max > 0);
    if (sAbKey || hasSlots || (c.spells || []).length) {
      const sm = sAbKey ? m(sAbKey) : 0;
      const byLevel = new Map();
      for (const s of c.spells || []) {
        const data = db ? (s.ref ? db.bySpell.get(s.ref) : db.spells.find((x) => x.name.toLowerCase() === String(s.name).toLowerCase())) : null;
        const L = Number.isInteger(s.level) ? s.level : data ? data.level : -1;
        if (!byLevel.has(L)) byLevel.set(L, []);
        byLevel.get(L).push({ s, data });
      }
      spells = h('section.csv-box.csv-spells', {}, h('h4', {}, 'Zauber'),
        sAbKey ? h('div.csv-spell-stats', {},
          stat('Attribut', ABILITY_SHORT[sAbKey]), stat('Zauber-SG', String(8 + sm + pb)), stat('Angriff', signed(sm + pb))) : null,
        hasSlots ? h('div.csv-slots', {}, ...(c.slots || []).filter((s) => s.max > 0).map((s) => h('div.csv-slot', {}, h('span', {}, `Grad ${s.level}`),
          ...Array.from({ length: s.max }, (_, i) => {
            // Jeder Platz einzeln abgehakt (wie im Reiter „Charakter“)
            const marks = Array.from({ length: s.max }, (_, j) => (Array.isArray(s.marks) && s.marks.length ? !!s.marks[j] : j < s.used));
            return h(`button.csv-slot-box${marks[i] ? '.used' : ''}`, {
              type: 'button', disabled: !edit, 'aria-label': `Grad ${s.level}, Platz ${i + 1}${marks[i] ? ' verbraucht' : ''}`,
              onclick: () => { marks[i] = !marks[i]; patch({ slots: c.slots.map((x) => (x.level === s.level ? { ...x, marks, used: marks.filter(Boolean).length } : x)) }); },
            });
          })))) : null,
        ...[...byLevel.keys()].sort((a, z) => a - z).map((L) => h('div.csv-spell-group', {},
          h('h5', {}, L === 0 ? 'Zaubertricks' : L > 0 ? `Grad ${L}` : 'Weitere'),
          ...byLevel.get(L).map(({ s, data }) => (data
            ? h('details.csv-feature', {}, h('summary', {}, h('span', { 'data-raw': '' }, s.name), h('small', {}, [data.conc ? 'K' : '', data.ritual ? 'R' : '', data.range].filter(Boolean).join(' · '))),
              h('div.rule-text', { 'data-raw': '' }, h('p.hint', {}, `${data.school} · ${data.time} · ${data.range} · ${data.comp}${data.mat ? ` (${data.mat})` : ''} · ${data.dur}`), ...paras(data.text), ...(data.higher ? paras(data.higher) : [])))
            : h('div.csv-line', { 'data-raw': '' }, s.name, s.range ? h('small', {}, s.range) : null))))));
    }

    const conds = (c.conditions || []).length ? h('div.csv-chips.csv-conds', {}, ...(c.conditions || []).map((x) => h('span.csv-chip', { style: { borderColor: x.color } }, x.label))) : null;

    return h(`div.csv${big ? '.big' : ''}`, { role: big ? 'dialog' : null, 'aria-label': big ? `Charakterbogen ${c.name}` : null },
      head,
      h('div.csv-scroll', {},
        conds,
        h('div.csv-grid', {},
          h('div.csv-col.csv-col-a', {}, abilities, saves, skills),
          h('div.csv-col.csv-col-b', {}, combat, hp, attacks, counters),
          h('div.csv-col.csv-col-c', {}, features, profs)),
        spells,
        db && (cls || species || bg) ? h('p.csv-source', {}, `Regeltexte: ${RULESETS[this.rules].source} von Wizards of the Coast LLC, CC BY 4.0. Deutsche Begriffe: eigene Übersetzung.`) : null));
  }
}
