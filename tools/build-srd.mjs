#!/usr/bin/env node
// Baut shared/srd52.json aus den SRD-5.2-Daten des Projekts 5e-database (MIT-Lizenz).
//
//   git clone --depth 1 https://github.com/5e-bits/5e-database.git /tmp/5edb
//   node tools/build-srd.mjs /tmp/5edb/src/2024/en
//
// Inhalt: Material aus dem System Reference Document 5.2 (SRD 5.2) von Wizards of the Coast LLC,
// lizenziert unter CC BY 4.0. Die Struktur ist kompakt umgebaut; Texte unverändert bis auf
// zusammengefügte Silbentrennungen aus der PDF-Umwandlung.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = process.argv[2];
if (!src) { console.error('Pfad zu 5e-database/src/2024/en angeben'); process.exit(1); }
const read = (f) => JSON.parse(fs.readFileSync(path.join(src, `5e-SRD-${f}.json`), 'utf8'));
const here = path.dirname(fileURLToPath(import.meta.url));

// Silbentrennungen aus dem PDF („ex- pended“) zusammenfügen
const clean = (t) => String(t || '').replace(/(\p{Ll})- (\p{Ll})/gu, '$1$2').replace(/\r/g, '').replace(/\n {2,}/g, '\n').trim();

const SKILL_KEYS = {
  acrobatics: 'acrobatics', 'animal-handling': 'animalHandling', arcana: 'arcana', athletics: 'athletics', deception: 'deception',
  history: 'history', insight: 'insight', intimidation: 'intimidation', investigation: 'investigation', medicine: 'medicine',
  nature: 'nature', perception: 'perception', performance: 'performance', persuasion: 'persuasion', religion: 'religion',
  'sleight-of-hand': 'sleightOfHand', stealth: 'stealth', survival: 'survival',
};
const skillKey = (profIndex) => SKILL_KEYS[profIndex.replace(/^skill-/, '')] || null;

const classes = read('Classes');
const levels = read('Levels');
const features = read('Features');
const subclasses = read('Subclasses');
const species = read('Species');
const subspecies = read('Subspecies');
const traits = read('Traits');
const backgrounds = read('Backgrounds');
const feats = read('Feats');
const spells = read('Spells');
const equipment = read('Equipment');

const out = {
  meta: {
    rules: 'srd52',
    name: 'SRD 5.2',
    built: new Date().toISOString().slice(0, 10),
    attribution: 'This work includes material from the System Reference Document 5.2 (“SRD 5.2”) by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.',
    changes: 'Daten für diese App umgebaut (kompakte Struktur, zusammengefügte Silbentrennungen). Quelle der strukturierten Daten: 5e-database (https://github.com/5e-bits/5e-database), MIT License, Copyright (c) 2018-2020 Adrian Padua, Christopher Ward.',
  },
  features: {},
  traits: {},
  classes: [],
  subclasses: [],
  species: [],
  backgrounds: [],
  feats: [],
  spells: [],
  armor: [],
  weapons: [],
};

for (const f of features) out.features[f.index] = { name: f.name, text: clean(f.description) };
for (const t of traits) out.traits[t.index] = { name: t.name, text: clean(t.description) };

// Zaubertabellen: Vollzauberer, Halbzauberer, Pakt (Hexenmeister)
const CASTER = { bard: 'full', cleric: 'full', druid: 'full', sorcerer: 'full', wizard: 'full', paladin: 'half', ranger: 'half', warlock: 'pact' };
const EXTRA_KEYS = ['rage_count', 'rage_damage_bonus', 'bardic_inspiration_die', 'channel_divinity_charges', 'wild_shape_uses', 'second_wind_uses',
  'martial_arts_die', 'focus_points', 'unarmored_movement_bonus', 'sneak_attack', 'sorcery_points', 'eldritch_invocations', 'weapon_mastery', 'favored_enemies'];

for (const c of classes) {
  const lv = levels.filter((l) => l.class.index === c.index && !l.subclass).sort((a, b) => a.level - b.level);
  const choice = c.proficiency_choices.find((p) => (p.from.options || []).some((o) => o.item && o.item.index.startsWith('skill-')));
  const skillFrom = choice ? choice.from.options.map((o) => o.item && skillKey(o.item.index)).filter(Boolean) : [];
  const profs = c.proficiencies.map((p) => p.name).filter((n) => !n.startsWith('Saving Throw'));
  const subLevel = (lv.find((l) => l.features.some((f) => /Subclass$/.test(f.name))) || { level: 3 }).level;
  const asi = lv.filter((l) => l.features.some((f) => f.name === 'Ability Score Improvement')).map((l) => l.level);
  out.classes.push({
    id: c.index, name: c.name, hitDie: c.hit_die,
    primary: c.primary_ability.ability_scores ? c.primary_ability.ability_scores.map((a) => a.index) : c.primary_ability.ability_score_options.from.options.map((o) => o.item.index),
    saves: c.saving_throws.map((s) => s.index),
    skillChoose: choice ? choice.choose : 0, skillFrom,
    profs,
    equipment: (c.starting_equipment_options || []).map((o) => o.desc),
    caster: CASTER[c.index] || 'none',
    spellAbility: c.spellcasting ? c.spellcasting.spellcasting_ability.index : null,
    subclassLevel: subLevel, asiLevels: asi,
    levels: lv.map((l) => {
      const sc = l.spellcasting || null;
      const extra = {};
      for (const k of EXTRA_KEYS) if (l.class_specific && k in l.class_specific) {
        const v = l.class_specific[k];
        extra[k] = v && typeof v === 'object' ? (v.dice_count ? `${v.dice_count}d${v.dice_value}` : JSON.stringify(v)) : v;
      }
      return {
        level: l.level, prof: l.prof_bonus,
        features: l.features.map((f) => f.index),
        ...(sc ? { cantrips: sc.cantrips_known || 0, prepared: sc.prepared_spells || 0, slots: Array.from({ length: 9 }, (_, i) => sc[`spell_slots_level_${i + 1}`] || 0) } : {}),
        ...(Object.keys(extra).length ? { extra } : {}),
      };
    }),
  });
}

