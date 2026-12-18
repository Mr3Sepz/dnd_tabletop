#!/usr/bin/env node
// Baut shared/srd51.json (die Regeln von 2014) aus den SRD-5.1-Daten von 5e-database (MIT-Lizenz).
//
//   git clone --depth 1 https://github.com/5e-bits/5e-database.git /tmp/5edb
//   node tools/build-srd51.mjs /tmp/5edb/src/2014/en
//
// Gleiche Form wie shared/srd52.json, dazu was es nur 2014 gibt: Attributsboni durch das Volk,
// Unterklassen ab Stufe 1 oder 2, Kampfstile als Wahl innerhalb eines Merkmals, bekannte statt
// vorbereitete Zauber. Inhalt: SRD 5.1 von Wizards of the Coast LLC, CC BY 4.0.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = process.argv[2];
if (!src) { console.error('Pfad zu 5e-database/src/2014/en angeben'); process.exit(1); }
const read = (f) => JSON.parse(fs.readFileSync(path.join(src, `5e-SRD-${f}.json`), 'utf8'));
const here = path.dirname(fileURLToPath(import.meta.url));
const text = (d) => (Array.isArray(d) ? d.join('\n') : String(d || '')).replace(/\r/g, '').trim();

const SKILL_KEYS = {
  acrobatics: 'acrobatics', 'animal-handling': 'animalHandling', arcana: 'arcana', athletics: 'athletics', deception: 'deception',
  history: 'history', insight: 'insight', intimidation: 'intimidation', investigation: 'investigation', medicine: 'medicine',
  nature: 'nature', perception: 'perception', performance: 'performance', persuasion: 'persuasion', religion: 'religion',
  'sleight-of-hand': 'sleightOfHand', stealth: 'stealth', survival: 'survival',
};
const skillKey = (i) => SKILL_KEYS[String(i).replace(/^skill-/, '')] || null;

const classes = read('Classes');
const levels = read('Levels');
const features = read('Features');
const subclasses = read('Subclasses');
const races = read('Races');
const subraces = read('Subraces');
const traits = read('Traits');
const backgrounds = read('Backgrounds');
const feats = read('Feats');
const spells = read('Spells');
const equipment = read('Equipment');

const out = {
  meta: {
    rules: 'srd51',
    name: 'SRD 5.1',
    built: new Date().toISOString().slice(0, 10),
    attribution: 'This work includes material taken from the System Reference Document 5.1 (“SRD 5.1”) by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode.',
    changes: 'Daten für diese App umgebaut (kompakte Struktur). Quelle der strukturierten Daten: 5e-database (https://github.com/5e-bits/5e-database), MIT License, Copyright (c) 2018-2020 Adrian Padua, Christopher Ward.',
  },
  features: {}, traits: {}, classes: [], subclasses: [], species: [], backgrounds: [], feats: [], spells: [], armor: [], weapons: [],
};

for (const f of features) {
  const e = { name: f.name, text: text(f.desc) };
  const opts = f.feature_specific && f.feature_specific.subfeature_options;
  // Wahl innerhalb des Merkmals (z. B. Kampfstil): Optionen sind eigene Merkmale
  if (opts && /Fighting Style/i.test(f.name)) e.options = opts.from.options.map((o) => o.item.index);
  out.features[f.index] = e;
}
for (const t of traits) out.traits[t.index] = { name: t.name, text: text(t.desc) };

const CASTER = { bard: 'full', cleric: 'full', druid: 'full', sorcerer: 'full', wizard: 'full', paladin: 'half', ranger: 'half', warlock: 'pact' };
const SPELL_ABILITY = { bard: 'cha', cleric: 'wis', druid: 'wis', paladin: 'cha', ranger: 'wis', sorcerer: 'cha', warlock: 'cha', wizard: 'int' };
// Vorbereitete Zauber: Stufe (+ halbe Stufe beim Paladin) + Attributsmodifikator; die anderen kennen eine feste Zahl
const PREPARES = { cleric: 'full', druid: 'full', wizard: 'full', paladin: 'half' };
const EXTRA = ['rage_count', 'rage_damage_bonus', 'brutal_critical_dice', 'bardic_inspiration_die', 'song_of_rest_die', 'channel_divinity_charges',
  'destroy_undead_cr', 'wild_shape_max_cr', 'action_surges', 'indomitable_uses', 'extra_attacks', 'martial_arts', 'ki_points', 'unarmored_movement',
  'sneak_attack', 'sorcery_points', 'metamagic_known', 'invocations_known', 'favored_enemies', 'favored_terrain', 'aura_range'];
