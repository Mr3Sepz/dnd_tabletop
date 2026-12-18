// Homebrew: eigene Regelinhalte des DM (Spezies, Klassen, Unterklassen, Hintergründe, Talente, Zauber).
// Sie erscheinen im Charakter-Assistenten neben den SRD-Inhalten. Als JSON-Paket speicher- und ladbar.

import { h, dialog, toast } from './util.js';
import { SKILLS } from './charsheet.js';
import { ABILITY_LABEL, nameOf } from './rules.js';

const AB = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const abOpts = AB.map((k) => ({ value: k, label: ABILITY_LABEL[k] }));
const skillOpts = SKILLS.map((s) => ({ value: s.key, label: s.label }));

export const KINDS = [
  ['species', 'Spezies'], ['classes', 'Klassen'], ['subclasses', 'Unterklassen'], ['backgrounds', 'Hintergründe'], ['feats', 'Talente'], ['spells', 'Zauber'],
];

/** „Stufe | Name | Text“ bzw. „Name | Text“ je Zeile. */
const parseLines = (text, withLevel) => String(text || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
  const parts = l.split('|').map((x) => x.trim());
  if (withLevel) return { level: Math.max(1, Math.min(20, Number(parts[0]) || 1)), name: parts[1] || 'Merkmal', text: parts.slice(2).join(' | ') };
  return { name: parts[0] || 'Merkmal', text: parts.slice(1).join(' | ') };
});
const toLines = (list, withLevel) => (list || []).map((f) => (withLevel ? `${f.level} | ${f.name} | ${f.text || ''}` : `${f.name} | ${f.text || ''}`)).join('\n');

