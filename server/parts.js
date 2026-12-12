'use strict';
/**
 * Bausteine: einzelne Charaktere, NPC-Sammlungen und Karten als eigene Datei, um sie in anderen
 * Spielständen wiederzuverwenden.
 *
 * Format: ZIP mit
 *   manifest.json   { format: 'dnd-tabletop-baustein', type: 'character' | 'npcs' | 'map', version, app, created, name }
 *   data.json       die Daten (ohne Bilddateien)
 *   assets.json     Beschreibungen der mitgelieferten Bilder (alte IDs)
 *   assets/<datei>  die Bilder
 *
 * Beim Import bekommen alle Bilder und Einträge neue IDs, damit nichts im laufenden Spiel überschrieben wird.
 */
const AdmZip = require('adm-zip');
const S = require('./state');

const FORMAT = 'dnd-tabletop-baustein';
const VERSION = 1;
const ASSET_NAME = /^[a-z0-9_]+\.(png|jpe?g|webp|gif)$/i;
const TYPES = ['character', 'npcs', 'map'];
const APP_VERSION = (() => { try { return require('../package.json').version; } catch { return '?'; } })();

class PartError extends Error {}

/** Bild samt zugeschnittenem Porträt einsammeln. */
function collectAssets(state, ids) {
  const out = new Map();
  for (const id of ids) {
    const a = id && state.assets.find((x) => x.id === id);
    if (!a) continue;
    out.set(a.id, a);
    const crop = a.cropAssetId && state.assets.find((x) => x.id === a.cropAssetId);
    if (crop) out.set(crop.id, crop);
  }
  return [...out.values()];
}

function buildZip(store, type, name, data, assets) {
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({ format: FORMAT, type, version: VERSION, app: APP_VERSION, created: new Date().toISOString(), name }, null, 1)));
  zip.addFile('data.json', Buffer.from(JSON.stringify(data, null, 1)));
  const meta = [];
  for (const a of assets) {
    let buf;
    try { buf = store.readAsset(a.file); } catch { continue; }
    zip.addFile(`assets/${a.file}`, buf);
    meta.push(a);
  }
  zip.addFile('assets.json', Buffer.from(JSON.stringify(meta, null, 1)));
  return zip.toBuffer();
}

/** Dateiname ohne Sonderzeichen, z. B. „charakter_aria.zip“. */
const slug = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss')
  .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40) || 'unbenannt';

function exportCharacter(state, store, id) {
  const c = state.characters.find((x) => x.id === id);
  if (!c) throw new PartError('Charakter nicht gefunden');
  const data = JSON.parse(JSON.stringify(c));
  delete data.seat; delete data.privateNotes; // Tagebuch und Platz gehören zu diesem Spiel
  return { file: `charakter_${slug(c.name)}.zip`, zip: buildZip(store, 'character', c.name, { character: data }, collectAssets(state, [c.portraitAssetId])) };
}

function exportNpcs(state, store, ids) {
  const npcs = state.npcs.filter((n) => ids.includes(n.id));
  if (!npcs.length) throw new PartError('Keine NPCs ausgewählt');
  const data = npcs.map((n) => { const d = JSON.parse(JSON.stringify(n)); delete d.baseName; return d; });
  const name = npcs.length === 1 ? npcs[0].name : `${npcs.length} NPCs`;
  const file = npcs.length === 1 ? `npc_${slug(npcs[0].name)}.zip` : `npcs_${slug([...new Set(npcs.map((n) => n.name))].slice(0, 3).join('-'))}.zip`;
  return { file, zip: buildZip(store, 'npcs', name, { npcs: data }, collectAssets(state, npcs.map((n) => n.portraitAssetId))) };
}

function exportMap(state, store, sceneId) {
  const sc = state.scenes.find((x) => x.id === sceneId);
  if (!sc) throw new PartError('Szene nicht gefunden');
  if (!sc.background) throw new PartError('Diese Szene hat noch kein Kartenbild');
  const map = { name: sc.name, assetId: sc.background.assetId, mapScale: sc.mapScale, rotation: sc.rotation || 0, grid: sc.grid };
  return { file: `karte_${slug(sc.name)}.zip`, zip: buildZip(store, 'map', sc.name, { map }, collectAssets(state, [sc.background.assetId])) };
}

/** Bausteindatei lesen und prüfen. */
function readPart(buffer) {
  let zip;
  try { zip = new AdmZip(buffer); } catch { throw new PartError('Keine gültige ZIP-Datei'); }
  const json = (name) => {
    const e = zip.getEntry(name);
    if (!e) return null;
    try { return JSON.parse(e.getData().toString('utf8')); } catch { throw new PartError(`${name} ist beschädigt`); }
  };
  const manifest = json('manifest.json');
  if (!manifest || manifest.format !== FORMAT) {
    if (zip.getEntry('state.json')) throw new PartError('Das ist ein ganzer Spielstand. Den lädst du im Reiter „Spiel“ mit „Spielstand laden“.');
    throw new PartError('Keine Bausteindatei (manifest.json fehlt)');
  }
  if (!TYPES.includes(manifest.type)) throw new PartError('Unbekannte Art von Baustein');
  if (manifest.version > VERSION) throw new PartError('Die Datei stammt aus einer neueren Version der App. Bitte die App aktualisieren.');
  const files = new Map();
  for (const e of zip.getEntries()) {
    const n = e.entryName.replace(/\\/g, '/');
    if (n.startsWith('assets/') && ASSET_NAME.test(n.slice(7))) files.set(n.slice(7), e);
  }
  return { manifest, data: json('data.json') || {}, assets: Array.isArray(json('assets.json')) ? json('assets.json') : [], files };
}