const RENAME = { martial_arts: 'martial_arts_die', unarmored_movement: 'unarmored_movement_bonus' };

for (const c of classes) {
  const lv = levels.filter((l) => l.class.index === c.index && !l.subclass).sort((a, b) => a.level - b.level);
  const subLv = levels.filter((l) => l.class.index === c.index && l.subclass).map((l) => l.level);
  const choice = (c.proficiency_choices || []).find((p) => (p.from.options || []).some((o) => o.item && String(o.item.index).startsWith('skill-')));
  const primary = (c.multi_classing && c.multi_classing.prerequisites ? c.multi_classing.prerequisites.map((p) => p.ability_score.index)
    : c.multi_classing && c.multi_classing.prerequisite_options ? c.multi_classing.prerequisite_options.from.options.map((o) => o.ability_score.index) : []);
  const fixed = (c.starting_equipment || []).map((e) => `${e.quantity > 1 ? `${e.quantity} ` : ''}${e.equipment.name}`).join(', ');
  out.classes.push({
    id: c.index, name: c.name, hitDie: c.hit_die, primary,
    saves: c.saving_throws.map((s) => s.index),
    skillChoose: choice ? choice.choose : 0,
    skillFrom: choice ? choice.from.options.map((o) => o.item && skillKey(o.item.index)).filter(Boolean) : [],
    profs: c.proficiencies.map((p) => p.name).filter((n) => !n.startsWith('Saving Throw')),
    equipment: (c.starting_equipment_options || []).map((o) => o.desc).filter(Boolean),
    equipmentFixed: fixed,
    caster: CASTER[c.index] || 'none', spellAbility: SPELL_ABILITY[c.index] || null, prepares: PREPARES[c.index] || null,
    subclassLevel: subLv.length ? Math.min(...subLv) : 3,
    asiLevels: lv.filter((l) => l.features.some((f) => f.name === 'Ability Score Improvement')).map((l) => l.level),
    levels: lv.map((l) => {
      const sc = l.spellcasting || null;
      const extra = {};
      for (const k of EXTRA) if (l.class_specific && k in l.class_specific) {
        const v = l.class_specific[k];
        const val = v && typeof v === 'object' ? (v.dice_count ? `${v.dice_count}d${v.dice_value}` : JSON.stringify(v)) : v;
        if (val !== 0 && val !== false) extra[RENAME[k] || k] = val;
      }
      return {
        level: l.level, prof: l.prof_bonus, features: l.features.map((f) => f.index),
        ...(sc ? { cantrips: sc.cantrips_known || 0, prepared: sc.spells_known || 0, slots: Array.from({ length: 9 }, (_, i) => sc[`spell_slots_level_${i + 1}`] || 0) } : {}),
        ...(Object.keys(extra).length ? { extra } : {}),
      };
    }),
  });
}

for (const s of subclasses) {
  const lv = levels.filter((l) => l.subclass && l.subclass.index === s.index).sort((a, b) => a.level - b.level);
  out.subclasses.push({
    id: s.index, class: s.class.index, name: s.name, summary: s.subclass_flavor || '', text: text(s.desc),
    features: lv.flatMap((l) => l.features.map((f) => ({ level: l.level, name: out.features[f.index] ? out.features[f.index].name : f.name, text: out.features[f.index] ? out.features[f.index].text : '' }))),
  });
}

