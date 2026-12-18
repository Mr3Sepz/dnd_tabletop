// Regeldaten für Charakterbau und Stufenaufstieg: SRD 5.2 (CC BY 4.0) plus Homebrew des DM.
// Die SRD-Daten (shared/srd52.json, ca. 0,5 MB) werden erst geladen, wenn sie gebraucht werden.
//
// Homebrew hat dieselbe Form wie die SRD-Daten, nur stehen Merkmale direkt als { name, text } darin
// statt als Verweis. So können beide gleich behandelt werden.

import { LANG } from './i18n.js';

/** Die zwei frei lizenzierten Regelwerke. */
export const RULESETS = {
  srd52: { label: 'Regeln von 2024', short: '2024', doc: 'SRD 5.2', source: 'System Reference Document 5.2' },
  srd51: { label: 'Regeln von 2014', short: '2014', doc: 'SRD 5.1', source: 'System Reference Document 5.1' },
};
const srdPromises = {};
/** SRD-Daten eines Regelwerks einmal laden (srd52 = 2024, srd51 = 2014). */
export function loadSrd(rules = 'srd52') {
  const key = RULESETS[rules] ? rules : 'srd52';
  if (!srdPromises[key]) srdPromises[key] = fetch(`/shared/${key}.json`).then((r) => { if (!r.ok) throw new Error('Regeldaten nicht gefunden'); return r.json(); });
  return srdPromises[key];
}

// Deutsche Namen (eigene Übersetzung der Spielbegriffe); Regeltexte bleiben englisch (SRD)
const DE = {
  barbarian: 'Barbar', bard: 'Barde', cleric: 'Kleriker', druid: 'Druide', fighter: 'Kämpfer', monk: 'Mönch', paladin: 'Paladin',
  ranger: 'Waldläufer', rogue: 'Schurke', sorcerer: 'Zauberer', warlock: 'Hexenmeister', wizard: 'Magier',
  'half-elf': 'Halbelf', 'half-orc': 'Halbork', 'hill-dwarf': 'Hügelzwerg', 'high-elf': 'Hochelf', 'lightfoot-halfling': 'Leichtfuß-Halbling', 'rock-gnome': 'Felsengnom',
  dragonborn: 'Drachenblütiger', dwarf: 'Zwerg', elf: 'Elf', gnome: 'Gnom', goliath: 'Goliath', halfling: 'Halbling', human: 'Mensch', orc: 'Ork', tiefling: 'Tiefling',
  acolyte: 'Akolyth', criminal: 'Krimineller', sage: 'Weiser', soldier: 'Soldat',
};
/** Anzeigename: deutsch mit englischem Begriff dahinter, auf Englisch nur englisch. */
export function nameOf(item) {
  if (!item) return '';
  const de = DE[item.id];
  return LANG === 'en' || !de || de === item.name ? item.name : `${de} (${item.name})`;
}
export const shortName = (item) => (item ? (LANG === 'en' ? item.name : DE[item.id] || item.name) : '');

export const CASTER_LABEL = { full: 'Vollzauberer', half: 'Halbzauberer', third: 'Drittelzauberer', pact: 'Paktmagie', none: 'kein Zauberwirker' };

// Zauberplätze je Stufe für Homebrew-Klassen (gleiche Tabellen wie im SRD)
const FULL = [[2], [3], [4, 2], [4, 3], [4, 3, 2], [4, 3, 3], [4, 3, 3, 1], [4, 3, 3, 2], [4, 3, 3, 3, 1], [4, 3, 3, 3, 2], [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1],
  [4, 3, 3, 3, 2, 1, 1], [4, 3, 3, 3, 2, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1, 1], [4, 3, 3, 3, 3, 1, 1, 1, 1], [4, 3, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 3, 2, 2, 1, 1]];
const pad9 = (a) => Array.from({ length: 9 }, (_, i) => a[i] || 0);
function slotsFor(caster, level) {
  if (caster === 'full') return pad9(FULL[level - 1]);
  if (caster === 'half') return pad9(FULL[Math.ceil(level / 2) - 1] || []);
  if (caster === 'third') return level < 3 ? pad9([]) : pad9(FULL[Math.ceil(level / 3) - 1] || []);
  if (caster === 'pact') {
    const n = level === 1 ? 1 : level < 11 ? 2 : level < 17 ? 3 : 4;
    const slotLevel = Math.min(5, Math.ceil(level / 2));
    const a = pad9([]); a[slotLevel - 1] = n; return a;
  }
  return pad9([]);
}
const profByLevel = (l) => 2 + Math.floor((l - 1) / 4);