/** Formularfelder je Art. db = SRD + Homebrew (für Auswahllisten). */
function fieldsFor(kind, x, db) {
  const classOpts = (db ? db.classes : []).map((c) => ({ value: c.id, label: nameOf(c) }));
  switch (kind) {
    case 'species': return [
      { name: 'name', label: 'Name', value: x.name || '' },
      { name: 'size', label: 'Größe', type: 'select', value: x.size || 'Medium', options: ['Small', 'Medium', 'Medium or Small', 'Large'].map((v) => ({ value: v, label: v })) },
      { name: 'speed', label: 'Bewegung (ft)', type: 'number', min: 0, max: 120, value: x.speed ?? 30 },
      { name: 'hpPerLevel', label: 'Extra-Trefferpunkte pro Stufe (wie beim Zwerg)', type: 'number', min: 0, max: 5, value: x.hpPerLevel ?? 0 },
      { name: 'traits', label: 'Merkmale (eins pro Zeile: Name | Text)', type: 'textarea', value: toLines(x.traits, false) },
    ];
    case 'classes': return [
      { name: 'name', label: 'Name', value: x.name || '' },
      { name: 'hitDie', label: 'Trefferwürfel', type: 'select', value: String(x.hitDie || 8), options: ['6', '8', '10', '12'].map((v) => ({ value: v, label: `W${v}` })) },
      { name: 'primary', label: 'Wichtigstes Attribut', type: 'checks', value: x.primary || [], options: abOpts },
      { name: 'saves', label: 'Rettungswürfe (meist zwei)', type: 'checks', value: x.saves || [], options: abOpts },
      { name: 'skillChoose', label: 'Wie viele Fertigkeiten wählen?', type: 'number', min: 0, max: 6, value: x.skillChoose ?? 2 },
      { name: 'skillFrom', label: 'Fertigkeiten zur Auswahl', type: 'checks', value: x.skillFrom || [], options: skillOpts },
      { name: 'profs', label: 'Übung mit (Komma-Liste, z. B. Light Armor, Shields, Simple Weapons)', value: Array.isArray(x.profs) ? x.profs.join(', ') : x.profs || '' },
      { name: 'caster', label: 'Zaubern', type: 'select', value: x.caster || 'none', options: [['none', 'gar nicht'], ['full', 'Vollzauberer (wie Magier)'], ['half', 'Halbzauberer (wie Paladin)'], ['third', 'Drittelzauberer'], ['pact', 'Paktmagie (wie Hexenmeister)']].map(([value, label]) => ({ value, label })) },
      { name: 'spellAbility', label: 'Zauberattribut', type: 'select', value: x.spellAbility || 'int', options: abOpts },
      { name: 'cantrips', label: 'Zaubertricks', type: 'number', min: 0, max: 6, value: x.cantrips ?? 0 },
      { name: 'subclassLevel', label: 'Unterklasse ab Stufe', type: 'number', min: 1, max: 20, value: x.subclassLevel ?? 3 },
      { name: 'asiLevels', label: 'Attributserhöhung auf Stufen (Komma-Liste)', value: (x.asiLevels || [4, 8, 12, 16, 19]).join(', ') },
      { name: 'equipment', label: 'Startausrüstung, z. B. (A) Longsword, Shield, 10 GP; (B) 90 GP', value: Array.isArray(x.equipment) ? x.equipment[0] || '' : x.equipment || '' },
      { name: 'features', label: 'Merkmale (eins pro Zeile: Stufe | Name | Text)', type: 'textarea', value: toLines(x.features, true) },
    ];
    case 'subclasses': return [
      { name: 'class', label: 'Klasse', type: 'select', value: x.class || (classOpts[0] || {}).value, options: classOpts },
      { name: 'name', label: 'Name', value: x.name || '' },
      { name: 'summary', label: 'Kurz (eine Zeile)', value: x.summary || '' },
      { name: 'text', label: 'Beschreibung', type: 'textarea', value: x.text || '' },
      { name: 'features', label: 'Merkmale (eins pro Zeile: Stufe | Name | Text)', type: 'textarea', value: toLines(x.features, true) },
    ];
    case 'backgrounds': return [
      { name: 'name', label: 'Name', value: x.name || '' },
      { name: 'abilities', label: 'Attribute für den Bonus (drei)', type: 'checks', value: x.abilities || [], options: abOpts },
      { name: 'skills', label: 'Fertigkeiten (zwei)', type: 'checks', value: x.skills || [], options: skillOpts },
      { name: 'feat', label: 'Herkunftstalent', type: 'select', value: x.feat || '', options: [{ value: '', label: '– keins –' }, ...(db ? db.feats.filter((f) => f.type === 'origin') : []).map((f) => ({ value: f.id, label: f.name }))] },
      { name: 'tool', label: 'Werkzeug', value: x.tool || '' },
      { name: 'equipment', label: 'Startausrüstung, z. B. (A) Robe, Book, 8 GP; (B) 50 GP', value: Array.isArray(x.equipment) ? x.equipment[0] || '' : x.equipment || '' },
    ];
    case 'feats': return [
      { name: 'name', label: 'Name', value: x.name || '' },
      { name: 'type', label: 'Art', type: 'select', value: x.type || 'general', options: [['origin', 'Herkunft (Stufe 1)'], ['general', 'Allgemein (ab Stufe 4)'], ['fighting-style', 'Kampfstil'], ['epic-boon', 'Epische Gabe (Stufe 19)']].map(([value, label]) => ({ value, label })) },
      { name: 'text', label: 'Regeltext', type: 'textarea', value: x.text || '' },
    ];
    case 'spells': return [
      { name: 'name', label: 'Name', value: x.name || '' },
      { name: 'level', label: 'Grad (0 = Zaubertrick)', type: 'number', min: 0, max: 9, value: x.level ?? 1 },
      { name: 'school', label: 'Schule', value: x.school || '' },
      { name: 'classes', label: 'Klassen', type: 'checks', value: x.classes || [], options: classOpts },
      { name: 'time', label: 'Zeitaufwand', value: x.time || 'Action' },
      { name: 'range', label: 'Reichweite', value: x.range || '' },
      { name: 'comp', label: 'Komponenten', value: x.comp || 'V, S' },
      { name: 'dur', label: 'Wirkungsdauer', value: x.dur || 'Instantaneous' },
      { name: 'conc', label: 'Konzentration', type: 'checkbox', value: !!x.conc },
      { name: 'ritual', label: 'Ritual', type: 'checkbox', value: !!x.ritual },
      { name: 'damage', label: 'Schaden (z. B. 2d6)', value: x.damage || '' },
      { name: 'text', label: 'Regeltext', type: 'textarea', value: x.text || '' },
    ];
    default: return [];
  }
}