/** Bilder übernehmen: neue IDs, Dateien schreiben. Gibt alte ID → neue ID. */
function importAssets(state, store, part, folder) {
  const map = new Map();
  for (const a of part.assets) {
    const entry = a && part.files.get(a.file);
    if (!entry || !a.id) continue;
    const ext = a.file.split('.').pop().toLowerCase();
    const id = S.newId('a_');
    const file = `${id}.${ext}`;
    store.writeAsset(file, entry.getData());
    map.set(a.id, { id, file, name: String(a.name || 'Bild').slice(0, 80), width: Math.max(1, Number(a.width) || 1), height: Math.max(1, Number(a.height) || 1), src: a });
  }
  for (const n of map.values()) {
    const a = { id: n.id, file: n.file, name: n.name, width: n.width, height: n.height };
    if (n.src.purpose === 'crop' && map.has(n.src.cropOf)) { a.purpose = 'crop'; a.cropOf = map.get(n.src.cropOf).id; } else a.folder = folder;
    if (n.src.cropAssetId && map.has(n.src.cropAssetId)) { a.cropAssetId = map.get(n.src.cropAssetId).id; if (n.src.crop) a.crop = n.src.crop; }
    state.assets.push(a);
  }
  return (old) => (old && map.has(old) ? map.get(old).id : null);
}

/**
 * Baustein ins laufende Spiel übernehmen.
 * opts.expect: erwartete Art (z. B. 'npcs'), opts.seat: Platz für einen Charakter.
 */
function importPart(state, store, buffer, opts = {}) {
  const part = readPart(buffer);
  const type = part.manifest.type;
  const names = { character: 'ein Charakter', npcs: 'NPCs', map: 'eine Karte' };
  if (opts.expect && opts.expect !== type) throw new PartError(`Die Datei enthält ${names[type]}, nicht ${names[opts.expect]}.`);

  if (type === 'character') {
    const src = part.data.character;
    if (!src || typeof src !== 'object') throw new PartError('Charakterdaten fehlen');
    const seat = Number(opts.seat);
    const target = state.characters.find((c) => c.seat === seat);
    if (!target) throw new PartError('Platz nicht gefunden');
    const newAsset = importAssets(state, store, part, 'characters');
    const c = S.normalizeCharacter({ ...src, id: target.id, seat: target.seat, privateNotes: target.privateNotes || '' }, S.newCharacter(seat));
    c.id = target.id; c.seat = target.seat;
    c.portraitAssetId = newAsset(src.portraitAssetId);
    Object.assign(target, c);
    S.syncTokens(state, 'character', target, { name: true, portraitAssetId: true });
    return { type, id: target.id, name: target.name, seat };
  }
  if (type === 'npcs') {
    const list = Array.isArray(part.data.npcs) ? part.data.npcs.filter((n) => n && typeof n === 'object') : [];
    if (!list.length) throw new PartError('Keine NPCs in der Datei');
    if (state.npcs.length + list.length > 2000) throw new PartError('Zu viele NPCs');
    const newAsset = importAssets(state, store, part, 'characters');
    const added = list.map((src) => {
      const n = S.normalizeNpc(src);
      n.id = S.newId('n_');
      n.portraitAssetId = newAsset(src.portraitAssetId);
      delete n.baseName;
      state.npcs.push(n);
      return n;
    });
    return { type, ids: added.map((n) => n.id), names: added.map((n) => n.name) };
  }
  // Karte: neue Szene mit Bild und Raster
  const m = part.data.map;
  if (!m || !m.assetId) throw new PartError('Kartendaten fehlen');
  const newAsset = importAssets(state, store, part, 'maps');
  const assetId = newAsset(m.assetId);
  if (!assetId) throw new PartError('Das Kartenbild fehlt in der Datei');
  const sc = S.newScene(String(m.name || 'Karte').slice(0, 80));
  sc.background = { assetId };
  sc.mapScale = Math.max(0.05, Math.min(20, Number(m.mapScale) || 1));
  sc.rotation = [0, 90, 180, 270].includes(m.rotation) ? m.rotation : 0;
  if (m.grid && typeof m.grid === 'object') {
    const g = m.grid;
    const n = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d; };
    sc.grid = {
      ...sc.grid,
      enabled: g.enabled !== false, size: n(g.size, 10, 500, 70), offsetX: n(g.offsetX, -500, 500, 0), offsetY: n(g.offsetY, -500, 500, 0),
      color: /^#[0-9a-f]{6}$/i.test(g.color) ? g.color : sc.grid.color, opacity: n(g.opacity, 0, 1, sc.grid.opacity), feet: n(g.feet, 1, 100, 5),
      snap: g.snap !== false, ...(['square', 'hex', 'hexflat'].includes(g.type) ? { type: g.type } : {}),
    };
  }
  state.scenes.push(sc);
  return { type, id: sc.id, name: sc.name };
}

module.exports = { exportCharacter, exportNpcs, exportMap, importPart, readPart, PartError, FORMAT };