/** Homebrew-Klasse in dieselbe Form wie SRD-Klassen bringen (levels 1–20). */
function normalizeHbClass(c) {
  const feats = Array.isArray(c.features) ? c.features : [];
  const caster = ['full', 'half', 'third', 'pact'].includes(c.caster) ? c.caster : 'none';
  const asi = Array.isArray(c.asiLevels) && c.asiLevels.length ? c.asiLevels.map(Number) : [4, 8, 12, 16, 19];
  return {
    ...c, homebrew: true,
    hitDie: Number(c.hitDie) || 8, primary: c.primary || [], saves: c.saves || [], skillChoose: Number(c.skillChoose) || 2, skillFrom: c.skillFrom || [],
    profs: typeof c.profs === 'string' ? c.profs.split(',').map((x) => x.trim()).filter(Boolean) : c.profs || [],
    equipment: c.equipment ? [].concat(c.equipment) : [], caster, spellAbility: caster === 'none' ? null : c.spellAbility || 'int',
    subclassLevel: Number(c.subclassLevel) || 3, asiLevels: asi,
    levels: Array.from({ length: 20 }, (_, i) => {
      const level = i + 1;
      const out = { level, prof: profByLevel(level), features: feats.filter((f) => Number(f.level) === level).map((f) => ({ name: f.name, text: f.text || '' })) };
      if (asi.includes(level)) out.features.push({ name: 'Ability Score Improvement', text: '' });
      if (level === Number(c.subclassLevel || 3)) out.features.push({ name: 'Subclass', text: '' });
      if (caster !== 'none') {
        out.slots = slotsFor(caster, level);
        out.cantrips = Number(c.cantrips) || 0;
        out.prepared = Math.max(1, Math.floor(level / (caster === 'full' || caster === 'pact' ? 1 : 2)) + 1);
      }
      return out;
    }),
  };
}

/** SRD + Homebrew als eine Sammlung. */
export function rulesDb(srd, homebrew = {}) {
  const hb = (k) => (Array.isArray(homebrew[k]) ? homebrew[k].map((x) => ({ ...x, homebrew: true })) : []);
  const db = {
    meta: srd.meta,
    features: srd.features,
    traits: srd.traits,
    classes: [...srd.classes, ...hb('classes').map(normalizeHbClass)],
    subclasses: [...srd.subclasses, ...hb('subclasses').map((s) => ({ ...s, features: Array.isArray(s.features) ? s.features : [] }))],
    species: [...srd.species, ...hb('species').map((s) => ({ ...s, speed: Number(s.speed) || 30, size: s.size || 'Medium', traits: Array.isArray(s.traits) ? s.traits : [], lineages: [] }))],
    backgrounds: [...srd.backgrounds, ...hb('backgrounds').map((b) => ({ ...b, abilities: b.abilities || [], skills: b.skills || [], equipment: b.equipment ? [].concat(b.equipment) : [] }))],
    feats: [...srd.feats, ...hb('feats').map((f) => ({ ...f, type: f.type || 'general' }))],
    spells: [...srd.spells, ...hb('spells').map((s) => ({ ...s, level: Number(s.level) || 0, classes: s.classes || [] }))],
    armor: srd.armor,
    weapons: srd.weapons,
  };
  const by = (list) => new Map(list.map((x) => [x.id, x]));
  db.byClass = by(db.classes); db.bySubclass = by(db.subclasses); db.bySpecies = by(db.species); db.byBackground = by(db.backgrounds);
  db.byFeat = by(db.feats); db.bySpell = by(db.spells);
  return db;
}

/** Merkmal auflösen: Verweis auf SRD-Text oder schon { name, text }. */
export function resolveFeature(db, ref) {
  if (!ref) return null;
  if (typeof ref === 'object') return { name: ref.name || '', text: ref.text || '' };
  return db.features[ref] || db.traits[ref] || null;
}

export function classLevel(cls, level) { return cls && cls.levels ? cls.levels.find((l) => l.level === level) || null : null; }

/** Merkmale einer Klassenstufe (+ Unterklasse) als { name, text, ref, source }. */
export function featuresAt(db, cls, subclass, level) {
  const out = [];
  const lv = classLevel(cls, level);
  for (const f of (lv && lv.features) || []) {
    const r = resolveFeature(db, f);
    if (r) out.push({ ...r, ref: typeof f === 'string' ? f : null, source: 'class', level });
  }
  for (const f of (subclass && subclass.features) || []) {
    if (Number(f.level) === level) out.push({ name: f.name, text: f.text || '', ref: null, source: 'subclass', level });
  }
  return out;
}

export const isAsiFeature = (f) => /Ability Score Improvement/i.test(f.name);
export const isSubclassFeature = (f) => /Subclass$/i.test(f.name);
export const isExpertise = (f) => /^Expertise$/i.test(f.name);
export const isFightingStyle = (f) => /Fighting Style$/i.test(f.name);
export const isEpicBoon = (f) => /^Epic Boon$/i.test(f.name);

/** Höchster Zaubergrad mit Plätzen auf dieser Stufe. */
export function maxSpellLevel(cls, level) {
  const lv = classLevel(cls, level);
  if (!lv || !lv.slots) return 0;
  let m = 0;
  lv.slots.forEach((n, i) => { if (n > 0) m = i + 1; });
  return m;
}