// Fertigkeiten aus Merkmalen (Elf: Wahrnehmung, Halbork: Einschüchtern, Halbelf: zwei nach Wahl)
const traitSkills = (ids) => {
  const fixed = []; let choice = null;
  for (const id of ids) {
    const t = traits.find((x) => x.index === id); if (!t) continue;
    for (const p of t.proficiencies || []) if (skillKey(p.index) && p.index.startsWith('skill-')) fixed.push(skillKey(p.index));
    const pc = t.proficiency_choices;
    if (pc && pc.from.options.some((o) => o.item && o.item.index.startsWith('skill-'))) choice = { choose: pc.choose, from: pc.from.options.map((o) => skillKey(o.item.index)).filter(Boolean) };
  }
  return { fixed, choice };
};
const bonuses = (list) => Object.fromEntries((list || []).map((b) => [b.ability_score.index, b.bonus]));
for (const r of races) {
  const tIds = (r.traits || []).map((t) => t.index);
  const sk = traitSkills(tIds);
  const opt = r.ability_bonus_options;
  out.species.push({
    id: r.index, name: r.name, size: r.size, speed: r.speed, traits: tIds,
    abilityBonuses: bonuses(r.ability_bonuses),
    ...(opt ? { abilityChoice: { choose: opt.choose, amount: opt.from.options[0].bonus, from: opt.from.options.map((o) => o.ability_score.index) } } : {}),
    ...(sk.fixed.length ? { skills: sk.fixed } : {}),
    ...(sk.choice ? { choices: { skills: sk.choice } } : {}),
    lineages: subraces.filter((x) => x.race.index === r.index).map((x) => ({
      id: x.index, name: x.name, traits: (x.racial_traits || []).map((t) => t.index), abilityBonuses: bonuses(x.ability_bonuses),
      ...(x.index === 'hill-dwarf' ? { hpPerLevel: 1 } : {}),
    })),
  });
}

for (const b of backgrounds) {
  out.backgrounds.push({
    id: b.index, name: b.name, abilities: [], feat: null, featNote: '',
    skills: (b.starting_proficiencies || []).map((p) => skillKey(p.index)).filter(Boolean),
    tool: '', equipment: [],
    equipmentFixed: (b.starting_equipment || []).map((e) => `${e.quantity > 1 ? `${e.quantity} ` : ''}${e.equipment.name}`).join(', '),
    ...(b.feature ? { feature: { name: b.feature.name, text: text(b.feature.desc) } } : {}),
  });
}
for (const f of feats) out.feats.push({ id: f.index, name: f.name, type: 'general', text: text(f.desc) });

for (const s of spells) {
  const dmg = s.damage;
  out.spells.push({
    id: s.index, name: s.name, level: s.level, school: s.school.name, classes: (s.classes || []).map((c) => c.index),
    time: s.casting_time, range: s.range, comp: (s.components || []).join(', '), mat: s.material || '', dur: s.duration,
    conc: !!s.concentration, ritual: !!s.ritual, text: text(s.desc), higher: text(s.higher_level),
    ...(s.attack_type ? { attack: s.attack_type } : {}),
    ...(dmg && (dmg.damage_at_slot_level || dmg.damage_at_character_level) ? { damage: Object.values(dmg.damage_at_slot_level || dmg.damage_at_character_level)[0], damageType: dmg.damage_type ? dmg.damage_type.name : '' } : {}),
  });
}

const ARMOR_CAT = { Light: 'light-armor', Medium: 'medium-armor', Heavy: 'heavy-armor', Shield: 'shields' };
for (const e of equipment) {
  if (e.armor_category && e.armor_class) {
    out.armor.push({ id: e.index, name: e.name, cat: ARMOR_CAT[e.armor_category] || 'armor', base: e.armor_class.base, dex: !!e.armor_class.dex_bonus, maxDex: e.armor_class.max_bonus || null, str: e.str_minimum || 0, stealth: !!e.stealth_disadvantage });
  }
  if (e.weapon_category && e.damage) {
    out.weapons.push({ id: e.index, name: e.name, martial: e.weapon_category === 'Martial', ranged: e.weapon_range === 'Ranged',
      damage: e.damage.damage_dice, type: e.damage.damage_type.name, props: (e.properties || []).map((p) => p.name), mastery: '',
      ...(e.range && e.range.long ? { range: `${e.range.normal}/${e.range.long} ft` } : {}) });
  }
}

const file = path.join(here, '..', 'shared', 'srd51.json');
fs.writeFileSync(file, JSON.stringify(out));
console.log(`${file}: ${(fs.statSync(file).size / 1024).toFixed(0)} KB, ${out.classes.length} Klassen, ${out.subclasses.length} Unterklassen, ${out.species.length} Völker, ${out.backgrounds.length} Hintergründe, ${out.feats.length} Talente, ${out.spells.length} Zauber`);