/** Formularwerte in die Form der Regeldaten bringen. */
function toItem(kind, r, old) {
  const out = { ...(old.id ? { id: old.id } : {}), ...r };
  if (kind === 'species') { out.traits = parseLines(r.traits, false); out.speed = Number(r.speed) || 30; out.hpPerLevel = Number(r.hpPerLevel) || 0; }
  if (kind === 'classes') {
    out.features = parseLines(r.features, true); out.hitDie = Number(r.hitDie) || 8;
    out.asiLevels = String(r.asiLevels || '').split(/[,\s]+/).map(Number).filter((n) => n >= 1 && n <= 20);
    out.profs = String(r.profs || '').split(',').map((x) => x.trim()).filter(Boolean);
    out.equipment = r.equipment ? [r.equipment] : [];
  }
  if (kind === 'subclasses') out.features = parseLines(r.features, true);
  if (kind === 'backgrounds') out.equipment = r.equipment ? [r.equipment] : [];
  if (kind === 'spells') out.level = Number(r.level) || 0;
  return out;
}

/** Inhalt des Unterreiters „Inhalte → Regeln“. */
export function homebrewManager(state, { act, db, metas = [] }) {
  const hb = state.homebrew || {};
  const edit = async (kind, label, x = {}) => {
    const r = await dialog({
      title: x.id ? `${label}: ${x.name}` : `Neu: ${label}`,
      fields: fieldsFor(kind, x, db),
      okText: 'Speichern',
      buttons: x.id ? [{ value: 'delete', label: 'Löschen', cls: 'danger' }, { value: 'save', label: 'Speichern' }] : null,
    });
    if (!r) return;
    if (r._button === 'delete') { await act({ type: 'homebrew.delete', kind, id: x.id }); return; }
    delete r._button;
    const res = await act({ type: 'homebrew.save', kind, item: toItem(kind, r, x) });
    if (res) toast(`„${r.name}“ gespeichert`);
  };
  const exportPack = () => {
    const blob = new Blob([JSON.stringify({ format: 'dnd-tabletop-homebrew', version: 1, ...hb }, null, 1)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: 'homebrew.json' });
    document.body.append(a); a.click(); a.remove();
  };
  const importPack = () => {
    const input = h('input', { type: 'file', accept: '.json,application/json' });
    input.onchange = async () => {
      const f = input.files[0]; if (!f) return;
      let pack;
      try { pack = JSON.parse(await f.text()); } catch { toast('Keine gültige JSON-Datei', 'error'); return; }
      const r = await act({ type: 'homebrew.import', pack });
      if (r) toast(`${r.count} Homebrew-Einträge geladen`);
    };
    input.click();
  };
  return [
    h('p.hint', {}, 'Der Charakter-Assistent fragt zuerst nach dem Regelwerk. Zur Wahl stehen die frei lizenzierten Regeln von 2024 (System Reference Document 5.2: 12 Klassen mit je einer Unterklasse, 9 Spezies, 4 Hintergründe, 17 Talente, 339 Zauber) und von 2014 (SRD 5.1: 12 Klassen, 9 Völker mit Untervölkern, 1 Hintergrund, 1 Talent, 319 Zauber). Was fehlt, legst du hier als Homebrew an; es erscheint bei beiden Regelwerken im Assistenten.'),
    ...KINDS.map(([kind, label]) => h('fieldset.homebrew-box', { dataset: { kind } },
      h('legend', {}, `${label} (${(hb[kind] || []).length})`),
      (hb[kind] || []).length ? h('ul.homebrew-list', {}, ...(hb[kind] || []).map((x) => h('li', {},
        h('button.link', { type: 'button', onclick: () => edit(kind, label, x) }, h('span', { 'data-raw': '' }, x.name)),
        kind === 'subclasses' && db && db.byClass.get(x.class) ? h('small', {}, nameOf(db.byClass.get(x.class))) : null,
        kind === 'spells' ? h('small', {}, x.level ? `Grad ${x.level}` : 'Zaubertrick') : null))) : null,
      h('button.small', { type: 'button', dataset: { add: kind }, onclick: () => edit(kind, label) }, '+ Neu'))),
    h('div.row.wrap', {},
      h('button.small', { type: 'button', onclick: exportPack }, 'Homebrew speichern (JSON)'),
      h('button.small', { type: 'button', onclick: importPack }, 'Homebrew laden …')),
    metas.length ? h('details.rule', {}, h('summary', {}, 'Lizenz der Regeltexte'), h('div.rule-text', { 'data-raw': '' }, ...metas.flatMap((m) => [h('p', {}, h('b', {}, m.name), ' ', m.attribution), h('p', {}, m.changes)]))) : null,
  ];
}
