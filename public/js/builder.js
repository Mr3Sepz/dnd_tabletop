// Charakter-Assistent: Charakter erstellen (Stufe 1) und Stufenaufstieg, halbautomatisch nach SRD 5.2
// plus Homebrew. Rechnet Attribute, Trefferpunkte, Rüstungsklasse, Übungen, Zauberplätze und Zähler aus;
// was nicht automatisch geht, steht als Regeltext dabei. Ergebnis: ein Patch für den bestehenden Bogen.

import { h, toast } from './util.js';
import { SKILLS, signed } from './charsheet.js';
import { GLOSSARY } from './glossary.js';
import {
  loadSrd, rulesDb, nameOf, featuresAt, classLevel, isAsiFeature, isSubclassFeature, isExpertise, isFightingStyle, isEpicBoon,
  maxSpellLevel, classSpells, COUNTER_KEYS, EXTRA_LABEL, armorClass, hitPoints, ABILITY_LABEL, ABILITY_SHORT, CASTER_LABEL, resolveFeature,
  RULESETS, preparedCount,
} from './rules.js';

const AB = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const STANDARD = [15, 14, 13, 12, 10, 8];
const POINT_COST = { 8: 0, 9: 1, 10: 2, 11: 3, 12: 4, 13: 5, 14: 7, 15: 9 };
const mod = (v) => Math.floor(((Number(v) || 10) - 10) / 2);
const skillLabel = (k) => (SKILLS.find((s) => s.key === k) || { label: k }).label;
const SIZE_KEY = { Tiny: 'tiny', Small: 'small', Medium: 'medium', Large: 'large' };
const ARMOR_PROF = { 'light-armor': 'Light Armor', 'medium-armor': 'Medium Armor', 'heavy-armor': 'Heavy Armor', shields: 'Shields' };

/** Regeltext als aufklappbarer Block. */
function ruleText(title, text, open = false) {
  if (!text) return h('div.rule-title', {}, title);
  return h('details.rule', { open }, h('summary', {}, title), h('div.rule-text', { 'data-raw': '' }, ...String(text).split('\n').map((p) => h('p', {}, ...md(p)))));
}
/** **fett** aus dem SRD-Text als <b> darstellen. */
function md(p) {
  const out = [];
  String(p).split(/(\*\*[^*]+\*\*)/).forEach((part) => { if (/^\*\*[^*]+\*\*$/.test(part)) out.push(h('b', {}, part.slice(2, -2))); else if (part) out.push(part); });
  return out;
}

/** Ausrüstungsoptionen „(A) … (B) …“ in Teile zerlegen. */
function equipmentOptions(desc) {
  const parts = String(desc || '').replace(/^Choose A or B:\s*/i, '').split(/\(([a-c])\)\s*/i).filter((x) => x.trim());
  const opts = [];
  for (let i = 0; i < parts.length - 1; i += 2) opts.push({ key: parts[i].toUpperCase(), text: parts[i + 1].replace(/[;,]?\s*(or)?\s*$/i, '').trim() });
  return opts.length ? opts : desc ? [{ key: 'A', text: desc }] : [];
}
const goldIn = (text) => { const m = /(\d+)\s*GP/i.exec(text || ''); return m ? Number(m[1]) : 0; };