/** Zauber der Klasse bis zu einem Grad. */
export function classSpells(db, cls, maxLevel) {
  return db.spells.filter((s) => s.classes.includes(cls.id) && s.level <= maxLevel).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
}

// Klassenwerte, die als Zähler auf dem Bogen landen (Name, Wert aus der Stufentabelle)
export const COUNTER_KEYS = {
  rage_count: 'Kampfrausch (Rage)', channel_divinity_charges: 'Göttliche Macht (Channel Divinity)', wild_shape_uses: 'Tiergestalt (Wild Shape)',
  second_wind_uses: 'Zweiter Wind (Second Wind)', focus_points: 'Fokuspunkte (Focus Points)', sorcery_points: 'Zaubereipunkte (Sorcery Points)',
  ki_points: 'Ki-Punkte (Ki)', action_surges: 'Tatendrang (Action Surge)', indomitable_uses: 'Unbeugsam (Indomitable)',
};
export const EXTRA_LABEL = {
  rage_damage_bonus: 'Kampfrausch-Schaden', bardic_inspiration_die: 'Bardische Inspiration', martial_arts_die: 'Kampfkunst-Würfel',
  unarmored_movement_bonus: 'Ungerüstete Bewegung', sneak_attack: 'Hinterhältiger Angriff', eldritch_invocations: 'Schauerliche Anrufungen',
  weapon_mastery: 'Waffenmeisterschaften', favored_enemies: 'Erzfeind (Favored Enemy)',
  brutal_critical_dice: 'Brutaler Kritischer Treffer', song_of_rest_die: 'Lied der Rast', destroy_undead_cr: 'Untote vernichten bis HG',
  wild_shape_max_cr: 'Tiergestalt bis HG', extra_attacks: 'Zusätzliche Angriffe', metamagic_known: 'Metamagie', invocations_known: 'Anrufungen',
  favored_terrain: 'Bevorzugtes Gelände', aura_range: 'Aura-Reichweite (ft)',
};

/**
 * Wie viele Zauber vorbereitet bzw. bekannt sind. 2014: Kleriker, Druide, Magier = Stufe + Modifikator,
 * Paladin = halbe Stufe + Modifikator (mind. 1); alle anderen haben eine feste Zahl aus der Tabelle.
 */
export function preparedCount(cls, level, abilities) {
  const lv = classLevel(cls, level);
  if (!lv || !lv.slots || !lv.slots.some((n) => n > 0)) return lv && lv.prepared ? lv.prepared : 0;
  if (cls.prepares && cls.spellAbility) {
    const m = Math.floor(((abilities[cls.spellAbility] || 10) - 10) / 2);
    return Math.max(1, (cls.prepares === 'half' ? Math.floor(level / 2) : level) + m);
  }
  return lv.prepared || 0;
}

/** Rüstungsklasse aus Rüstung, Schild und Attributen (plus ungerüstete Verteidigung von Barbar/Mönch). */
export function armorClass(db, build, abilities) {
  const mod = (k) => Math.floor(((abilities[k] || 10) - 10) / 2);
  const armor = build.armorId ? db.armor.find((a) => a.id === build.armorId) : null;
  let ac;
  if (armor && armor.cat !== 'shields') ac = armor.base + (armor.dex ? (armor.maxDex ? Math.min(armor.maxDex, mod('dex')) : mod('dex')) : 0);
  else if (build.classId === 'barbarian') ac = 10 + mod('dex') + mod('con');
  else if (build.classId === 'monk' && !build.shield) ac = 10 + mod('dex') + mod('wis');
  else ac = 10 + mod('dex');
  if (build.shield) ac += 2;
  return ac;
}

/** Trefferpunkte-Maximum aus Stufe-1-Wert, Würfen/Durchschnitt je Stufe, KON und Boni (z. B. Zwerg). */
export function hitPoints(db, build, level, abilities) {
  const cls = db.byClass.get(build.classId);
  const die = cls ? cls.hitDie : Number(build.hitDie) || 8;
  const con = Math.floor(((abilities.con || 10) - 10) / 2);
  const sp = db.bySpecies.get(build.speciesId);
  const lin = sp && sp.lineages ? sp.lineages.find((l) => l.id === build.lineageId) : null;
  const perLevel = con + (sp && sp.hpPerLevel ? Number(sp.hpPerLevel) : 0) + (lin && lin.hpPerLevel ? Number(lin.hpPerLevel) : 0) + (Number(build.hpBonusPerLevel) || 0);
  let hp = die + perLevel;
  for (let l = 2; l <= level; l++) hp += (Number((build.hpRolls || [])[l - 2]) || (die / 2 + 1)) + perLevel;
  return Math.max(1, hp);
}

export const ABILITY_LABEL = { str: 'Stärke', dex: 'Geschicklichkeit', con: 'Konstitution', int: 'Intelligenz', wis: 'Weisheit', cha: 'Charisma' };
export const ABILITY_SHORT = { str: 'STÄ', dex: 'GES', con: 'KON', int: 'INT', wis: 'WEI', cha: 'CHA' };