for (const s of subclasses) {
  out.subclasses.push({
    id: s.index, class: s.class.index, name: s.name, summary: clean(s.summary), text: clean(s.description),
    features: (s.features || []).map((f) => ({ level: f.level, name: f.name, text: clean(f.description) })),
  });
}

// Wahlmöglichkeiten der Spezies, die das SRD nur im Text beschreibt
const SPECIES_CHOICES = {
  human: { skills: { choose: 1, from: Object.values(SKILL_KEYS) }, feat: 'origin' },
  elf: { skills: { choose: 1, from: ['insight', 'perception', 'survival'] } },
};
const HP_PER_LEVEL = { dwarf: 1 };
for (const s of species) {
  out.species.push({
    id: s.index, name: s.name, type: s.type, size: s.size || 'Medium or Small', speed: s.speed,
    traits: (s.traits || []).map((t) => t.index),
    lineages: subspecies.filter((x) => x.species.index === s.index).map((x) => ({ id: x.index, name: x.name, traits: (x.traits || []).map((t) => t.index) })),
    ...(SPECIES_CHOICES[s.index] ? { choices: SPECIES_CHOICES[s.index] } : {}),
    ...(HP_PER_LEVEL[s.index] ? { hpPerLevel: HP_PER_LEVEL[s.index] } : {}),
  });
}
// Merkmale der Abstammungen gibt es teils nur dort
for (const x of subspecies) for (const t of x.traits || []) if (!out.traits[t.index]) out.traits[t.index] = { name: t.name, text: '' };

for (const b of backgrounds) {
  const p = b.proficiencies || [];
  out.backgrounds.push({
    id: b.index, name: b.name,
    abilities: b.ability_scores.map((a) => a.index),
    feat: b.feat ? b.feat.index : null, featNote: b.feat && b.feat.note ? b.feat.note : '',
    skills: p.filter((x) => x.index.startsWith('skill-')).map((x) => skillKey(x.index)).filter(Boolean),
    tool: p.filter((x) => !x.index.startsWith('skill-')).map((x) => x.name.replace(/^Tool: /, '')).join(', '),
    equipment: (b.equipment_options || []).map((o) => o.desc),
  });
}

for (const f of feats) {
  out.feats.push({ id: f.index, name: f.name, type: f.type, text: clean(f.description), ...(f.prerequisite ? { prereq: clean(JSON.stringify(f.prerequisite)) } : {}) });
}

for (const s of spells) {
  out.spells.push({
    id: s.index, name: s.name, level: s.level, school: s.school.name,
    classes: s.classes.map((c) => c.index),
    time: s.casting_time, range: s.range, comp: s.components.join(', '), mat: s.material || '', dur: s.duration,
    conc: !!s.concentration, ritual: !!s.ritual, text: clean(s.description), higher: clean(s.higher_level || ''),
    ...(s.attack_type ? { attack: s.attack_type } : {}),
    ...(s.damage ? { damage: s.damage.damage_at_slot_level ? Object.values(s.damage.damage_at_slot_level)[0] : s.damage.damage_at_character_level ? Object.values(s.damage.damage_at_character_level)[0] : '', damageType: s.damage.damage_type ? s.damage.damage_type.name : '' } : {}),
  });
}

for (const e of equipment) {
  const cats = (e.equipment_categories || []).map((c) => c.index);
  if (cats.includes('armor') && e.armor_class) {
    out.armor.push({ id: e.index, name: e.name, cat: cats.find((c) => /-armor$/.test(c) || c === 'shields') || 'armor', base: e.armor_class.base, dex: !!e.armor_class.dex_bonus, maxDex: e.armor_class.max_bonus || null, str: e.str_minimum || 0, stealth: !!e.stealth_disadvantage });
  }
  if (cats.includes('weapons') && e.damage) {
    out.weapons.push({ id: e.index, name: e.name, martial: cats.includes('martial-weapons'), ranged: cats.includes('ranged-weapons'),
      damage: e.damage.damage_dice, type: e.damage.damage_type.name, props: (e.properties || []).map((p) => p.name), mastery: e.mastery ? e.mastery.name : '',
      ...(e.range && e.range.long ? { range: `${e.range.normal}/${e.range.long} ft` } : {}) });
  }
}

const file = path.join(here, '..', 'shared', 'srd52.json');
fs.writeFileSync(file, JSON.stringify(out));
console.log(`${file}: ${(fs.statSync(file).size / 1024).toFixed(0)} KB, ${out.classes.length} Klassen, ${out.subclasses.length} Unterklassen, ${out.species.length} Spezies, ${out.backgrounds.length} Hintergründe, ${out.feats.length} Talente, ${out.spells.length} Zauber`);