/** Waffen aus einem Ausrüstungstext (z. B. „2 Daggers, Shortsword“) erkennen. */
function weaponsIn(db, text) {
  const t = String(text || '').toLowerCase();
  return db.weapons.filter((w) => {
    const n = w.name.toLowerCase();
    return new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(s|es)?\\b`).test(t);
  });
}
function weaponEntry(w, abilities, prof) {
  const finesse = w.props.some((p) => /finesse/i.test(p));
  const ab = w.ranged ? 'dex' : finesse && mod(abilities.dex) > mod(abilities.str) ? 'dex' : 'str';
  const m = mod(abilities[ab]);
  return { name: w.name, attack: signed(m + prof), damage: `${w.damage}${m ? (m > 0 ? `+${m}` : `${m}`) : ''} ${w.type}`, ammo: null };
}

/** Zauber als Eintrag für den Reiter „Angriffe“ (Zauber) des Bogens. */
function spellEntry(s, abilityMod, prof) {
  const dc = 8 + abilityMod + prof;
  return {
    name: s.name, ref: s.id, level: s.level, range: s.range || '',
    attack: s.attack ? signed(abilityMod + prof) : /saving throw/i.test(s.text || '') ? `SG ${dc}` : '',
    damage: s.damage ? `${s.damage} ${s.damageType || ''}`.trim() : '',
  };
}

export class Builder {
  /**
   * opts: { character, state, onPatch(patch) → Promise, mode: 'create' | 'levelup' }
   */
  static async open(opts) {
    // Erstellen fragt zuerst nach dem Regelwerk; der Aufstieg nimmt das des Charakters
    const rules = opts.mode === 'create' ? null : ((opts.character.build || {}).rules || 'srd52');
    let db = null;
    if (rules) {
      try { db = rulesDb(await loadSrd(rules), opts.state.homebrew || {}); } catch { toast('Regeldaten konnten nicht geladen werden', 'error'); return; }
    }
    const b = new Builder(opts, db, rules);
    b.show();
  }

  /** Regelwerk wählen (nur beim Erstellen): Daten laden, bisherige Wahl zurücksetzen. */
  async setRules(rules) {
    try { this.db = rulesDb(await loadSrd(rules), this.opts.state.homebrew || {}); } catch { toast('Regeldaten konnten nicht geladen werden', 'error'); return; }
    if (this.rules !== rules) Object.assign(this.w, { classId: '', speciesId: '', lineageId: '', backgroundId: '', subclassId: '', skills: [], speciesSkills: [], expertise: [], originFeat: '', fightingStyle: '', cantrips: [], prepared: [], raceChoice: [], equip: {}, armorInit: false });
    this.rules = rules;
    this.update();
  }

  get is2014() { return this.rules === 'srd51'; }
  /** 2014 heißt die Spezies „Volk“. */
  get speciesLabel() { return this.is2014 ? 'Volk' : 'Spezies'; }

  constructor(opts, db, rules) {
    this.opts = opts;
    this.db = db;
    this.rules = rules;
    this.c = opts.character;
    const old = this.c.build || {};
    this.mode = opts.mode;
    this.prevRules = old.rules || '';
    if (this.mode === 'create') {
      this.w = {
        name: this.c.name || '', classId: old.classId || '', speciesId: old.speciesId || '', lineageId: old.lineageId || '', backgroundId: old.backgroundId || '',
        customClass: '', customSpecies: '', customBackground: '',
        method: 'standard', assign: { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 }, points: { str: 8, dex: 8, con: 8, int: 8, wis: 8, cha: 8 },
        manual: { ...this.c.abilities }, bgMode: '21', bgPlus2: '', bgPlus1: '', bgPlus111: [],
        skills: [], speciesSkills: [], expertise: [], originFeat: '', fightingStyle: '', size: '', subclassId: '', raceChoice: [],
        cantrips: [], prepared: [], equip: {}, armorId: '', shield: false,
      };
      this.steps = ['regeln', 'basis', 'attribute', 'fertigkeiten', 'zauber', 'ausruestung', 'fertig'];
    } else {
      this.w = { hpMode: 'avg', hpRoll: 0, subclassId: '', asiMode: 'asi', asi2: '', asi1a: '', asi1b: '', featId: '', expertise: [], fightingStyle: '', cantrips: [], prepared: [] };
      this.steps = ['aufstieg'];
    }
    this.step = 0;
  }

  get cls() { return this.db.byClass.get(this.mode === 'create' ? this.w.classId : (this.c.build || {}).classId) || null; }
  get species() { return this.db.bySpecies.get(this.mode === 'create' ? this.w.speciesId : (this.c.build || {}).speciesId) || null; }
  get background() { return this.db.byBackground.get(this.w.backgroundId) || null; }

  show() {
    this.el = h('div.overlay.builder-overlay');
    document.body.append(this.el);
    this.render();
  }
  close() { this.el.remove(); }

  /** Zauber-Schritt nur, wenn die Klasse auf Stufe 1 zaubert. */
  activeSteps() {
    if (this.mode !== 'create') return this.steps;
    if (!this.db) return this.steps;
    const lv = classLevel(this.cls, 1);
    return this.steps.filter((s) => s !== 'zauber' || (lv && (lv.cantrips || (lv.slots && lv.slots[0]))));
  }

  render() {
    const steps = this.activeSteps();
    const cur = steps[Math.min(this.step, steps.length - 1)];
    const titles = { regeln: 'Regelwerk', basis: `Klasse, ${this.speciesLabel}, Hintergrund`, attribute: 'Attributswerte', fertigkeiten: 'Fertigkeiten und Talente', zauber: 'Zauber', ausruestung: 'Ausrüstung und Rüstung', fertig: 'Zusammenfassung', aufstieg: 'Stufenaufstieg' };
    const body = this[`step_${cur}`]();
    const problem = this.problem(cur);
    const last = this.step >= steps.length - 1;
    const scrollTop = this.el.querySelector('.builder-body')?.scrollTop || 0;
    this.el.replaceChildren(h('div.builder', { role: 'dialog', 'aria-label': this.mode === 'create' ? 'Charakter erstellen' : 'Stufenaufstieg' },
      h('div.builder-head', {},
        h('div', {}, h('b', {}, this.mode === 'create' ? 'Charakter erstellen' : `Stufenaufstieg: ${this.c.name}`), h('div.hint', {}, titles[cur])),
        h('button.icon', { title: 'Schließen', 'aria-label': 'Schließen', onclick: () => this.close() }, '×')),
      steps.length > 1 ? h('ol.builder-steps', {}, ...steps.map((s, i) => h(`li${i === this.step ? '.active' : ''}${i < this.step ? '.done' : ''}`, {}, titles[s]))) : null,
      h('div.builder-body', {}, ...[].concat(body)),
      h('div.builder-foot', {},
        problem ? h('span.hint.builder-problem', {}, problem) : h('span'),
        this.step > 0 ? h('button', { type: 'button', onclick: () => { this.step--; this.render(); } }, 'Zurück') : null,
        last ? h('button.primary', { type: 'button', disabled: !!problem, onclick: () => this.apply() }, 'Übernehmen')
          : h('button.primary', { type: 'button', disabled: !!problem, onclick: () => { this.step++; this.render(); this.el.querySelector('.builder-body').scrollTop = 0; } }, 'Weiter'))));
    const bodyEl = this.el.querySelector('.builder-body');
    if (bodyEl && this.keepScroll) bodyEl.scrollTop = scrollTop;
    this.keepScroll = false;
  }

  /** Nach einer Änderung neu zeichnen, ohne nach oben zu springen. */
  update() { this.keepScroll = true; this.render(); }

  // ---------------------------------------------------------------- Werte

  /** Attribute nach Methode plus Hintergrund-Bonus (max. 20). */
  abilities() {
    const w = this.w;
    const base = w.method === 'standard' ? w.assign : w.method === 'points' ? w.points : w.manual;
    const out = {};
    for (const k of AB) out[k] = Number(base[k]) || 10;
    for (const [k, v] of Object.entries(this.bonus())) out[k] = Math.min(20, out[k] + v);
    return out;
  }
  /** Attributsboni: 2014 durch Volk und Untervolk (Halbelf: zwei frei), 2024 durch den Hintergrund. */
  bonus() {
    if (!this.is2014) return this.bgBonus();
    const sp = this.species;
    if (!sp || !sp.abilityBonuses) return this.bgBonus(); // eigenes/Homebrew-Volk: +2/+1 frei
    const out = { ...sp.abilityBonuses };
    const lin = sp.lineages.find((l) => l.id === this.w.lineageId);
    if (lin && lin.abilityBonuses) for (const [k, v] of Object.entries(lin.abilityBonuses)) out[k] = (out[k] || 0) + v;
    if (sp.abilityChoice) for (const k of this.w.raceChoice) out[k] = (out[k] || 0) + sp.abilityChoice.amount;
    return out;
  }
  /** 2014 mit SRD-Volk: feste Boni statt Hintergrund-Bonus. */
  racialFixed() { return this.is2014 && this.species && this.species.abilityBonuses; }
  bgBonus() {
    const w = this.w; const bonus = {};
    if (w.bgMode === '21') { if (w.bgPlus2) bonus[w.bgPlus2] = 2; if (w.bgPlus1 && w.bgPlus1 !== w.bgPlus2) bonus[w.bgPlus1] = (bonus[w.bgPlus1] || 0) + 1; }
    else for (const k of w.bgPlus111) bonus[k] = 1;
    return bonus;
  }
  bgAbilities() { const bg = this.background; return !this.is2014 && bg && bg.abilities && bg.abilities.length ? bg.abilities : AB; }
  pointsLeft() { return 27 - AB.reduce((n, k) => n + POINT_COST[this.w.points[k]], 0); }

  problem(step) {
    const w = this.w;
    if (this.mode === 'create') {
      if (step === 'regeln') return this.db && this.rules ? '' : 'Bitte ein Regelwerk wählen.';
      if (step === 'basis') {
        if (!w.name.trim()) return 'Bitte einen Namen eingeben.';
        if (!w.classId && !w.customClass.trim()) return 'Bitte eine Klasse wählen.';
        if (!w.speciesId && !w.customSpecies.trim()) return 'Bitte eine Spezies wählen.';
        if (this.species && this.species.lineages.length && !w.lineageId) return 'Bitte eine Abstammung wählen.';
        if (!w.backgroundId && !w.customBackground.trim()) return 'Bitte einen Hintergrund wählen.';
        if (this.cls && this.cls.subclassLevel === 1 && this.db.subclasses.some((x) => x.class === this.cls.id) && !w.subclassId) return 'Bitte eine Unterklasse wählen.';
      }
      if (step === 'attribute') {
        if (w.method === 'standard' && [...Object.values(w.assign)].sort((a, b) => b - a).join() !== STANDARD.join()) return 'Jeder Wert der Standardreihe nur einmal.';
        if (w.method === 'points' && this.pointsLeft() < 0) return 'Zu viele Punkte ausgegeben.';
        if (this.racialFixed()) {
          const ch = this.species.abilityChoice;
          if (ch && w.raceChoice.length !== ch.choose) return `${this.speciesLabel}: ${ch.choose} Attribute mit je +${ch.amount} wählen.`;
        } else {
          if (w.bgMode === '21' && (!w.bgPlus2 || !w.bgPlus1 || w.bgPlus2 === w.bgPlus1)) return 'Bonus: +2 und +1 auf zwei verschiedene Attribute.';
          if (w.bgMode === '111' && w.bgPlus111.length !== 3) return 'Bonus: drei Attribute mit je +1 wählen.';
        }
      }
      if (step === 'fertigkeiten') {
        const cls = this.cls;
        if (cls && w.skills.length !== cls.skillChoose) return `Noch ${cls.skillChoose - w.skills.length} Klassen-Fertigkeit(en) wählen.`;
        const sc = this.species && this.species.choices && this.species.choices.skills;
        if (sc && w.speciesSkills.length !== sc.choose) return 'Fertigkeit der Spezies wählen.';
        if (this.levelOneHas(isExpertise) && w.expertise.length !== 2) return 'Zwei Fertigkeiten für Expertise wählen.';
        if (this.species && this.species.choices && this.species.choices.feat && !w.originFeat) return 'Herkunftstalent der Spezies wählen.';
        if (this.levelOneHas(isFightingStyle) && !w.fightingStyle) return 'Kampfstil wählen.';
      }
      if (step === 'zauber') {
        const lv = classLevel(this.cls, 1);
        if (lv && w.cantrips.length > (lv.cantrips || 0)) return 'Zu viele Zaubertricks.';
        if (lv && w.prepared.length > preparedCount(this.cls, 1, this.abilities())) return 'Zu viele Zauber.';
      }
      return '';
    }
    // Aufstieg
    const lvl = (this.c.level || 1) + 1;
    if (lvl > 20) return 'Stufe 20 ist das Maximum.';
    const feats = featuresAt(this.db, this.cls, null, lvl);
    if (this.subclassDue(lvl) && !w.subclassId) return 'Bitte eine Unterklasse wählen.';
    if (feats.some((f) => isAsiFeature(f) || isEpicBoon(f))) {
      if (w.asiMode === 'asi' && !w.asi2 && !(w.asi1a && w.asi1b && w.asi1a !== w.asi1b)) return 'Attribute erhöhen: +2 auf eines oder +1 auf zwei verschiedene.';
      if (w.asiMode === 'feat' && !w.featId) return 'Bitte ein Talent wählen.';
    }
    if (feats.some(isExpertise) && w.expertise.length !== 2) return 'Zwei Fertigkeiten für Expertise wählen.';
    if (feats.some(isFightingStyle) && !w.fightingStyle) return 'Kampfstil wählen.';
    return '';
  }

  levelOneHas(test) { return featuresAt(this.db, this.cls, null, 1).some(test); }

  /** Kommt auf dieser Stufe die Unterklasse (und gibt es welche)? */
  subclassDue(lvl) {
    const cls = this.cls;
    if (!cls || (this.c.build || {}).subclassId) return false;
    if (!this.db.subclasses.some((x) => x.class === cls.id)) return false;
    return lvl === cls.subclassLevel || featuresAt(this.db, cls, null, lvl).some(isSubclassFeature);
  }

  // ---------------------------------------------------------------- Schritt: Regelwerk

  step_regeln() {
    const opt = (key, title, text) => h(`button.rules-choice${this.rules === key ? '.active' : ''}`, { type: 'button', dataset: { rules: key }, 'aria-pressed': String(this.rules === key), onclick: () => this.setRules(key) },
      h('b', {}, title), h('span.hint', {}, RULESETS[key].doc), h('span', {}, text));
    return [
      h('p', {}, 'Mit welchen Regeln spielt ihr? Frag im Zweifel deinen DM.'),
      h('div.rules-choices', {},
        opt('srd52', 'Regeln von 2024', 'Die aktuellen Regeln. Attributsboni kommen vom Hintergrund, jeder Hintergrund bringt ein Talent mit, alle Klassen wählen die Unterklasse auf Stufe 3. Frei verfügbar: 12 Klassen, 9 Spezies, 4 Hintergründe, 17 Talente, 339 Zauber.'),
        opt('srd51', 'Regeln von 2014', 'Die bisherigen Regeln. Attributsboni kommen vom Volk (z. B. Zwerg +2 Konstitution), Kleriker, Zauberer und Hexenmeister wählen ihre Unterklasse schon auf Stufe 1. Frei verfügbar: 12 Klassen, 9 Völker mit Untervölkern, 1 Hintergrund, 1 Talent, 319 Zauber.')),
      this.prevRules && this.prevRules !== this.rules && this.rules ? h('p.tip', {}, `Dieser Charakter wurde bisher nach den ${RULESETS[this.prevRules].label} gebaut.`) : null,
      h('p.hint', {}, 'Beide Regelwerke sind frei lizenziert (CC BY 4.0) und enthalten nur einen Teil der Bücher. Was fehlt, kann der DM als Homebrew anlegen; es steht in beiden Regelwerken zur Wahl.'),
    ];
  }

  // ---------------------------------------------------------------- Schritte: Erstellen

  step_basis() {
    const w = this.w; const db = this.db;
    const sel = (label, value, items, onchange, custom) => h('label.field', {}, h('span', {}, label),
      h('select', { onchange: (e) => onchange(e.target.value) },
        h('option', { value: '' }, '– wählen –'),
        ...items.map((x) => h('option', { value: x.id, selected: x.id === value }, `${nameOf(x)}${x.homebrew ? ' · Homebrew' : ''}`)),
        h('option', { value: '__custom', selected: value === '__custom' }, 'Eigene Eingabe …')),
      value === '__custom' ? h('input', { placeholder: 'Name', value: custom.get(), oninput: (e) => custom.set(e.target.value) }) : null);
    const cls = this.cls; const sp = this.species; const bg = this.background;
    return [
      h('p.hint', {}, 'Wähle, was du spielen willst. Unter jeder Wahl steht, was sie bedeutet. Fehlt etwas, nimm „Eigene Eingabe“; dann rechnet der Assistent dort nichts aus.'),
      h('label.field', {}, h('span', {}, 'Name'), h('input', { value: w.name, oninput: (e) => { w.name = e.target.value; }, onchange: () => this.update() })),
      sel('Klasse', w.classId || (w.customClass ? '__custom' : ''), db.classes, (v) => { w.classId = v === '__custom' ? '' : v; if (v === '__custom') w.customClass = w.customClass || ' '; else w.customClass = ''; w.skills = []; w.expertise = []; w.cantrips = []; w.prepared = []; w.fightingStyle = ''; this.update(); },
        { get: () => w.customClass.trim(), set: (v) => { w.customClass = v; } }),
      cls ? h('div.builder-card', {},
        h('div.facts', {},
          h('span', {}, `Trefferwürfel W${cls.hitDie}`),
          h('span', {}, `Wichtigstes Attribut: ${cls.primary.map((k) => ABILITY_LABEL[k]).join(' oder ')}`),
          h('span', {}, `Rettungswürfe: ${cls.saves.map((k) => ABILITY_LABEL[k]).join(', ')}`),
          h('span', {}, CASTER_LABEL[cls.caster] || '')),
        h('p.hint', { 'data-raw': '' }, `Übung: ${cls.profs.join(', ')}`),
        ...featuresAt(db, cls, null, 1).map((f) => ruleText(`Stufe 1: ${f.name}`, f.text))) : null,
      cls && cls.subclassLevel === 1 ? this.subclassPicker(cls) : null,
      sel(this.speciesLabel, w.speciesId || (w.customSpecies ? '__custom' : ''), db.species, (v) => { w.speciesId = v === '__custom' ? '' : v; w.lineageId = ''; w.speciesSkills = []; w.originFeat = ''; w.raceChoice = []; if (v === '__custom') w.customSpecies = w.customSpecies || ' '; else w.customSpecies = ''; this.update(); },
        { get: () => w.customSpecies.trim(), set: (v) => { w.customSpecies = v; } }),
      sp ? h('div.builder-card', {},
        h('div.facts', {}, h('span', {}, `Größe: ${sp.size}`), h('span', {}, `Bewegung: ${sp.speed} ft (${Math.round(sp.speed * 0.3 * 10) / 10} m)`)),
        sp.abilityBonuses ? h('div.facts', {}, h('span', {}, `Attributsboni: ${Object.entries(sp.abilityBonuses).map(([k, v]) => `${ABILITY_LABEL[k]} +${v}`).join(', ')}${sp.abilityChoice ? `, dazu ${sp.abilityChoice.choose}× +${sp.abilityChoice.amount} nach Wahl` : ''}`)) : null,
        sp.lineages.length ? h('label.field', {}, h('span', {}, this.is2014 ? 'Untervolk' : 'Abstammung'), h('select', { onchange: (e) => { w.lineageId = e.target.value; this.update(); } },
          h('option', { value: '' }, '– wählen –'), ...sp.lineages.map((l) => h('option', { value: l.id, selected: l.id === w.lineageId }, l.name)))) : null,
        /or/i.test(sp.size) ? h('label.field', {}, h('span', {}, 'Größe'), h('select', { onchange: (e) => { w.size = e.target.value; } },
          ...['Medium', 'Small'].map((s) => h('option', { value: s, selected: (w.size || 'Medium') === s }, s)))) : null,
        ...this.speciesTraits().map((t) => ruleText(t.name, t.text))) : null,
      sel('Hintergrund', w.backgroundId || (w.customBackground ? '__custom' : ''), db.backgrounds, (v) => { w.backgroundId = v === '__custom' ? '' : v; w.bgPlus2 = ''; w.bgPlus1 = ''; w.bgPlus111 = []; if (v === '__custom') w.customBackground = w.customBackground || ' '; else w.customBackground = ''; this.update(); },
        { get: () => w.customBackground.trim(), set: (v) => { w.customBackground = v; } }),
      bg ? h('div.builder-card', {},
        h('div.facts', {},
          bg.abilities.length ? h('span', {}, `Attribute: ${bg.abilities.map((k) => ABILITY_LABEL[k]).join(', ')}`) : null,
          h('span', {}, `Fertigkeiten: ${bg.skills.map(skillLabel).join(', ')}`),
          bg.tool ? h('span', { 'data-raw': '' }, `Werkzeug: ${bg.tool}`) : null),
        this.featBlock(bg.feat, bg.featNote),
        bg.feature ? ruleText(`Merkmal: ${bg.feature.name}`, bg.feature.text) : null) : null,
    ];
  }

  /** Unterklasse wählen (2014 bei manchen Klassen schon auf Stufe 1, sonst beim Aufstieg). */
  subclassPicker(cls) {
    const w = this.w;
    const subs = this.db.subclasses.filter((s) => s.class === cls.id);
    return h('div', {}, h('h4', {}, 'Unterklasse wählen'),
      subs.length ? h('div.choice-list', {}, ...subs.map((s) => h('label.radio.choice', {},
        h('input', { type: 'radio', name: 'subclass', checked: w.subclassId === s.id, onchange: () => { w.subclassId = s.id; this.update(); } }),
        h('span', {}, h('b', { 'data-raw': '' }, `${s.name}${s.homebrew ? ' · Homebrew' : ''}`), s.summary ? h('span.hint', { 'data-raw': '' }, ` – ${s.summary}`) : null),
        ruleText('Mehr', [s.text, ...(s.features || []).filter((f) => Number(f.level) <= Math.max(cls.subclassLevel, (this.c.level || 1) + (this.mode === 'create' ? 0 : 1))).map((f) => `**${f.name}** (Stufe ${f.level}). ${f.text}`)].filter(Boolean).join('\n'))))) : h('p.hint', {}, 'Für diese Klasse gibt es keine Unterklasse in den Regeldaten. Der DM kann eine als Homebrew anlegen.'));
  }

  speciesTraits() {
    const sp = this.species; if (!sp) return [];
    const out = sp.traits.map((t) => resolveFeature(this.db, t)).filter(Boolean);
    const lin = sp.lineages.find((l) => l.id === this.w.lineageId);
    if (lin) out.push(...lin.traits.map((t) => resolveFeature(this.db, t)).filter(Boolean));
    return out;
  }

  featBlock(featId, note) {
    const f = this.db.byFeat.get(featId);
    return f ? ruleText(`Herkunftstalent: ${f.name}${note ? ` (${note})` : ''}`, f.text) : null;
  }

  step_attribute() {
    const w = this.w;
    const cls = this.cls;
    const method = (key, label) => h(`button.small${w.method === key ? '.primary' : ''}`, { type: 'button', onclick: () => { w.method = key; this.update(); } }, label);
    let table;
    if (w.method === 'standard') {
      table = AB.map((k) => h('label.field.ab-row', {}, h('span', {}, ABILITY_LABEL[k]),
        h('select', { onchange: (e) => { const v = Number(e.target.value); const other = AB.find((x) => x !== k && w.assign[x] === v); if (other) w.assign[other] = w.assign[k]; w.assign[k] = v; this.update(); } },
          ...STANDARD.map((v) => h('option', { value: v, selected: w.assign[k] === v }, String(v))))));
    } else if (w.method === 'points') {
      table = [h('p.hint', {}, `Noch ${this.pointsLeft()} von 27 Punkten. 8 kostet nichts, 13 kostet 5, 14 kostet 7, 15 kostet 9.`),
        ...AB.map((k) => h('div.field.ab-row', {}, h('span', {}, ABILITY_LABEL[k]),
          h('span.stepper', {}, h('button.icon', { type: 'button', disabled: w.points[k] <= 8, onclick: () => { w.points[k]--; this.update(); } }, '−'),
            h('b', {}, String(w.points[k])),
            h('button.icon', { type: 'button', disabled: w.points[k] >= 15 || POINT_COST[w.points[k] + 1] - POINT_COST[w.points[k]] > this.pointsLeft(), onclick: () => { w.points[k]++; this.update(); } }, '+'))))];
    } else {
      table = [h('p.hint', {}, 'Zum Beispiel gewürfelt (4W6, den niedrigsten weglassen) oder vom DM vorgegeben.'),
        ...AB.map((k) => h('label.field.ab-row', {}, h('span', {}, ABILITY_LABEL[k]), h('input', { type: 'number', min: 3, max: 20, value: w.manual[k], onchange: (e) => { w.manual[k] = Number(e.target.value); this.update(); } })))];
    }
    const bgAb = this.bgAbilities();
    const final = this.abilities();
    const pick = (value, onchange, exclude) => h('select', { onchange: (e) => { onchange(e.target.value); this.update(); } },
      h('option', { value: '' }, '–'), ...bgAb.filter((k) => k !== exclude).map((k) => h('option', { value: k, selected: k === value }, ABILITY_LABEL[k])));
    return [
      cls ? h('p.tip', {}, `Tipp: Als ${nameOf(cls)} brauchst du vor allem ${cls.primary.map((k) => ABILITY_LABEL[k]).join(' oder ')}. Gib dort den höchsten Wert hin, danach Konstitution (mehr Trefferpunkte).`) : null,
      h('div.row.wrap', {}, method('standard', 'Standardreihe'), method('points', 'Punktekauf'), method('manual', 'Eigene Werte')),
      h('div.ab-table', {}, ...table),
      ...(this.racialFixed() ? this.racialBonusBlock() : [
      h('h4', {}, this.is2014 ? `Bonus durch das ${this.speciesLabel} (frei verteilen)` : 'Bonus durch den Hintergrund'),
      h('div.row.wrap', {},
        h(`button.small${w.bgMode === '21' ? '.primary' : ''}`, { type: 'button', onclick: () => { w.bgMode = '21'; this.update(); } }, '+2 und +1'),
        h(`button.small${w.bgMode === '111' ? '.primary' : ''}`, { type: 'button', onclick: () => { w.bgMode = '111'; this.update(); } }, '+1, +1, +1')),
      w.bgMode === '21'
        ? h('div.row.wrap', {}, h('label.field', {}, h('span', {}, '+2'), pick(w.bgPlus2, (v) => { w.bgPlus2 = v; })), h('label.field', {}, h('span', {}, '+1'), pick(w.bgPlus1, (v) => { w.bgPlus1 = v; }, w.bgPlus2)))
        : h('div.row.wrap', {}, ...bgAb.map((k) => h('label.check', {}, h('input', { type: 'checkbox', checked: w.bgPlus111.includes(k), onchange: (e) => { w.bgPlus111 = e.target.checked ? [...w.bgPlus111, k] : w.bgPlus111.filter((x) => x !== k); this.update(); } }), ABILITY_LABEL[k])))]),
      h('div.ab-result', {}, ...AB.map((k) => h('div.ab-box', {}, h('span.ab-short', {}, ABILITY_SHORT[k]), h('b', {}, signed(mod(final[k]))), h('span.ab-score', {}, String(final[k]))))),
    ];
  }

  /** 2014: feste Attributsboni des Volks, beim Halbelf zwei weitere nach Wahl. */
  racialBonusBlock() {
    const w = this.w; const sp = this.species;
    const lin = sp.lineages.find((l) => l.id === w.lineageId);
    const list = [...Object.entries(sp.abilityBonuses), ...(lin && lin.abilityBonuses ? Object.entries(lin.abilityBonuses) : [])];
    const ch = sp.abilityChoice;
    return [
      h('h4', {}, `Bonus durch das ${this.speciesLabel}`),
      h('p', { 'data-raw': '' }, list.map(([k, v]) => `${ABILITY_LABEL[k]} +${v}`).join(', ')),
      ch ? h('div', {}, h('p.hint', {}, `Dazu ${ch.choose} Attribute mit je +${ch.amount}:`), h('div.row.wrap', {}, ...ch.from.map((k) => {
        const on = w.raceChoice.includes(k);
        return h('label.check', {}, h('input', { type: 'checkbox', checked: on, disabled: !on && w.raceChoice.length >= ch.choose,
          onchange: (e) => { w.raceChoice = e.target.checked ? [...w.raceChoice, k] : w.raceChoice.filter((x) => x !== k); this.update(); } }), ABILITY_LABEL[k]);
      }))) : null,
    ];
  }

  /** Fertigkeiten, die schon feststehen (Hintergrund, 2014 auch das Volk, z. B. Elf: Wahrnehmung). */
  fixedSkills() { return [...new Set([...(this.background ? this.background.skills : []), ...(this.species && this.species.skills ? this.species.skills : [])])]; }

  step_fertigkeiten() {
    const w = this.w; const cls = this.cls; const sp = this.species; const db = this.db;
    const fixed = this.fixedSkills();
    const out = [];
    if (fixed.length) out.push(h('p', {}, h('b', {}, this.species && this.species.skills ? `Von Hintergrund und ${this.speciesLabel}: ` : 'Vom Hintergrund: '), fixed.map(skillLabel).join(', ')));
    if (cls) {
      out.push(h('h4', {}, `Klasse: ${cls.skillChoose} Fertigkeit(en) wählen`),
        h('div.check-grid', {}, ...cls.skillFrom.map((k) => {
          const have = fixed.includes(k);
          const on = w.skills.includes(k);
          return h('label.check', {}, h('input', { type: 'checkbox', checked: on || have, disabled: have || (!on && w.skills.length >= cls.skillChoose),
            onchange: (e) => { w.skills = e.target.checked ? [...w.skills, k] : w.skills.filter((x) => x !== k); w.expertise = w.expertise.filter((x) => this.proficient().includes(x)); this.update(); } }), skillLabel(k));
        })));
    }
    const sc = sp && sp.choices && sp.choices.skills;
    if (sc) {
      out.push(h('h4', {}, `${this.speciesLabel}: ${sc.choose} Fertigkeit(en) wählen`),
        h('div.check-grid', {}, ...sc.from.map((k) => {
          const have = fixed.includes(k) || w.skills.includes(k);
          const on = w.speciesSkills.includes(k);
          return h('label.check', {}, h('input', { type: 'checkbox', checked: on, disabled: have || (!on && w.speciesSkills.length >= sc.choose),
            onchange: (e) => { w.speciesSkills = e.target.checked ? [...w.speciesSkills, k] : w.speciesSkills.filter((x) => x !== k); this.update(); } }), skillLabel(k));
        })));
    }
    if (this.levelOneHas(isExpertise)) out.push(this.expertisePicker(this.proficient()));
    if (sp && sp.choices && sp.choices.feat) {
      const list = db.feats.filter((f) => f.type === 'origin');
      out.push(h('h4', {}, 'Herkunftstalent der Spezies'), h('select', { onchange: (e) => { w.originFeat = e.target.value; this.update(); } },
        h('option', { value: '' }, '– wählen –'), ...list.map((f) => h('option', { value: f.id, selected: f.id === w.originFeat }, f.name))),
      w.originFeat ? ruleText(db.byFeat.get(w.originFeat).name, db.byFeat.get(w.originFeat).text, true) : null);
    }
    if (this.levelOneHas(isFightingStyle)) out.push(this.stylePicker());
    if (this.background) out.push(this.featBlock(this.background.feat, this.background.featNote));
    if (!out.length) out.push(h('p.hint', {}, 'Bei eigener Klasse oder eigenem Hintergrund trägst du Fertigkeiten später im Reiter „Attribute“ ein.'));
    return out;
  }

  /** Alle geübten Fertigkeiten (für Expertise). */
  proficient() {
    if (this.mode === 'create') return [...new Set([...this.fixedSkills(), ...this.w.skills, ...this.w.speciesSkills])];
    return Object.entries(this.c.skills || {}).filter(([, v]) => v >= 1).map(([k]) => k);
  }

  expertisePicker(pool) {
    const w = this.w;
    const done = this.mode === 'levelup' ? Object.entries(this.c.skills || {}).filter(([, v]) => v === 2).map(([k]) => k) : [];
    return h('div', {}, h('h4', {}, 'Expertise: zwei geübte Fertigkeiten (doppelter Übungsbonus)'),
      pool.length ? h('div.check-grid', {}, ...pool.filter((k) => !done.includes(k)).map((k) => {
        const on = w.expertise.includes(k);
        return h('label.check', {}, h('input', { type: 'checkbox', checked: on, disabled: !on && w.expertise.length >= 2,
          onchange: (e) => { w.expertise = e.target.checked ? [...w.expertise, k] : w.expertise.filter((x) => x !== k); this.update(); } }), skillLabel(k));
      })) : h('p.hint', {}, 'Erst Fertigkeiten wählen.'));
  }

  stylePicker(level = 1) {
    const w = this.w;
    const feature = featuresAt(this.db, this.cls, null, level).find((f) => isFightingStyle(f) && f.ref && this.db.features[f.ref] && this.db.features[f.ref].options);
    const list = feature
      ? this.db.features[feature.ref].options.map((id) => ({ id, name: (this.db.features[id] || { name: id }).name.replace(/^Fighting Style: /, ''), text: (this.db.features[id] || {}).text || '' }))
      : this.db.feats.filter((f) => f.type === 'fighting-style');
    this.styleList = list;
    const f = list.find((x) => x.id === w.fightingStyle);
    return h('div', {}, h('h4', {}, 'Kampfstil'), h('select', { onchange: (e) => { w.fightingStyle = e.target.value; this.update(); } },
      h('option', { value: '' }, '– wählen –'), ...list.map((x) => h('option', { value: x.id, selected: x.id === w.fightingStyle }, x.name))),
    f ? ruleText(f.name, f.text, true) : null);
  }

  spellPicker(cls, level, newCantrips, newPrepared, known = []) {
    const w = this.w; const db = this.db;
    const maxLvl = maxSpellLevel(cls, level);
    const list = classSpells(db, cls, maxLvl).filter((s) => !known.includes(s.id));
    const group = (title, items, key, limit) => h('div.spell-pick', {},
      h('h4', {}, `${title}: ${w[key].length} von ${limit}`),
      ...items.map((s) => {
        const on = w[key].includes(s.id);
        return h('div.spell-option', {},
          h('label.check', {}, h('input', { type: 'checkbox', checked: on, disabled: !on && w[key].length >= limit,
            onchange: (e) => { w[key] = e.target.checked ? [...w[key], s.id] : w[key].filter((x) => x !== s.id); this.update(); } }),
          h('span', { 'data-raw': '' }, `${s.name}${s.level ? ` (Grad ${s.level})` : ''}${s.conc ? ' · K' : ''}${s.ritual ? ' · R' : ''}`)),
          ruleText('Regeltext', `${s.time} · ${s.range} · ${s.comp}${s.mat ? ` (${s.mat})` : ''} · ${s.dur}\n${s.text}${s.higher ? `\n${s.higher}` : ''}`));
      }));
    const out = [];
    if (newCantrips > 0) out.push(group('Zaubertricks', list.filter((s) => s.level === 0), 'cantrips', newCantrips));
    if (newPrepared > 0) out.push(group(`${cls.prepares || !this.is2014 ? 'Vorbereitete' : 'Bekannte'} Zauber bis Grad ${maxLvl}`, list.filter((s) => s.level > 0), 'prepared', newPrepared));
    if (!out.length) out.push(h('p.hint', {}, 'Auf dieser Stufe kommen keine neuen Zauber dazu. Vorbereitete Zauber tauschen geht nach einer langen Rast im Reiter „Angriffe“.'));
    return out;
  }

  step_zauber() {
    const cls = this.cls;
    const lv = classLevel(cls, 1);
    return [
      h('p.hint', {}, 'K = Konzentration, R = Ritual. Antippen zeigt den Regeltext. Du kannst auch weniger wählen und den Rest später eintragen.'),
      cls.prepares ? h('p.tip', {}, `Als ${nameOf(cls)} bereitest du ${preparedCount(cls, 1, this.abilities())} Zauber vor (Stufe + ${ABILITY_LABEL[cls.spellAbility]}-Modifikator) und kannst sie nach jeder langen Rast tauschen.`) : null,
      ...this.spellPicker(cls, 1, lv.cantrips || 0, preparedCount(cls, 1, this.abilities())),
    ];
  }

  allowedArmor() {
    const cls = this.cls;
    const profs = (cls ? cls.profs : []).map((p) => p.toLowerCase());
    return this.db.armor.filter((a) => profs.includes((ARMOR_PROF[a.cat] || '').toLowerCase()));
  }

  step_ausruestung() {
    const w = this.w; const cls = this.cls; const bg = this.background;
    if (!w.armorInit) { w.armorInit = true; this.autoArmor(); }
    const options = (title, desc, key) => {
      const opts = equipmentOptions(desc);
      if (!opts.length) return null;
      return h('div.equip-group', {}, title ? h('h4', {}, title) : null, ...opts.map((o) => h('label.radio', {},
        h('input', { type: 'radio', name: key, checked: (w.equip[key] || 'A') === o.key, onchange: () => { w.equip[key] = o.key; this.autoArmor(); this.update(); } }),
        h('span', { 'data-raw': '' }, `${o.key}: ${o.text}`))));
    };
    const ab = this.abilities();
    const ac = armorClass(this.db, { classId: w.classId, armorId: w.armorId, shield: w.shield }, ab);
    const armor = this.allowedArmor();
    const groups = this.equipGroups();
    return [
      cls && cls.equipmentFixed ? h('p', { 'data-raw': '' }, h('b', {}, 'Immer dabei: '), cls.equipmentFixed) : null,
      ...groups.map((g, i) => options(i === 0 || groups[i - 1].from !== g.from ? g.title : '', g.desc, g.key)),
      bg && bg.equipmentFixed ? h('p', { 'data-raw': '' }, h('b', {}, 'Vom Hintergrund: '), bg.equipmentFixed) : null,
      h('h4', {}, 'Rüstung'),
      h('div.row.wrap', {},
        h('select', { onchange: (e) => { w.armorId = e.target.value; this.update(); } },
          h('option', { value: '' }, 'Keine Rüstung'), ...armor.filter((a) => a.cat !== 'shields').map((a) => h('option', { value: a.id, selected: a.id === w.armorId }, `${a.name} (RK ${a.base}${a.dex ? (a.maxDex ? ` + GES max. ${a.maxDex}` : ' + GES') : ''})`))),
        armor.some((a) => a.cat === 'shields') ? h('label.check', {}, h('input', { type: 'checkbox', checked: w.shield, onchange: (e) => { w.shield = e.target.checked; this.update(); } }), 'Schild (+2)') : null),
      h('p.big-value', {}, `Rüstungsklasse: ${ac}`),
      h('p.hint', {}, 'Gold aus der gewählten Ausrüstung kommt in den Geldbeutel, Waffen landen mit Angriffs- und Schadenswerten im Reiter „Angriffe“, der Rest im Inventar.'),
    ];
  }

  /** Rüstung und Schild aus der gewählten Startausrüstung übernehmen. */
  autoArmor() {
    const w = this.w;
    const text = this.equipText().toLowerCase();
    const found = this.allowedArmor().filter((a) => a.cat !== 'shields' && text.includes(a.name.toLowerCase()));
    w.armorId = found.length ? found[0].id : '';
    w.shield = /\bshield\b/.test(text);
  }
  /** Wahlgruppen der Startausrüstung: 2024 je ein Paket A/B, 2014 mehrere (a)/(b)-Wahlen. */
  equipGroups() {
    const cls = this.cls; const bg = this.background;
    return [
      ...(cls ? cls.equipment.map((desc, i) => ({ key: `c${i}`, desc, from: 'class', title: 'Startausrüstung der Klasse' })) : []),
      ...(bg ? bg.equipment.map((desc, i) => ({ key: `b${i}`, desc, from: 'bg', title: 'Startausrüstung des Hintergrunds' })) : []),
    ];
  }
  pickedText(g) { return (equipmentOptions(g.desc).find((o) => o.key === (this.w.equip[g.key] || 'A')) || { text: '' }).text; }
  equipText() {
    const cls = this.cls; const bg = this.background;
    return [cls && cls.equipmentFixed, ...this.equipGroups().map((g) => this.pickedText(g)), bg && bg.equipmentFixed].filter(Boolean).join('; ');
  }

  /** Alles berechnen, was beim Übernehmen in den Bogen geschrieben wird. */
  createPatch() {
    const w = this.w; const db = this.db; const cls = this.cls; const sp = this.species; const bg = this.background;
    const abilities = this.abilities();
    const lin = sp ? sp.lineages.find((l) => l.id === w.lineageId) : null;
    const prof = 2;
    const sub = this.db.bySubclass.get(w.subclassId);
    const build = {
      v: 1, rules: this.rules,
      classId: cls ? cls.id : '', className: cls ? cls.name : w.customClass.trim(),
      speciesId: sp ? sp.id : '', speciesName: sp ? sp.name : w.customSpecies.trim(), lineageId: lin ? lin.id : '', lineageName: lin ? lin.name : '',
      backgroundId: bg ? bg.id : '', backgroundName: bg ? bg.name : w.customBackground.trim(),
      subclassId: sub ? sub.id : '', subclassName: sub ? sub.name : '', hitDie: cls ? cls.hitDie : 8,
      method: w.method, bgBonus: this.bonus(), hpRolls: [],
      feats: [
        ...(bg && bg.feat ? [{ id: bg.feat, level: 1, source: 'background', note: bg.featNote || '' }] : []),
        ...(w.originFeat ? [{ id: w.originFeat, level: 1, source: 'species' }] : []),
        ...(w.fightingStyle ? [{ id: w.fightingStyle, level: 1, source: 'class' }] : []),
      ],
      armorId: w.armorId, shield: w.shield, speed: (sp ? sp.speed : 30) + (lin && lin.traits.some((t) => /speed-increase/.test(String(t))) ? 5 : 0), size: sp ? (/or/i.test(sp.size) ? w.size || 'Medium' : sp.size) : '',
      tool: bg ? bg.tool : '', spellAbility: cls ? cls.spellAbility : null,
      history: [{ level: 1, at: new Date().toISOString().slice(0, 10), text: 'Charakter erstellt' }],
    };
    const skills = Object.fromEntries(SKILLS.map((s) => [s.key, 0]));
    for (const k of [...this.fixedSkills(), ...w.skills, ...w.speciesSkills]) skills[k] = 1;
    for (const k of w.expertise) skills[k] = 2;
    const saveProf = Object.fromEntries(AB.map((k) => [k, !!(cls && cls.saves.includes(k))]));
    const hp = cls ? hitPoints(db, build, 1, abilities) : this.c.hp.max;
    const lv = classLevel(cls, 1);
    const slots = Array.from({ length: 9 }, (_, i) => ({ level: i + 1, max: lv && lv.slots ? lv.slots[i] : 0, used: 0, marks: [] }));
    const sAb = cls && cls.spellAbility ? mod(abilities[cls.spellAbility]) : 0;
    const spells = [...w.cantrips, ...w.prepared].map((id) => spellEntry(db.bySpell.get(id), sAb, prof));
    const equip = this.equipText();
    const weapons = weaponsIn(db, equip).map((x) => weaponEntry(x, abilities, prof));
    const gold = this.equipGroups().reduce((n, g) => n + goldIn(this.pickedText(g)), 0);
    const ac = cls ? armorClass(db, build, abilities) : null;
    const stats = this.withStats(ac, build.speed);
    const patch = {
      name: w.name.trim(), level: 1, abilities, saveProf, skills,
      hp: { max: hp, cur: hp, temp: 0 }, slots, spells, weapons: [...(this.c.weapons || []).filter((x) => !weapons.some((y) => y.name === x.name)), ...weapons],
      stats, counters: this.counters(cls, 1, abilities), build,
      personal: { ...(this.c.personal || {}), ...(build.size && SIZE_KEY[build.size] && GLOSSARY[SIZE_KEY[build.size]] ? { size: GLOSSARY[SIZE_KEY[build.size]].de } : {}) },
    };
    if (equip) patch.inventory = `${(this.c.inventory || '').trim()}${this.c.inventory ? '\n' : ''}${equip.replace(/,?\s*(and )?\d+\s*GP/gi, '').replace(/\s*;\s*/g, '\n')}`.trim();
    if (gold) patch.coins = { ...(this.c.coins || {}), gp: ((this.c.coins || {}).gp || 0) + gold };
    return patch;
  }

  /** Werte RK und Bewegung im Bogen setzen (vorhandene Werte bleiben). */
  withStats(ac, speed) {
    const stats = (this.c.stats || []).map((s) => ({ ...s }));
    const set = (re, label, value) => {
      const s = stats.find((x) => re.test(x.label));
      if (s) s.value = String(value); else stats.push({ id: `s_${Math.random().toString(16).slice(2, 10)}`, label, value: String(value) });
    };
    if (ac != null) set(/^(RK|AC|Rüstungsklasse)$/i, 'RK', ac);
    if (speed) set(/^(Bewegung|Speed|Bewegungsrate)$/i, 'Bewegung', `${speed} ft`);
    return stats;
  }

  /** Zähler wie Kampfrausch, Fokuspunkte, Bardische Inspiration aus der Stufentabelle. */
  counters(cls, level, abilities) {
    const lv = classLevel(cls, level);
    const want = [];
    for (const [k, label] of Object.entries(COUNTER_KEYS)) if (lv && lv.extra && Number(lv.extra[k]) > 0) want.push({ name: label, max: Number(lv.extra[k]) });
    if (cls && cls.id === 'bard') want.push({ name: 'Bardische Inspiration (Bardic Inspiration)', max: Math.max(1, mod(abilities.cha)) });
    const old = this.c.counters || [];
    const merged = old.map((c) => { const n = want.find((x) => x.name === c.name); return n ? { ...c, max: n.max, cur: Math.min(n.max, c.cur + Math.max(0, n.max - c.max)) } : c; });
    for (const n of want) if (!merged.some((c) => c.name === n.name)) merged.push({ id: `k_${Math.random().toString(16).slice(2, 10)}`, name: n.name, max: n.max, cur: n.max });
    return merged;
  }

  step_fertig() {
    const p = this.createPatch();
    const db = this.db; const cls = this.cls;
    const ab = p.abilities;
    const feats = featuresAt(db, cls, db.bySubclass.get(this.w.subclassId), 1).filter((f) => !(isSubclassFeature(f) && this.w.subclassId));
    const traits = this.speciesTraits();
    return [
      h('div.ab-result', {}, ...AB.map((k) => h('div.ab-box', {}, h('span.ab-short', {}, ABILITY_SHORT[k]), h('b', {}, signed(mod(ab[k]))), h('span.ab-score', {}, String(ab[k]))))),
      h('div.facts.big', {},
        h('span', {}, `Trefferpunkte ${p.hp.max}`),
        p.stats.find((s) => s.label === 'RK') ? h('span', {}, `RK ${p.stats.find((s) => s.label === 'RK').value}`) : null,
        h('span', {}, `Initiative ${signed(mod(ab.dex) + (p.build.feats.some((f) => f.id === 'alert') ? 2 : 0))}`),
        h('span', {}, `Übungsbonus +2`),
        h('span', {}, `Bewegung ${p.build.speed} ft`)),
      h('p', {}, h('b', {}, 'Rettungswürfe: '), AB.filter((k) => p.saveProf[k]).map((k) => ABILITY_LABEL[k]).join(', ') || '–'),
      h('p', {}, h('b', {}, 'Fertigkeiten: '), Object.entries(p.skills).filter(([, v]) => v).map(([k, v]) => `${skillLabel(k)}${v === 2 ? ' (Expertise)' : ''}`).join(', ') || '–'),
      p.spells.length ? h('p', { 'data-raw': '' }, h('b', {}, 'Zauber: '), p.spells.map((s) => s.name).join(', ')) : null,
      p.weapons.length ? h('p', { 'data-raw': '' }, h('b', {}, 'Waffen: '), p.weapons.map((x) => `${x.name} ${x.attack} (${x.damage})`).join(' · ')) : null,
      p.counters.length ? h('p', { 'data-raw': '' }, h('b', {}, 'Zähler: '), p.counters.map((x) => `${x.name} ${x.max}`).join(' · ')) : null,
      h('h4', {}, 'Merkmale'),
      ...feats.map((f) => ruleText(`${f.name} (${f.source === 'subclass' ? 'Unterklasse' : 'Klasse'})`, f.text)),
      this.background && this.background.feature ? ruleText(`${this.background.feature.name} (Hintergrund)`, this.background.feature.text) : null,
      ...traits.map((t) => ruleText(`${t.name} (Spezies)`, t.text)),
      ...p.build.feats.map((f) => { const x = db.byFeat.get(f.id) || db.features[f.id]; return x ? ruleText(`${x.name} (${db.byFeat.get(f.id) ? 'Talent' : 'Klasse'})`, x.text) : null; }),
      h('p.hint', {}, 'Übernehmen überschreibt Attribute, Fertigkeiten, Trefferpunkte, Zauberplätze und RK dieses Charakters. Waffen, Inventar und Notizen kommen dazu. Alles bleibt danach von Hand änderbar.'),
    ];
  }

  // ---------------------------------------------------------------- Stufenaufstieg

  step_aufstieg() {
    const w = this.w; const db = this.db; const c = this.c; const b = c.build || {};
    const cls = this.cls;
    const lvl = (c.level || 1) + 1;
    if (!cls) {
      return [h('p', {}, b.className ? `Für die Klasse „${b.className}“ gibt es keine Regeldaten.` : 'Dieser Charakter wurde noch nicht mit dem Assistenten erstellt.'),
        h('p.hint', {}, 'Erstelle den Charakter mit „Charakter erstellen“ (eine Klasse aus dem SRD oder Homebrew), dann rechnet der Aufstieg automatisch. Sonst erhöhe die Stufe im Reiter „Attribute“ von Hand.')];
    }
    const sub = db.bySubclass.get(w.subclassId || b.subclassId);
    const feats = featuresAt(db, cls, sub, lvl);
    const conMod = mod(c.abilities.con);
    const avg = cls.hitDie / 2 + 1;
    const sp = this.species;
    const per = conMod + (sp && sp.hpPerLevel ? sp.hpPerLevel : 0);
    const gain = Math.max(1, (w.hpMode === 'roll' && w.hpRoll ? w.hpRoll : avg) + per);
    const out = [
      h('p.level-jump', {}, `Stufe ${lvl - 1} → `, h('b', {}, `Stufe ${lvl}`), ` · ${nameOf(cls)}${sub ? ` · ${sub.name}` : ''}`),
      h('h4', {}, 'Trefferpunkte'),
      h('div.row.wrap', {},
        h(`button.small${w.hpMode === 'avg' ? '.primary' : ''}`, { type: 'button', onclick: () => { w.hpMode = 'avg'; this.update(); } }, `Durchschnitt (${avg})`),
        h(`button.small${w.hpMode === 'roll' ? '.primary' : ''}`, { type: 'button', onclick: () => { w.hpMode = 'roll'; w.hpRoll = 1 + Math.floor(Math.random() * cls.hitDie); this.update(); } }, `W${cls.hitDie} würfeln${w.hpMode === 'roll' ? `: ${w.hpRoll}` : ''}`)),
      h('p', {}, `+${gain} Trefferpunkte (${w.hpMode === 'roll' ? w.hpRoll : avg} ${per >= 0 ? '+' : '−'} ${Math.abs(per)} aus KON${sp && sp.hpPerLevel ? ' und Spezies' : ''}) → Maximum ${c.hp.max + gain}`),
    ];
    // Unterklasse
    if (this.subclassDue(lvl)) out.push(this.subclassPicker(cls));
    // Neue Merkmale
    out.push(h('h4', {}, 'Neu auf dieser Stufe'));
    const subFeats = sub ? featuresAt(db, cls, sub, lvl).filter((f) => f.source === 'subclass') : [];
    for (const f of [...feats.filter((x) => x.source === 'class'), ...subFeats]) out.push(ruleText(`${f.name}${f.source === 'subclass' ? ' (Unterklasse)' : ''}`, f.text));
    // Attributswerterhöhung oder Talent
    if (feats.some((f) => isAsiFeature(f) || isEpicBoon(f))) {
      const epic = feats.some(isEpicBoon);
      const featList = db.feats.filter((f) => (epic ? f.type === 'epic-boon' : f.type === 'general' && f.id !== 'ability-score-improvement') || (f.homebrew && f.type !== 'origin' && f.type !== 'fighting-style'));
      const abSel = (value, set, exclude) => h('select', { onchange: (e) => { set(e.target.value); this.update(); } }, h('option', { value: '' }, '–'),
        ...AB.filter((k) => k !== exclude).map((k) => h('option', { value: k, selected: k === value, disabled: c.abilities[k] >= (epic ? 30 : 20) }, `${ABILITY_LABEL[k]} (${c.abilities[k]})`)));
      out.push(h('h4', {}, epic ? 'Epische Gabe oder Attribute' : 'Attribute erhöhen oder Talent'),
        h('div.row.wrap', {},
          h(`button.small${w.asiMode === 'asi' ? '.primary' : ''}`, { type: 'button', onclick: () => { w.asiMode = 'asi'; this.update(); } }, 'Attribute erhöhen'),
          h(`button.small${w.asiMode === 'feat' ? '.primary' : ''}`, { type: 'button', onclick: () => { w.asiMode = 'feat'; this.update(); } }, epic ? 'Epische Gabe' : 'Talent')),
        w.asiMode === 'asi'
          ? h('div.row.wrap', {},
            h('label.field', {}, h('span', {}, '+2 auf'), abSel(w.asi2, (v) => { w.asi2 = v; if (v) { w.asi1a = ''; w.asi1b = ''; } })),
            h('span.hint', {}, 'oder'),
            h('label.field', {}, h('span', {}, '+1 auf'), abSel(w.asi1a, (v) => { w.asi1a = v; if (v) w.asi2 = ''; })),
            h('label.field', {}, h('span', {}, 'und +1 auf'), abSel(w.asi1b, (v) => { w.asi1b = v; if (v) w.asi2 = ''; }, w.asi1a)))
          : h('div', {}, h('select', { onchange: (e) => { w.featId = e.target.value; this.update(); } }, h('option', { value: '' }, '– Talent wählen –'),
            ...featList.map((f) => h('option', { value: f.id, selected: f.id === w.featId }, `${f.name}${f.homebrew ? ' · Homebrew' : ''}`))),
          w.featId ? ruleText(db.byFeat.get(w.featId).name, db.byFeat.get(w.featId).text, true) : null,
          h('p.hint', {}, 'Bringt das Talent selbst eine Attributserhöhung mit, trage sie danach im Reiter „Attribute“ ein.')));
    }
    if (feats.some(isExpertise)) out.push(this.expertisePicker(this.proficient()));
    if (feats.some(isFightingStyle)) out.push(this.stylePicker(lvl));
    // Zauber
    const prev = classLevel(cls, lvl - 1); const next = classLevel(cls, lvl);
    if (next && (next.cantrips || next.prepared || (next.slots && next.slots.some((n) => n > 0)))) {
      const dc = Math.max(0, (next.cantrips || 0) - (prev.cantrips || 0));
      const dp = Math.max(0, preparedCount(cls, lvl, c.abilities) - preparedCount(cls, lvl - 1, c.abilities));
      const known = (c.spells || []).map((s) => s.ref).filter(Boolean);
      const slots = next.slots ? next.slots.map((n, i) => (n ? `Grad ${i + 1}: ${n}` : '')).filter(Boolean).join(' · ') : '';
      out.push(h('h4', {}, 'Zauber'), slots ? h('p', {}, `Zauberplätze: ${slots}`) : null, ...this.spellPicker(cls, lvl, dc, dp, known));
    }
    const lvEntry = classLevel(cls, lvl);
    if (lvEntry && lvEntry.extra) out.push(h('p.hint', { 'data-raw': '' }, Object.entries(lvEntry.extra).map(([k, v]) => `${COUNTER_KEYS[k] || EXTRA_LABEL[k] || k.replace(/_/g, ' ')}: ${v}`).join(' · ')));
    if (lvEntry && lvEntry.prof !== (classLevel(cls, lvl - 1) || {}).prof) out.push(h('p.tip', {}, `Dein Übungsbonus steigt auf +${lvEntry.prof}. Alle geübten Würfe werden dadurch besser.`));
    return out;
  }

  levelPatch() {
    const w = this.w; const db = this.db; const c = this.c; const cls = this.cls;
    const b = JSON.parse(JSON.stringify(c.build || {}));
    const lvl = (c.level || 1) + 1;
    const abilities = { ...c.abilities };
    const asiNote = [];
    const feats = featuresAt(db, cls, null, lvl);
    b.feats = b.feats || [];
    if (feats.some((f) => isAsiFeature(f) || isEpicBoon(f))) {
      const cap = feats.some(isEpicBoon) ? 30 : 20;
      if (w.asiMode === 'asi') {
        if (w.asi2) { abilities[w.asi2] = Math.min(cap, abilities[w.asi2] + 2); asiNote.push(`${ABILITY_LABEL[w.asi2]} +2`); }
        for (const k of [w.asi1a, w.asi1b]) if (k) { abilities[k] = Math.min(cap, abilities[k] + 1); asiNote.push(`${ABILITY_LABEL[k]} +1`); }
      } else if (w.featId) { b.feats.push({ id: w.featId, level: lvl, source: 'level' }); asiNote.push(db.byFeat.get(w.featId).name); }
    }
    if (w.fightingStyle) b.feats.push({ id: w.fightingStyle, level: lvl, source: 'class' });
    if (w.subclassId) { b.subclassId = w.subclassId; b.subclassName = db.bySubclass.get(w.subclassId).name; }
    const die = cls.hitDie; const avg = die / 2 + 1;
    b.hpRolls = [...(b.hpRolls || [])]; b.hpRolls[lvl - 2] = w.hpMode === 'roll' && w.hpRoll ? w.hpRoll : avg;
    const newMax = hitPoints(db, b, lvl, abilities);
    const gain = newMax - c.hp.max;
    const skills = { ...c.skills };
    for (const k of w.expertise) skills[k] = 2;
    const lv = classLevel(cls, lvl);
    const slots = (c.slots || []).map((s, i) => {
      const max = lv && lv.slots ? lv.slots[i] : s.max;
      const marks = Array.from({ length: max }, (_, j) => (Array.isArray(s.marks) && s.marks.length ? !!s.marks[j] : j < s.used));
      return { level: s.level, max, marks, used: marks.filter(Boolean).length };
    });
    const prof = lv ? lv.prof : 2;
    const sAb = cls.spellAbility ? mod(abilities[cls.spellAbility]) : 0;
    const newSpells = [...w.cantrips, ...w.prepared].map((id) => spellEntry(db.bySpell.get(id), sAb, prof));
    b.history = [...(b.history || []), { level: lvl, at: new Date().toISOString().slice(0, 10), text: [w.subclassId ? b.subclassName : '', ...asiNote].filter(Boolean).join(', ') || 'Stufenaufstieg' }].slice(-25);
    const patch = {
      level: lvl, abilities, skills, slots, build: b,
      hp: { max: newMax, cur: Math.min(newMax, c.hp.cur + Math.max(0, gain)), temp: c.hp.temp },
      spells: [...(c.spells || []), ...newSpells],
      counters: this.counters(cls, lvl, abilities),
    };
    if (b.armorId !== undefined) patch.stats = this.withStats(armorClass(db, b, abilities), b.speed);
    return patch;
  }

  async apply() {
    const patch = this.mode === 'create' ? this.createPatch() : this.levelPatch();
    const r = await this.opts.onPatch(patch);
    if (r === null || r === false) return;
    toast(this.mode === 'create' ? `${patch.name} ist bereit` : `${this.c.name} ist jetzt Stufe ${patch.level}`);
    this.close();
  }
}
