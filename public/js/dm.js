// DM-Ansicht (A1): Karte mit Werkzeugleiste in der Mitte, alle Verwaltung in der Seitenleiste.

import { cropDialog } from './crop.js';
import { Journal } from './journal.js';
import { icon } from './icons.js';
import { $, $$, h, toast, dialog, debounce, assetUrl, initials, pickAndUploadImages, uploadImage, HEALTH_COLORS, setupViewToggles } from './util.js';
import { InventoryEditor, COINS, coinLabel, coinImage } from './inventory.js';
import { connect } from './net.js';
import { Board, TOOLS } from './board.js';
import { Sheet } from './sheet.js';
import { renderInitiative } from './initiative.js';
import { editConditions } from './conditions.js';
import { DicePanel } from './dice.js';
import { AbilitySheet } from './charsheet.js';
import { ChatPanel } from './chat.js';
import { WorldMap } from './worldmap.js';
import { setHelpContext, setHelpOverrides } from './help.js';
import { LANG } from './i18n.js';
import { CardsUI, deckManager } from './cards.js';
import { SheetView } from './sheetview.js';
import { Builder } from './builder.js';
import { homebrewManager } from './homebrew.js';
import { loadSrd, rulesDb } from './rules.js';

let conn;
let state = null;        // DM-Sicht vom Server
let info = null;         // Adressen, QR-Codes, PIN, Pfade
let editSceneId = null;  // welche Szene der DM gerade bearbeitet (S4)
let previewSeat = 0;     // "Als Spieler ansehen" (A4)
let previewView = null;  // echte Spielersicht vom Server
let tab = 'players';
// Reiter „Inhalte“ mit Unterreitern: Szenen · Figuren · Bilder · Zeichnen und Malen
let contentSub = 'scenes';
const CONTENT_SUBS = [['scenes', 'Szenen'], ['tokens', 'Figuren'], ['images', 'Bilder'], ['paint', 'Zeichnen und Malen'], ['cards', 'Karten'], ['rules', 'Regeln']];
function showContent(sub) { tab = 'content'; contentSub = sub; }
let placing = null;      // nächste Figur (F1: von Hand setzen)
let selected = { players: null, npcs: null, inventory: null }; // geöffneter Bogen / Inventar
let invEditor = null;
let selection = [];      // markierte Figuren (Mehrfachauswahl)
/** Ordner der Bildersammlung */
const FOLDERS = [
  { key: 'characters', label: 'Charaktere/NPCs', icon: '👤' },
  { key: 'objects', label: 'Objekte', icon: '🧱' },
  { key: 'maps', label: 'Karten', icon: '🗺' },
  { key: 'misc', label: 'Sonstiges', icon: '📁' },
];
const folderLabel = (k) => FOLDERS.find((f) => f.key === k)?.label || 'Sonstiges';
/** Bilder der Bildersammlung (ohne Münzbilder), auf Wunsch nur aus einem Ordner. */
const galleryAssets = (folder) => state.assets.filter((a) => !a.purpose && (!folder || (a.folder || 'misc') === folder));
let imageFolder = 'characters';

/** Beim Hochladen fragen, in welchen Ordner die Bilder gehören. */
async function askFolder(count) {
  const r = await dialog({
    title: count > 1 ? `${count} Bilder: In welchen Ordner?` : 'In welchen Ordner?',
    body: 'Später zeigt jede Auswahl nur die passenden Bilder: Porträts aus „Charaktere/NPCs“, Objekte aus „Objekte“, Szenen- und Weltkarten aus „Karten“.',
    fields: [{ name: 'folder', label: 'Ordner', type: 'select', value: imageFolder, options: FOLDERS.map((f) => ({ value: f.key, label: `${f.icon} ${f.label}` })) }],
    okText: 'Hochladen',
  });
  return r ? r.folder : null;
}

async function uploadToFolder(files) {
  const imgs = [...files].filter((f) => f.type.startsWith('image/'));
  if (!imgs.length) return;
  const folder = await askFolder(imgs.length);
  if (!folder) return;
  for (const f of imgs) {
    try { await uploadImage(conn.session, f, 4096, '', folder); } catch (err) { toast(err.message, 'error'); }
  }
  imageFolder = folder;
  toast(`${imgs.length} Bild(er) in „${folderLabel(folder)}“ geladen`);
  showContent('images'); renderPanel(true);
}

function pickFiles(multiple = true) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/*', multiple, style: { display: 'none' } });
    input.onchange = () => { resolve([...input.files]); input.remove(); };
    document.body.append(input);
    input.click();
  });
}
const sheets = new Map();
const abilitySheets = new Map();
let panelDirty = false;
let prevNpcHp = new Map(); // für die Frage "tot oder am Boden?"
const downQueue = [];
let downDialogOpen = false;

// ================================================================ Start

async function start() {
  const pub = await fetch('/api/public-info').then((r) => r.json()).catch(() => ({}));
  let hasSession = false;
  try { hasSession = !!localStorage.getItem('dnd.dmSession'); } catch { /* egal */ }
  if (pub.dmPasswordRequired && !hasSession) return showLogin('');
  open({ mode: 'dm' });
}

function showLogin(msg) {
  $('#login').classList.remove('hidden');
  $('#loginMsg').textContent = msg;
  $('#loginForm').onsubmit = (e) => {
    e.preventDefault();
    const password = e.target.elements.password.value;
    if (conn) conn.socket.close();
    open({ mode: 'dm', password });
  };
}

function open(payload) {
  conn = connect(payload, {
    onJoined: () => { $('#login').classList.add('hidden'); },
    onJoinError: (err) => {
      conn.socket.close();
      if (/Passwort/.test(err) && !/Ohne DM-Passwort/.test(err)) showLogin(err);
      else { $('#login').classList.remove('hidden'); $('#loginForm').replaceChildren(h('h1', {}, 'Kein Zugriff'), h('p', {}, err)); }
    },
    onConnection: (ok) => { $('#conn').classList.toggle('on', ok); },
    onState: (s) => { detectDowned(s); state = s; for (const [id, sv] of sheetViews) { const ch = s.characters.find((c) => c.id === id); if (ch && sv.big) sv.update(ch); } setHelpOverrides(s.helpTexts); dice.setLog(s.diceLog || []); dice.setCustom(s.customDice); world.update(s); cards.update(s); render(); },
    onChat: (m) => chat.receive(m),
    onChatHistory: (list) => chat.setHistory(list),
    onInfo: (i) => { info = i; if (i.pendingSave) askRestore(i.pendingSave); if (tab === 'game') renderPanel(true); },
    onSaved: (i) => { if (info) info.lastSaved = i.lastSaved; if (tab === 'game') renderPanel(); },
    onDice: (r) => dice.announce(r),
    onPing: (m) => { window.dnd.lastPing = m; if (board.scene && m.sceneId === board.scene.id) board.showPing(m.x, m.y, m.color, m.name); },
    onStopping: () => {
      $('#login').classList.remove('hidden');
      $('#loginForm').replaceChildren(h('h1', {}, 'Server beendet'), h('p', {}, 'Der Spielstand wurde gespeichert. Du kannst dieses Fenster schließen.'));
    },
    onTokenMoved: (m) => {
      const sc = state && state.scenes.find((s) => s.id === m.sceneId);
      const t = sc && sc.tokens.find((x) => x.id === m.id);
      if (t) { t.x = m.x; t.y = m.y; }
      if (!previewSeat && boardSceneId() === m.sceneId) board.moveToken(m.id, m.x, m.y);
    },
  });
}

const dice = new DicePanel({ isDM: true, act: (a) => conn.act(a) });
// Karten und Stapel: eigene Hand, ziehen, auf den Tisch legen
const cards = new CardsUI({
  isDM: true, act: (a) => act(a), mySeat: () => null, sceneId: () => editScene().id, viewCenter: () => board.viewCenter(),
});
setHelpContext({ isDM: true, act: (a) => conn.act(a) });
const seatName = (n) => {
  const c = state && state.characters.find((x) => x.seat === n);
  const st = state && state.seats.find((x) => x.seat === n);
  return c ? `${c.name}${st && st.playerName ? ` (${st.playerName})` : ''}` : `Platz ${n}`;
};
const chat = new ChatPanel({
  me: 'dm', get conn() { return conn; },
  people: () => (state ? state.seats.filter((x) => x.taken).map((x) => ({ id: x.seat, label: seatName(x.seat) })) : []),
});
const world = new WorldMap({
  isDM: true, act: (a) => conn.act(a), seatName,
  onGoScene: (id) => { if (state.scenes.some((x) => x.id === id)) { editSceneId = id; showContent('scenes'); render(); } },
});
// Runde Knöpfe unten links: Weltkarte · Chat · Tagebuch
const worldFab = h('button.fab.world-fab', { id: 'worldBtn', title: 'Weltkarte', 'aria-label': 'Weltkarte', onclick: () => { world.update(state); world.open(); } }, icon('world', 26));
document.body.append(worldFab);

// Tagebuch (ersetzt den früheren Reiter „Notizen“): Quests, gemeinsame Notizen, privates Tagebuch des DM
const journal = new Journal({
  getState: () => state,
  act: (a) => act(a),
  who: (by) => (by === 'dm' ? 'dir (DM)' : seatName(by)),
  privateText: (st) => st.dmNotes || '',
  savePrivate: (text) => act({ type: 'dm.notes', text }),
  privateHint: 'Nur für dich. Notizen zu einzelnen Szenen findest du unter „Szenen“.',
});
const journalFab = h('button.fab.journal-fab', { id: 'journalBtn', title: 'Tagebuch: Quests, gemeinsame Notizen, privates Tagebuch', 'aria-label': 'Tagebuch', onclick: () => journal.toggle() }, icon('journal', 26));
document.body.append(journalFab);
$('#mapToggle').replaceChildren(icon('map-off', 20)); // Karte aus/ein

// ================================================================ Hilfen

const scene = (id) => state.scenes.find((s) => s.id === id);
const editScene = () => scene(editSceneId) || scene(state.activeSceneId);
const boardSceneId = () => (previewSeat && previewView ? previewView.activeSceneId : editScene()?.id);
const npc = (id) => state.npcs.find((n) => n.id === id);
const character = (id) => state.characters.find((c) => c.id === id);
const act = (a) => conn.act(a);
const seatLabel = (s) => `Platz ${s.seat}${s.playerName ? ` – ${s.playerName}` : ''}`;

function tokenSource(t) {
  if (t.kind === 'npc' && t.refId) return npc(t.refId);
  if (t.kind === 'player' && t.refId) return character(t.refId);
  return null;
}
const hpRatio = (src) => (src && src.hp && src.hp.max > 0 ? src.hp.cur / src.hp.max : null);
const targetOf = (t) => {
  const src = tokenSource(t);
  return src ? { kind: t.kind === 'npc' ? 'npc' : 'character', id: src.id } : null;
};

// ================================================================ Karte

const board = new Board($('#board'), {
  isDM: true,
  showHpBars: true,
  canDrag: () => !previewSeat,
  onMove: (t, x, y, final) => act({ type: 'token.move', sceneId: boardSceneId(), id: t.id, x, y, final }),
  onTokenClick: (t) => {
    if (previewSeat) return;
    if (t.kind === 'npc' && t.refId && npc(t.refId)) openSheet('npcs', t.refId);
    else if (t.kind === 'player' && t.refId && character(t.refId)) openSheet('players', t.refId);
  },
  onTokenContext: (t, x, y) => {
    if (previewSeat) return;
    if (selection.length > 1 && selection.includes(t.id)) selectionMenu(x, y); else tokenMenu(t, x, y);
  },
  onBackgroundClick: (pos) => { hideMenu(); if (placing) placeAt(pos); },
  tokenInfo: (t) => {
    if (previewSeat) {
      return { health: t.condition, conditions: t.conditions || [], down: t.condition === 'am Boden' || t.down, dead: t.condition === 'tot' };
    }
    const src = tokenSource(t);
    return {
      hpRatio: hpRatio(src),
      conditions: src ? src.conditions : t.conditions,
      down: !!src && src.hp.cur <= 0 && !src.dead,
      dead: !!src && t.kind === 'npc' && src.dead,
    };
  },
  canEditDrawing: () => !previewSeat,
  onDrawingChange: (d, patch) => act({ type: 'drawing.update', sceneId: boardSceneId(), id: d.id, patch }),
  onDrawingDelete: (d) => act({ type: 'drawing.delete', sceneId: boardSceneId(), id: d.id }),
  onErase: (d, pieces) => act({ type: 'drawing.erase', sceneId: boardSceneId(), id: d.id, pieces }),
  onDrawingContext: (d, x, y) => { if (!previewSeat) drawingMenu(d, x, y); },
  onCreateDrawing: (d) => act({ type: 'drawing.create', sceneId: editScene().id, drawing: d }),
  onFogShape: (shape) => act({ type: 'fog.add', sceneId: editScene().id, shape }),
  onPaint: (kind, stroke) => act({ type: `${kind}.add`, sceneId: editScene().id, [kind]: stroke }),
  onPing: (p) => conn.ping(boardSceneId(), p.x, p.y),
  onToolDone: () => renderToolbar(),
  onSelectionChange: (ids) => { selection = ids; renderSelbar(); if (tab === 'content' && contentSub === 'tokens') renderPanel(); },
  canDragCard: () => !previewSeat,
  onCardMove: (c, x, y) => cards.tableMove(c, x, y),
  onCardClick: (c) => { if (!previewSeat) cards.tableClick(c); },
  onCardFlip: (c) => { if (!previewSeat) cards.tableFlip(c); },
});

// Bilder aus der Sammlung auf die Karte ziehen (F1, F11)
$('#board').addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/asset')) e.preventDefault(); });
$('#board').addEventListener('drop', (e) => {
  const assetId = e.dataTransfer.getData('text/asset');
  if (!assetId) return;
  e.preventDefault();
  const a = state.assets.find((x) => x.id === assetId);
  if (!a) return;
  const pos = board.worldFromClient(e.clientX, e.clientY);
  if (a.folder === 'objects') { placing = { kind: 'object', assetId: a.id }; placeAt(pos); return; }
  if (a.folder === 'maps') { toast('Karten setzt du über „⋯“ → „Als Karte von …“.', 'error'); return; }
  placing = { kind: 'token', token: { assetId: a.id, name: a.name, kind: 'marker' } };
  placeAt(pos);
});

/** Bild → neuer NPC mit Werten; mit pos gleich auf die Karte setzen. */
async function npcFromImage(a, pos) {
  const r = await act({ type: 'npc.create', name: a.name });
  if (!r || !r.id) return;
  await act({ type: 'npc.update', id: r.id, patch: { portraitAssetId: a.id } });
  if (pos) {
    await act({ type: 'npc.spawn', sceneId: editScene().id, npcId: r.id, labels: [''], hidden: false, size: 1, ...board.snap(pos, 1) });
    toast(`„${a.name}“ ist jetzt ein NPC mit Werten (Reiter NPCs).`);
  } else {
    openSheet('npcs', r.id);
    toast(`NPC „${a.name}“ angelegt. Mit „Auf Karte setzen …“ kommt er auf die Karte.`);
  }
}

async function placeAt(pos) {
  const sc = editScene();
  const p = placing;
  placing = null;
  updateBanner();
  if (p.kind === 'spawn') {
    await act({ type: 'npc.spawn', sceneId: sc.id, npcId: p.npcId, labels: p.labels, style: p.style, hidden: p.hidden, size: p.size, ...board.snap(pos, p.size || 1) });
  } else if (p.kind === 'npcImage') {
    const a = state.assets.find((x) => x.id === p.assetId);
    if (a) await npcFromImage(a, pos);
  } else if (p.kind === 'object') {
    const a = state.assets.find((x) => x.id === p.assetId);
    const w = 2 * sc.grid.size;
    const q = board.snap(pos, 2);
    if (a) await act({ type: 'drawing.create', sceneId: sc.id, drawing: { type: 'image', assetId: a.id, x: q.x, y: q.y, w, h: w * (a.height / a.width), label: '' } });
  } else {
    const q = board.snap(pos, p.token.size || 1);
    await act({ type: 'token.create', sceneId: sc.id, token: { ...p.token, x: q.x, y: q.y } });
  }
}

function startPlacing(p, what) {
  placing = p;
  board.setTool('select');
  renderToolbar();
  if (window.matchMedia('(max-width: 900px)').matches) document.body.classList.remove('panel-open');
  updateBanner(`Tippe auf die Karte, um ${what} zu setzen.`);
}

function updateBanner(msg) {
  const b = $('#banner');
  const parts = [];
  if (previewSeat) parts.push(h('span', {}, `Vorschau: So sieht Platz ${previewSeat} das Spiel, mit Nebel und allem, was verborgen ist. Bearbeiten ist aus.`));
  else if (state && state.editMode) {
    parts.push(h('span', {}, '✏️ Bearbeitungsmodus: Die Spieler sehen die Karte so, wie sie zuletzt live war. Deine Änderungen erscheinen bei ihnen erst, wenn du wieder live schaltest.'),
      h('button.small.primary', { onclick: () => act({ type: 'live.set', live: true }) }, 'Jetzt live schalten'));
  } else if (state && editScene()) {
    const viewers = state.seats.filter((s) => s.sceneId === editScene().id).map((s) => s.seat);
    if (editScene().id !== state.activeSceneId && !viewers.length) {
      parts.push(h('span', {}, `Du bearbeitest „${editScene().name}“. Kein Spieler sieht diese Szene gerade.`));
    } else if (editScene().id !== state.activeSceneId) {
      parts.push(h('span', {}, `Du bearbeitest „${editScene().name}“. Hier sind gerade: Platz ${viewers.join(', ')}.`));
    }
  }
  if (msg || placing) parts.push(h('span', {}, msg || 'Auf die Karte tippen zum Setzen.'), h('button.small', { onclick: () => { placing = null; updateBanner(); } }, 'Abbrechen'));
  b.replaceChildren(...parts);
  b.classList.toggle('hidden', parts.length === 0);
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { placing = null; hideMenu(); setTool('select'); }
});

// ================================================================ Spielstand beim Start

/**
 * Beim Start lädt der Server den letzten Spielstand nicht von selbst. Kleines Fenster:
 * laden, nicht laden (neu beginnen) oder erst herunterladen.
 */
let restoreOpen = false;
function askRestore(ps) {
  if (restoreOpen) return;
  restoreOpen = true;
  const when = ps.savedAt ? new Date(ps.savedAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const decide = async (load) => {
    const r = await conn.request('restore.decide', { load });
    if (!r || !r.ok) return toast((r && r.error) || 'Hat nicht geklappt', 'error');
    overlay.remove(); restoreOpen = false;
    if (info) info.pendingSave = null;
    toast(load ? 'Letzter Spielstand geladen' : 'Neues Spiel. Der alte Spielstand liegt im Ordner „alte-spielstaende“.');
  };
  const details = [
    ps.sceneCount ? `${ps.sceneCount} Szene(n): ${ps.scenes.join(', ')}${ps.sceneCount > ps.scenes.length ? ' …' : ''}` : null,
    ps.characters.length ? `Charaktere: ${ps.characters.join(', ')}` : null,
  ].filter(Boolean);
  const overlay = h('div.overlay.restore-overlay', {}, h('div.dialog.restore-dialog', { role: 'dialog', 'aria-label': 'Letzten Spielstand laden?' },
    h('h3', {}, 'Letzten Spielstand laden?'),
    h('p', {}, when ? `Gespeichert am ${when}.` : 'Es gibt einen gespeicherten Spielstand.'),
    details.length ? h('ul.dialog-list', {}, ...details.map((d) => h('li', {}, d))) : null,
    h('p.hint', {}, 'Bis du dich entscheidest, bleibt der Spielstand unverändert.'),
    h('div.dialog-buttons.restore-buttons', {},
      h('a.button', { href: `/api/export-saved?session=${encodeURIComponent(conn.session)}`, download: '' }, 'Herunterladen'),
      h('button', { type: 'button', onclick: () => decide(false) }, 'Nicht laden'),
      h('button.primary', { type: 'button', onclick: () => decide(true) }, 'Laden'))));
  document.body.append(overlay);
  setTimeout(() => overlay.querySelector('button.primary')?.focus(), 30);
}

// ================================================================ Werkzeugleiste


function renderToolbar() {
  const tb = $('#toolbar');
  const tool = board.tool;
  const btn = (key) => h(`button.tool${tool === key ? '.active' : ''}`, { title: TOOLS[key], 'aria-label': TOOLS[key], onclick: () => setTool(key) }, icon(key));
  // Zeichnen und Malen steht nur noch unter „Inhalte → Zeichnen und Malen“
  tb.replaceChildren(
    btn('select'), btn('measure'), btn('ping'), dice.button,
    h('span.tb-sep'),
    h('button.tool', { title: 'Objekt aus der Bildersammlung setzen (z. B. Wagen, Tür)', 'aria-label': 'Objekt setzen', onclick: placeObject }, icon('object')),
    h('button.tool', { title: 'Zauberschablone setzen (Kreis, Kegel, Linie, Würfel)', 'aria-label': 'Zauberschablone setzen', onclick: () => placeTemplate() }, icon('template')),
    ...(isPaintTool(tool) ? [h('button.tool.active.tb-current', { title: `${TOOLS[tool]} – antippen zum Beenden`, 'aria-label': `${TOOLS[tool]} beenden`, onclick: () => setTool('select') }, icon(tool))] : []),
  );
}

/** Zeichnen- und Malwerkzeuge (nur im Unterreiter „Zeichnen und Malen“ wählbar). */
const PAINT_TOOLS = new Set(['rect', 'ellipse', 'line', 'eraser', 'fog-rect-reveal', 'fog-rect-hide', 'fog-brush-reveal', 'fog-brush-hide',
  ...['light', 'fire', 'cloud', 'bolt'].flatMap((k) => [`${k}-brush`, `${k}-eraser`])]);
const isPaintTool = (t) => PAINT_TOOLS.has(t);

/** Werkzeug wählen; ein aktives Malwerkzeug steht zusätzlich unten in der Werkzeugleiste (antippen = beenden). */
function setTool(key) {
  board.setTool(key);
  renderToolbar();
  if (tab === 'content' && contentSub === 'paint') renderPanel(true);
  // Am Handy liegt die Seitenleiste über der Karte: zum Malen zuklappen
  if (isPaintTool(key) && window.matchMedia('(max-width: 900px)').matches) document.body.classList.remove('panel-open');
}

async function placeObject(assetId) {
  if (!galleryAssets('objects').length) return toast('Erst Bilder in den Ordner „Objekte“ laden (Inhalte → Bilder).', 'error');
  const r = await dialog({ title: 'Objekt setzen', body: 'Ein Bild als eckiges, drehbares Objekt auf die Karte legen, z. B. Wagen, Tür, Tisch.',
    fields: [{ name: 'asset', label: 'Bild', type: 'select', value: typeof assetId === 'string' ? assetId : galleryAssets('objects')[0].id, options: galleryAssets('objects').map((a) => ({ value: a.id, label: a.name })) },
      { name: 'cells', label: 'Breite in Feldern', type: 'number', value: 2, step: 0.5, min: 0.5 }], okText: 'Auf die Karte tippen …' });
  if (!r) return;
  const a = state.assets.find((x) => x.id === r.asset);
  const g = editScene().grid.size;
  const w = Math.max(10, r.cells * g);
  board.setTool('place-image', { drawing: { type: 'image', assetId: a.id, w, h: w * (a.height / a.width), label: '' } });
  renderToolbar();
  updateBanner('Auf die Karte tippen, um das Objekt zu setzen. Danach kannst du es drehen und skalieren.');
}

async function placeTemplate(forPlayer = false) {
  const r = await dialog({ title: 'Zauberschablone', fields: [
    { name: 'shape', label: 'Form', type: 'select', value: 'circle', options: [
      { value: 'circle', label: 'Kreis/Kugel (Radius)' }, { value: 'cone', label: 'Kegel (Länge)' },
      { value: 'line', label: 'Linie (Länge, 5 ft breit)' }, { value: 'square', label: 'Würfel (Kantenlänge)' }] },
    { name: 'sizeFt', label: 'Größe in Fuß', type: 'number', value: 20, step: 5, min: 5 },
    { name: 'fill', label: 'Farbe', type: 'color', value: '#f26b1d' },
  ], okText: 'Auf die Karte tippen …' });
  if (!r) return;
  board.setTool('place-template', { drawing: { type: 'template', shape: r.shape, sizeFt: r.sizeFt, fill: r.fill, stroke: '#b2410e' } });
  renderToolbar();
  updateBanner('Auf die Karte tippen: Dort ist der Ursprung. Danach mit dem Drehgriff ausrichten.');
  return forPlayer;
}

// ================================================================ Menüs

function hideMenu() { $('#ctxMenu').classList.add('hidden'); }

function showMenu(title, items, x, y) {
  const menu = $('#ctxMenu');
  menu.replaceChildren(h('div.ctx-title', {}, title),
    ...items.filter(Boolean).map(([label, fn, cls]) => h(`button${cls ? '.' + cls : ''}`, { onclick: () => { hideMenu(); fn(); } }, label)));
  menu.classList.remove('hidden');
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 8))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 8))}px`;
}
document.addEventListener('pointerdown', (e) => { if (!$('#ctxMenu').contains(e.target)) hideMenu(); });

function tokenMenu(t, x, y) {
  const sc = editScene();
  const src = tokenSource(t);
  const tgt = targetOf(t);
  showMenu(t.name || t.label || 'Figur', [
    tgt ? ['Schaden / Heilung …', () => hpDialog([tgt], t.name)] : null,
    ['Zustände …', async () => {
      const list = await editConditions(src ? src.conditions : t.conditions, `Zustände: ${t.name || 'Figur'}`);
      if (list) act({ type: 'conditions.set', target: tgt || { kind: 'token', sceneId: sc.id, id: t.id }, conditions: list });
    }],
    src && t.kind === 'npc' && src.hp.cur <= 0 ? [src.dead ? 'Doch nur am Boden' : 'Als tot markieren', () => act({ type: 'npc.update', id: src.id, patch: { dead: !src.dead } })] : null,
    [t.hidden ? 'Aufdecken (für Spieler sichtbar)' : 'Verstecken (nur du siehst sie)', () => act({ type: 'token.update', sceneId: sc.id, id: t.id, patch: { hidden: !t.hidden } })],
    ['Sichtbar für …', () => visibilityDialog([t])],
    ['Bearbeiten …', () => editToken(t)],
    src ? ['Werte öffnen', () => openSheet(t.kind === 'npc' ? 'npcs' : 'players', src.id)] : null,
    src && !state.initiative.entries.some((e) => e.refId === src.id || (e.refIds || []).includes(src.id)) ? ['In Porträtleiste', () => act({ type: 'initiative.add', kind: t.kind === 'npc' ? 'npc' : 'character', refId: src.id })] : null,
    ['Größer', () => act({ type: 'token.update', sceneId: sc.id, id: t.id, patch: { size: (t.size || 1) + 0.5 } })],
    ['Kleiner', () => act({ type: 'token.update', sceneId: sc.id, id: t.id, patch: { size: Math.max(0.5, (t.size || 1) - 0.5) } })],
    ['Kopieren', () => act({ type: 'token.duplicate', sceneId: sc.id, id: t.id })],
    ['Nach vorne', () => act({ type: 'token.toFront', sceneId: sc.id, id: t.id })],
    ['Löschen', async () => {
      if (await dialog({ title: 'Figur löschen?', body: t.name || t.label || 'Diese Figur', okText: 'Löschen', danger: true })) act({ type: 'token.delete', sceneId: sc.id, id: t.id });
    }, 'danger'],
  ], x, y);
}

function selectedTokens() {
  const sc = editScene();
  return selection.map((id) => sc.tokens.find((t) => t.id === id)).filter(Boolean);
}

function selectionMenu(x, y) {
  const toks = selectedTokens();
  const sc = editScene();
  const targets = toks.map(targetOf).filter(Boolean);
  const npcIds = toks.filter((t) => t.kind === 'npc' && t.refId && npc(t.refId)).map((t) => t.refId);
  showMenu(`${toks.length} Figuren`, [
    targets.length ? ['Schaden / Heilung für alle …', () => hpDialog(targets, `${targets.length} Figuren`)] : null,
    ['Zustand für alle …', async () => {
      const list = await editConditions([], `Zustände für ${toks.length} Figuren (werden ergänzt)`);
      if (!list) return;
      for (const t of toks) {
        const src = tokenSource(t);
        const cur = src ? src.conditions : t.conditions || [];
        const merged = [...cur, ...list.filter((n) => !cur.some((c) => c.key === n.key && (n.key !== 'custom' || c.label === n.label)))];
        await act({ type: 'conditions.set', target: targetOf(t) || { kind: 'token', sceneId: sc.id, id: t.id }, conditions: merged });
      }
    }],
    ['Alle aufdecken', () => act({ type: 'token.updateMany', sceneId: sc.id, ids: selection, patch: { hidden: false } })],
    ['Alle verstecken', () => act({ type: 'token.updateMany', sceneId: sc.id, ids: selection, patch: { hidden: true } })],
    ['Sichtbar für …', () => visibilityDialog(toks)],
    targets.length ? ['Einzeln in die Porträtleiste', async () => {
      for (const t of toks) {
        const tgt = targetOf(t);
        if (tgt && !state.initiative.entries.some((e) => e.refId === tgt.id || (e.refIds || []).includes(tgt.id))) await act({ type: 'initiative.add', kind: tgt.kind, refId: tgt.id });
      }
    }] : null,
    npcIds.length > 1 ? ['Als Gruppe in die Porträtleiste (ein Eintrag)', () => groupDialog(npcIds)] : null,
    ['Auswahl aufheben', () => board.clearSelection()],
    ['Alle löschen', async () => {
      if (await dialog({ title: `${toks.length} Figuren löschen?`, okText: 'Löschen', danger: true })) { await act({ type: 'token.delete', sceneId: sc.id, ids: selection }); board.clearSelection(); }
    }, 'danger'],
  ], x, y);
}

function renderSelbar() {
  const bar = $('#selbar');
  if (selection.length < 1) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  bar.replaceChildren(h('span', {}, `${selection.length} markiert`),
    h('button.small.primary', { onclick: (e) => selectionMenu(e.clientX, e.clientY - 200) }, 'Aktionen …'),
    h('button.small', { onclick: () => board.clearSelection() }, 'Aufheben'));
}

async function hpDialog(targets, title) {
  const r = await dialog({
    title: `Schaden / Heilung: ${title}`,
    fields: [{ name: 'amount', label: 'Betrag', type: 'number', value: '', min: 0 }],
    buttons: [{ label: 'Schaden', value: 'damage', cls: 'danger' }, { label: 'Heilung', value: 'heal', cls: 'good' }, { label: 'Temporäre HP', value: 'temp', cls: '' }],
  });
  if (!r || !r.amount) return;
  await act({ type: 'hp.apply', targets, amount: r.amount, mode: r._button || 'damage' });
}

async function visibilityDialog(toks) {
  const sc = editScene();
  const first = toks[0];
  const r = await dialog({
    title: toks.length > 1 ? `Sichtbar für (${toks.length} Figuren)` : `Sichtbar für: ${first.name || 'Figur'}`,
    body: 'Zum Beispiel nach einem Wahrnehmungswurf: nur wer ihn geschafft hat, sieht die Figur. Keiner angehakt = für alle sichtbar.',
    fields: [{ name: 'seats', label: 'Plätze', type: 'checks', value: (first.visibleTo || []).map(String), options: state.seats.map((s) => ({ value: String(s.seat), label: seatLabel(s) })) }],
    okText: 'Übernehmen',
  });
  if (!r) return;
  const visibleTo = r.seats.length ? r.seats.map(Number) : null;
  await act({ type: 'token.updateMany', sceneId: sc.id, ids: toks.map((t) => t.id), patch: { visibleTo, hidden: false } });
}

function drawingMenu(d, x, y) {
  const sc = editScene();
  const upd = (patch) => act({ type: 'drawing.update', sceneId: sc.id, id: d.id, patch });
  showMenu(d.label || { rect: 'Rechteck', ellipse: 'Ellipse', line: 'Linie', image: 'Objekt', template: 'Schablone' }[d.type], [
    ['Bearbeiten …', async () => {
      const fields = [{ name: 'label', label: 'Beschriftung', value: d.label || '' }];
      if (d.type !== 'image') fields.push({ name: 'stroke', label: 'Linienfarbe', type: 'color', value: d.stroke || '#2b2118' });
      if (['rect', 'ellipse', 'template'].includes(d.type)) fields.push({ name: 'fill', label: 'Füllfarbe', type: 'color', value: d.fill || '#8a6d3b' }, { name: 'nofill', label: 'ohne Füllung', type: 'checkbox', value: !d.fill && d.type !== 'template' });
      if (d.type === 'template') fields.push({ name: 'sizeFt', label: 'Größe in Fuß', type: 'number', value: d.sizeFt, step: 5 });
      fields.push({ name: 'opacity', label: 'Deckkraft (0.1–1)', type: 'number', value: d.opacity ?? 1, step: 0.1, min: 0.1, max: 1 });
      const r = await dialog({ title: 'Zeichnung bearbeiten', fields, okText: 'Speichern' });
      if (!r) return;
      const patch = { label: r.label, opacity: r.opacity };
      if ('stroke' in r) patch.stroke = r.stroke;
      if ('fill' in r) patch.fill = r.nofill ? null : r.fill;
      if ('sizeFt' in r) patch.sizeFt = r.sizeFt;
      upd(patch);
    }],
    [d.hidden ? 'Für Spieler zeigen' : 'Vor Spielern verstecken', () => upd({ hidden: !d.hidden })],
    [d.locked ? 'Entsperren' : 'Sperren (nicht verschiebbar)', () => upd({ locked: !d.locked })],
    ['Nach vorne', () => act({ type: 'drawing.order', sceneId: sc.id, id: d.id, where: 'front' })],
    ['Nach hinten', () => act({ type: 'drawing.order', sceneId: sc.id, id: d.id, where: 'back' })],
    ['Löschen', () => act({ type: 'drawing.delete', sceneId: sc.id, id: d.id }), 'danger'],
  ], x, y);
}

async function editToken(t) {
  const sc = editScene();
  const seatOpts = [{ value: '', label: 'niemand (nur DM bewegt)' }, ...state.seats.map((s) => ({ value: String(s.seat), label: seatLabel(s) }))];
  const linkOpts = [{ value: '', label: 'nichts (reine Figur)' },
    ...state.characters.map((c) => ({ value: `player:${c.id}`, label: `Spieler: ${c.name}` })),
    ...state.npcs.map((n) => ({ value: `npc:${n.id}`, label: `NPC: ${n.name}` }))];
  const assetOpts = [{ value: '', label: 'kein Bild (Farbe)' }, ...[...galleryAssets('characters'), ...galleryAssets('objects')].map((a) => ({ value: a.id, label: a.name }))];
  const res = await dialog({
    title: 'Figur bearbeiten',
    fields: [
      { name: 'name', label: 'Name (F4)', value: t.name },
      { name: 'label', label: 'Kennung, z. B. 1 oder A (F3)', value: t.label },
      { name: 'assetId', label: 'Bild (F5)', type: 'select', value: t.assetId || '', options: assetOpts },
      { name: 'size', label: 'Größe in Feldern (F9)', type: 'number', step: 0.5, min: 0.5, value: t.size || 1 },
      { name: 'link', label: 'Verknüpft mit (F12)', type: 'select', value: t.refId ? `${t.kind === 'npc' ? 'npc' : 'player'}:${t.refId}` : '', options: linkOpts },
      { name: 'ownerSeat', label: 'Darf bewegen (F7)', type: 'select', value: t.ownerSeat ? String(t.ownerSeat) : '', options: seatOpts },
      { name: 'color', label: 'Hintergrundfarbe (ohne Bild oder hinter durchsichtigen PNGs)', type: 'color', value: t.color || '#8a6d3b' },
      { name: 'badgeOn', label: 'Farbmarker (farbiger Kreis statt Kennung)', type: 'checkbox', value: !!t.badgeColor },
      { name: 'badgeColor', label: 'Farbe des Markers', type: 'color', value: t.badgeColor || '#e53935' },
    ],
    okText: 'Speichern',
  });
  if (!res) return;
  const [kind, refId] = res.link ? res.link.split(':') : ['marker', null];
  act({ type: 'token.update', sceneId: sc.id, id: t.id, patch: {
    name: res.name, label: res.label, assetId: res.assetId || null, size: res.size, kind, refId,
    ownerSeat: res.ownerSeat ? Number(res.ownerSeat) : null, color: res.color, badgeColor: res.badgeOn ? res.badgeColor : null,
  } });
}

async function groupDialog(preselected = []) {
  if (!state.npcs.length) return toast('Noch keine NPCs.', 'error');
  const r = await dialog({
    title: 'Gruppe für die Porträtleiste',
    body: 'Mehrere NPCs teilen sich einen Eintrag, z. B. „Goblins 15“. Einzelne Einträge dieser NPCs wandern in die Gruppe.',
    fields: [
      { name: 'name', label: 'Name', value: 'Goblins' },
      { name: 'value', label: 'Initiativwert (optional)', type: 'number', value: '' },
      { name: 'ids', label: 'NPCs', type: 'checks', value: preselected, options: state.npcs.map((n) => ({ value: n.id, label: n.name })) },
    ],
    okText: 'Gruppe anlegen',
  });
  if (!r || !r.ids.length) return;
  await act({ type: 'initiative.addGroup', name: r.name, refIds: r.ids, value: r.value });
}

// ================================================================ "Tot oder am Boden?" (P5)

function detectDowned(next) {
  const nextMap = new Map(next.npcs.map((n) => [n.id, n.hp.cur]));
  if (state) {
    for (const n of next.npcs) {
      const before = prevNpcHp.get(n.id);
      if (before !== undefined && before > 0 && n.hp.cur <= 0 && !n.dead) downQueue.push(n.id);
    }
  }
  prevNpcHp = nextMap;
  if (!downDialogOpen) askNextDowned();
}

async function askNextDowned() {
  const id = downQueue.shift();
  if (!id) return;
  const n = npc(id) || (state && state.npcs.find((x) => x.id === id));
  if (!n) return askNextDowned();
  downDialogOpen = true;
  const r = await dialog({
    title: `${n.name} ist auf 0 HP`,
    body: 'Tot oder nur am Boden (bewusstlos, z. B. für ein Verhör)? Spieler sehen „tot“ oder „am Boden“.',
    buttons: [{ label: 'Am Boden', value: 'down', cls: '' }, { label: 'Tot', value: 'dead', cls: 'danger' }],
    cancelText: 'Später',
  });
  downDialogOpen = false;
  if (r === 'dead') await act({ type: 'npc.update', id, patch: { dead: true } });
  askNextDowned();
}

// ================================================================ Kopfzeile

$('#editScene').onchange = (e) => { editSceneId = e.target.value; render(); };
$('#goLive').onclick = () => {
  const elsewhere = state.seats.filter((s) => s.sceneId !== state.activeSceneId);
  // Live-Szene: Knopf schaltet zwischen „Live“ und „Bearbeiten“ (Spieler sehen dann den letzten Live-Stand)
  if (editScene().id === state.activeSceneId && !elsewhere.length) return act({ type: 'live.set', live: !!state.editMode });
  return act({ type: 'scene.activate', id: editScene().id });
};
$('#preview').onchange = async (e) => {
  previewSeat = Number(e.target.value);
  previewView = null;
  board.fittedSceneId = null;
  if (previewSeat) await refreshPreview();
  render();
};
$('#zoomIn').onclick = () => board.zoomBy(1.25);
$('#zoomOut').onclick = () => board.zoomBy(0.8);
$('#zoomFit').onclick = () => board.fit();
$('#panelToggle').onclick = () => document.body.classList.toggle('panel-open');
$$('#tabs button').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; panelDirty = false; renderPanel(true); }; });
$('#panel').addEventListener('focusout', () => setTimeout(() => { if (panelDirty && !panelFocused()) renderPanel(); }, 50));

async function refreshPreview() {
  const r = await conn.request('preview', previewSeat);
  previewView = r && r.ok ? r.view : null;
}

function renderTopbar() {
  const live = scene(state.activeSceneId);
  $('#liveName').textContent = live ? live.name : '–';
  const elsewhere = state.seats.filter((s) => s.sceneId !== state.activeSceneId);
  $('#splitInfo').textContent = elsewhere.length ? ` (Platz ${elsewhere.map((s) => s.seat).join(', ')} woanders)` : '';
  const sel = $('#editScene');
  sel.replaceChildren(...state.scenes.map((s) => h('option', { value: s.id, selected: s.id === editScene().id }, `${s.name}${s.id === state.activeSceneId ? ' (live)' : ''}`)));
  const isLive = editScene().id === state.activeSceneId && !elsewhere.length;
  const btn = $('#goLive');
  btn.disabled = false;
  btn.classList.toggle('is-live', isLive && !state.editMode);
  btn.classList.toggle('is-editing', !!state.editMode);
  if (isLive) {
    btn.textContent = state.editMode ? '✏️ Bearbeitung · Live schalten' : '🟢 Ist live';
    btn.title = state.editMode
      ? 'Bearbeitungsmodus: Die Spieler sehen noch den letzten Live-Stand. Antippen = alle Änderungen sofort für die Spieler freigeben.'
      : 'Die Spieler sehen jede Änderung sofort. Antippen = Bearbeitungsmodus: Die Karte bleibt für die Spieler auf dem jetzigen Stand, bis du wieder live schaltest.';
  } else {
    btn.textContent = editScene().id === state.activeSceneId ? 'Alle hierher' : 'Live schalten';
    btn.title = 'Diese Szene für alle Spieler anzeigen (S3)';
  }
  const pv = $('#preview');
  pv.replaceChildren(h('option', { value: '0' }, 'aus'), ...state.seats.map((s) => h('option', { value: s.seat, selected: s.seat === previewSeat }, `Platz ${s.seat}${s.playerName ? ` (${s.playerName})` : ''}`)));
}

// ================================================================ Gesamtdarstellung

let lastNight = null;
async function render() {
  if (!state) return;
  // Eine gerade angelegte Szene ist evtl. noch nicht im Stand (Antwort kommt vor dem Update):
  // editScene() greift dann kurz auf die Live-Szene zurück, die Auswahl bleibt aber erhalten.
  if (!editSceneId) editSceneId = state.activeSceneId;
  if (previewSeat > state.seats.length) previewSeat = 0;
  renderTopbar();
  updateBanner();
  // Kerzen-Werkzeug nur bei Nacht: Werkzeugleiste anpassen, wenn sich das ändert
  const night = !!editScene().night;
  if (night !== lastNight) { lastNight = night; renderToolbar(); }
  if (previewSeat) {
    await refreshPreview();
    if (previewView) board.setData(previewView, previewView.scenes[0]);
  } else {
    board.setData(state, editScene());
  }
  renderInitiativeBar();
  renderPanel();
}

function renderInitiativeBar() {
  if (previewSeat && previewView) {
    renderInitiative($('#initiative'), previewView.initiative.entries, { isDM: false, currentId: previewView.initiative.currentId, state: previewView, round: previewView.initiative.round, effects: previewView.effects });
    return;
  }
  const entries = state.initiative.entries.map((e) => {
    if (e.kind === 'group') {
      const members = e.refIds.map(npc).filter(Boolean);
      return { ...e, portraitAssetId: members.find((m) => m.portraitAssetId)?.portraitAssetId || null, count: members.length, hiddenNow: !e.visibleSeats.length };
    }
    const src = e.kind === 'npc' ? npc(e.refId) : character(e.refId);
    return { ...e, name: src ? src.name : '?', portraitAssetId: src ? src.portraitAssetId : null,
      condition: e.kind === 'npc' && src ? src.condition : undefined, conditions: src ? src.conditions : [],
      color: state.scenes.flatMap((x) => x.tokens).find((t) => t.refId === e.refId && t.color)?.color || null,
      badgeColor: state.scenes.flatMap((x) => x.tokens).find((t) => t.refId === e.refId && t.badgeColor)?.badgeColor || null,
      label: state.scenes.flatMap((x) => x.tokens).find((t) => t.refId === e.refId && t.label)?.label || '',
      hiddenNow: e.kind !== 'character' && !e.visibleSeats.length };
  });
  renderInitiative($('#initiative'), entries, {
    isDM: true, currentId: state.initiative.currentId, state, round: state.initiative.round, effects: state.effects,
    onRound: (round) => act({ type: 'initiative.round', round }),
    onEffectAdd: (e) => act({ type: 'effect.add', ...e }),
    onEffectUpdate: (id, patch) => act({ type: 'effect.update', id, patch }),
    onEffectDelete: (id) => act({ type: 'effect.delete', id }),
    onReorder: (ids) => act({ type: 'initiative.reorder', ids }),
    onSetCurrent: (id) => act({ type: 'initiative.setCurrent', id }),
    onOpen: (e) => {
      if (e.kind === 'character') return openSheet('players', e.refId);
      const id = e.kind === 'group' ? (e.refIds || []).find((r) => npc(r)) : e.refId;
      if (id && npc(id)) openSheet('npcs', id);
    },
    onRemove: (id) => act({ type: 'initiative.remove', id }),
    onNext: () => act({ type: 'initiative.next' }),
    onPrev: () => act({ type: 'initiative.prev' }),
    onSort: () => act({ type: 'initiative.sort', startTop: true }),
    onRollNpcs: async () => {
      const r = await act({ type: 'initiative.rollNpcs' });
      if (r && r.rolls) toast(`Initiative für ${r.rolls.length} NPC-Einträge gewürfelt. Sortieren nicht vergessen.`);
    },
    onValue: (id, value) => act({ type: 'initiative.update', id, patch: { value } }),
    onVisibility: (id, visibility) => act({ type: 'initiative.update', id, patch: { visibility } }),
    onClear: async () => { if (await dialog({ title: 'Porträtleiste leeren?', body: 'Der Kampf ist vorbei: Runde wieder 1, alle Effekttimer werden entfernt.', okText: 'Leeren', danger: true })) act({ type: 'initiative.clear' }); },
  });
}

function panelFocused() {
  const a = document.activeElement;
  // Kästchen und Regler blockieren das Neuzeichnen nicht, nur Textfelder und Auswahllisten
  return $('#tabBody').contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && !['checkbox', 'radio', 'range', 'color'].includes(a.type);
}

function renderPanel(force = false) {
  if (!state) return;
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  for (const [id, entry] of sheets) {
    const src = npc(id) || character(id);
    if (src) entry.sheet.update(src, state);
  }
  if (invEditor && selected.inventory && character(selected.inventory)) invEditor.update(character(selected.inventory));
  for (const [id, ab] of abilitySheets) { const c = character(id) || npc(id); if (c) ab.update(c); }
  journal.update();
  if (!force && panelFocused()) { panelDirty = true; return; }
  panelDirty = false;
  const body = $('#tabBody');
  const scroll = body.scrollTop;
  body.replaceChildren(...({
    content: tabContent, players: tabPlayers, npcs: tabNpcs, inventory: tabInventory, game: tabGame,
  }[tab])().filter((x) => x !== null && x !== undefined && x !== false));
  body.scrollTop = scroll;
}

// ================================================================ Tab: Inhalte (Unterreiter)

function tabContent() {
  const fn = { scenes: tabScenes, tokens: tabTokens, images: tabImages, paint: tabPaint, cards: tabCards, rules: tabRules }[contentSub] || tabScenes;
  return [
    h('div.subtabs.content-subtabs', { role: 'tablist' },
      ...CONTENT_SUBS.map(([id, label]) => h(`button.subtab${contentSub === id ? '.active' : ''}`, {
        role: 'tab', 'aria-selected': String(contentSub === id), dataset: { sub: id },
        onclick: () => { if (contentSub !== id) { contentSub = id; renderPanel(true); $('#tabBody').scrollTop = 0; } },
      }, label))),
    ...fn(),
  ];
}

// ================================================================ Unterreiter: Regeln (SRD 5.2 + Homebrew)

let srdData = null; // 2024 (für die Auswahllisten), dazu die Lizenzangaben beider Regelwerke
let srdMetas = [];
function tabRules() {
  if (!srdData) {
    Promise.all([loadSrd('srd52'), loadSrd('srd51')]).then(([d52, d51]) => {
      srdData = d52; srdMetas = [d52.meta, d51.meta];
      if (tab === 'content' && contentSub === 'rules') renderPanel(true);
    }).catch(() => {});
  }
  return homebrewManager(state, { act: (a) => act(a), db: srdData ? rulesDb(srdData, state.homebrew || {}) : null, metas: srdMetas });
}

// ---------- Charakterbogen-Ansicht und Assistent (DM für jeden Charakter) ----------
const sheetViews = new Map();
function openSheetView(id) {
  let sv = sheetViews.get(id);
  const fresh = () => state.characters.find((c) => c.id === id);
  if (!sv) {
    const onPatch = (patch) => act({ type: 'character.update', id, patch });
    sv = new SheetView(h('div'), {
      canEdit: true, getState: () => state, onPatch,
      onCreate: () => Builder.open({ character: fresh(), state, onPatch, mode: 'create' }),
      onLevelUp: () => Builder.open({ character: fresh(), state, onPatch, mode: 'levelup' }),
    });
    sheetViews.set(id, sv);
  }
  sv.update(fresh());
  sv.open();
}

// ================================================================ Unterreiter: Karten

function tabCards() {
  return deckManager(state, {
    act: (a) => act(a),
    pickImage: () => pickAndUploadImages(conn.session, { multiple: true, folder: 'misc' }),
  });
}

// ================================================================ Unterreiter: Zeichnen und Malen

function tabPaint() {
  const sc = editScene();
  const tool = (key, label) => h(`button.small.tool-btn${board.tool === key ? '.active' : ''}`, {
    title: TOOLS[key], onclick: () => setTool(board.tool === key ? 'select' : key),
  }, icon(key, 18), ` ${label}`);
  const drawn = sc.drawings.filter((d) => ['rect', 'ellipse', 'line'].includes(d.type));
  return [
    // Linienmodus: gilt für Freihand, Radierer und alle Pinsel
    h('div.straight-toggle', {},
      h(`button.small.tool-btn${board.straightLines ? '.active' : ''}`, { 'aria-pressed': String(board.straightLines), dataset: { straight: '' },
        title: 'Nur gerade Linien: Anfang antippen, ziehen, loslassen. Gilt für Freihand, Radierer und alle Pinsel.',
        onclick: () => { board.straightLines = !board.straightLines; renderPanel(true); } }, icon('straight', 18), ` Linienmodus: ${board.straightLines ? 'an' : 'aus'}`),
      h('span.hint', {}, board.straightLines ? 'Nur gerade Linien; Richtung und Länge legst du beim Ziehen fest.' : 'Freies Malen wie mit einem Stift.')),
    h('fieldset.lights-box', {}, h('legend', {}, 'Zeichnen'),
      h('p.hint', {}, 'Rechtecke, Ellipsen und Freihandlinien, z. B. für Deckung, Gelände oder einen brennenden Busch. Ausgewählte Zeichnung löschen: 🗑 am Rahmen oder Entf.'),
      h('div.row.wrap', {}, tool('rect', 'Rechteck'), tool('ellipse', 'Ellipse'), tool('line', 'Freihand'), tool('eraser', 'Radierer')),
      drawStyleControls(),
      drawn.length ? h('ul.list', {}, ...drawn.map((d) => h('li', {},
        icon(d.type, 16),
        h('span', {}, d.label || { rect: 'Rechteck', ellipse: 'Ellipse', line: 'Linie' }[d.type]),
        h('span.spacer'),
        h('button.icon', { title: d.hidden ? 'Zeigen' : 'Verstecken', onclick: () => act({ type: 'drawing.update', sceneId: sc.id, id: d.id, patch: { hidden: !d.hidden } }) }, d.hidden ? '🙈' : '👁'),
        h('button.icon', { title: 'Löschen', onclick: () => act({ type: 'drawing.delete', sceneId: sc.id, id: d.id }) }, '🗑')))) : null),
    h('fieldset.lights-box', {}, h('legend', {}, 'Fog of War (Sicht der Spieler)'),
      h('label.check', {}, h('input', { type: 'checkbox', checked: sc.fog.enabled, onchange: (e) => act({ type: 'fog.update', sceneId: sc.id, patch: { enabled: e.target.checked } }) }), 'Nebel an (Spieler sehen nur Aufgedecktes)'),
      h('div.row.wrap', {}, tool('fog-rect-reveal', 'Feld aufdecken'), tool('fog-rect-hide', 'Feld verdecken'), tool('fog-brush-reveal', 'Pinsel aufdecken'), tool('fog-brush-hide', 'Pinsel verdecken')),
      paintRange('Pinselgröße', 15, 300, 1, board.brushSizes.fog, (v) => { board.brushSizes.fog = v; }, ['klein', 'groß']),
      h('div.row.wrap', {},
        h('button.small', { onclick: () => act({ type: 'fog.reset', sceneId: sc.id, mode: 'hideAll' }) }, 'Alles verdecken'),
        h('button.small', { onclick: () => act({ type: 'fog.reset', sceneId: sc.id, mode: 'revealAll' }) }, 'Alles aufdecken'),
        h('button.small', { disabled: !sc.fog.shapes.length, onclick: () => act({ type: 'fog.undo', sceneId: sc.id }) }, 'Rückgängig')),
      h('p.hint', {}, 'Du siehst den Nebel halb durchsichtig, die Spieler schwarz. Figuren im Nebel kommen bei den Spielern gar nicht erst an.')),
    paintBox(sc, 'light'),
    paintBox(sc, 'fire'),
    tintBox(sc),
    paintBox(sc, 'cloud'),
    paintBox(sc, 'bolt'),
    h('fieldset.lights-box', {}, h('legend', {}, icon('rain', 18), ' Regen'),
      h('p.hint', {}, 'Animierter Regen über der ganzen Karte, für alle sichtbar.'),
      h('div.row.wrap', {}, ...[['off', 'Aus'], ['light', 'Niesel'], ['medium', 'Regen'], ['heavy', 'Starkregen']].map(([v, l]) =>
        h(`button.small${(sc.rain || 'off') === v ? '.primary' : ''}`, { 'aria-pressed': String((sc.rain || 'off') === v), dataset: { rain: v },
          onclick: () => act({ type: 'scene.update', id: sc.id, patch: { rain: v } }) }, l)))),
  ];
}

// ================================================================ Tab: Szenen (S1–S8, T2, Nebel)

function tabScenes() {
  const sc = editScene();
  const list = h('ul.list', {}, ...state.scenes.map((s, i) => {
    const here = state.seats.filter((x) => x.sceneId === s.id).length;
    return h(`li${s.id === sc.id ? '.selected' : ''}`, {},
      h('button.link', { onclick: () => { editSceneId = s.id; render(); } }, s.name),
      s.id === state.activeSceneId ? h('span.badge.live', {}, 'live') : null,
      here && s.id !== state.activeSceneId ? h('span.badge', {}, `${here} Spieler`) : null,
      h('span.spacer'),
      h('button.icon', { title: 'Nach oben', disabled: i === 0, onclick: () => moveScene(i, -1) }, '↑'),
      h('button.icon', { title: 'Kopieren', onclick: () => act({ type: 'scene.duplicate', id: s.id }) }, '⧉'),
      h('button.icon', { title: 'Löschen', onclick: async () => {
        if (await dialog({ title: `„${s.name}“ löschen?`, body: 'Alle Figuren und Zeichnungen dieser Szene gehen verloren.', okText: 'Löschen', danger: true })) act({ type: 'scene.delete', id: s.id });
      } }, '🗑'));
  }));

  const update = (patch) => act({ type: 'scene.update', id: sc.id, patch });
  const g = sc.grid;
  const bgAsset = sc.background && state.assets.find((a) => a.id === sc.background.assetId);
  const notes = debounce((v) => update({ notes: v }), 600);

  return [
    h('div.section-head', {}, h('h3', {}, 'Szenen'), h('button.small.primary', { onclick: async () => {
      const r = await dialog({ title: 'Neue Szene', fields: [{ name: 'name', label: 'Name', value: '' }], okText: 'Anlegen' });
      if (r) { const res = await act({ type: 'scene.create', name: r.name }); if (res) { editSceneId = res.id; render(); } }
    } }, '+ Neue Szene'),
      h('button.small', { title: 'Gespeicherte Karte (Bild mit Raster) als neue Szene laden', onclick: () => importMap() }, 'Karte laden …')),
    list,
    h('p.hint', {}, 'Jede Szene hat ihre eigene Porträtleiste. Eine neue Szene startet leer: ohne Karte, ohne Figuren, mit leerer Leiste. Beim Wechsel mit „Live schalten“ bleibt die Leiste der alten Szene dort erhalten.'),
    h('h3', {}, `Einstellungen: ${sc.name}`),
    h('label.field', {}, h('span', {}, 'Name'), h('input', { value: sc.name, onchange: (e) => update({ name: e.target.value }) })),
    h('div.field', {}, h('span', {}, 'Hintergrund'),
      h('div.row', {},
        bgAsset ? h('img.thumb', { src: assetUrl(state, bgAsset.id), alt: '' }) : h('em', {}, 'kein Bild'),
        h('button.small', { onclick: async () => {
          const [a] = await pickAndUploadImages(conn.session, { multiple: false, folder: 'maps' }).catch((e) => { toast(e.message, 'error'); return []; });
          if (a) { await update({ background: { assetId: a.id }, mapScale: 1 }); board.fittedSceneId = null; }
        } }, 'Bild hochladen'),
        galleryAssets('maps').length ? h('select', { onchange: (e) => { if (e.target.value) { update({ background: { assetId: e.target.value } }); board.fittedSceneId = null; } } },
          h('option', { value: '' }, 'aus „Karten“ …'), ...galleryAssets('maps').map((a) => h('option', { value: a.id }, a.name))) : null,
        bgAsset ? h('button.small', { onclick: () => update({ background: null }) }, 'Entfernen') : null,
        bgAsset ? h('button.small', { title: 'Kartenbild mit Raster und Größe als Datei speichern, z. B. für ein anderes Abenteuer', onclick: () => downloadPart(`/api/part/map/${sc.id}`) }, 'Karte speichern') : null)),
    h('div.field', {}, h('span', {}, `Karte drehen${sc.rotation ? ` (gedreht um ${sc.rotation}°)` : ''}`),
      h('div.row', {},
        h('button.small', { title: 'Szene um 90° gegen den Uhrzeigersinn drehen (Figuren, Zeichnungen und Nebel drehen mit)', onclick: async () => { await act({ type: 'scene.rotate', id: sc.id, dir: -1 }); board.fittedSceneId = null; } }, '⟲ 90°'),
        h('button.small', { title: 'Szene um 90° im Uhrzeigersinn drehen (Figuren, Zeichnungen und Nebel drehen mit)', onclick: async () => { await act({ type: 'scene.rotate', id: sc.id, dir: 1 }); board.fittedSceneId = null; } }, '⟳ 90°'))),
    sliderSpin({ label: 'Kartengröße', unit: '%', min: 10, max: 400, step: 1, value: Math.round(sc.mapScale * 1000) / 10, name: 'mapScale',
      onCommit: (v) => update({ mapScale: v / 100 }) }),
    h('fieldset', {}, h('legend', {}, 'Raster'),
      h('label.check', {}, h('input', { type: 'checkbox', checked: g.enabled, onchange: (e) => update({ grid: { enabled: e.target.checked } }) }), 'Raster anzeigen'),
      h('label.check', {}, h('input', { type: 'checkbox', checked: g.snap, onchange: (e) => update({ grid: { snap: e.target.checked } }) }), 'Figuren rasten im Feld ein'),
      h('label.field', {}, h('span', {}, 'Rasterform'),
        h('select', { name: 'gridType', onchange: (e) => update({ grid: { type: e.target.value } }) },
          ...[['square', 'Quadrate'], ['hex', 'Sechsecke (Spitze oben)'], ['hexflat', 'Sechsecke (flache Seite oben)']]
            .map(([v, l]) => h('option', { value: v, selected: (g.type || 'square') === v }, l)))),
      sliderSpin({ label: 'Feldgröße', unit: 'px', min: 10, max: 300, step: 0.5, value: g.size, name: 'gridSize',
        onCommit: (v) => update({ grid: { size: v } }) }),
      h('div.row', {},
        h('label.num', {}, h('span', {}, 'Fuß pro Feld'), h('input', { type: 'number', min: 1, value: g.feet, onchange: (e) => update({ grid: { feet: Number(e.target.value) } }) })),
        h('label.num', {}, h('span', {}, 'Versatz X'), h('input', { type: 'number', value: g.offsetX, onchange: (e) => update({ grid: { offsetX: Number(e.target.value) } }) })),
        h('label.num', {}, h('span', {}, 'Versatz Y'), h('input', { type: 'number', value: g.offsetY, onchange: (e) => update({ grid: { offsetY: Number(e.target.value) } }) })),
        h('label.num', {}, h('span', {}, 'Farbe'), h('input', { type: 'color', value: g.color, onchange: (e) => update({ grid: { color: e.target.value } }) }))),
      h('label.field', {}, h('span', {}, 'Deckkraft'), h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: g.opacity, onchange: (e) => update({ grid: { opacity: Number(e.target.value) } }) })),
      h('p.hint', {}, 'Tipp: Feldgröße so einstellen, dass ein Feld genau einem Kästchen der Karte entspricht, oder die Kartengröße ändern.')),
    h('label.check', {}, h('input', { type: 'checkbox', checked: sc.night, onchange: async (e) => { await update({ night: e.target.checked }); renderToolbar(); } }), 'Nachtfilter (S8)'),
    h('p.hint', {}, 'Licht, Nebel, Blitze, Regen und Fog of War findest du unter „Zeichnen und Malen“.'),
    h('label.field', {}, h('span', {}, 'Notiz zur Szene (T2, nur für dich)'),
      h('textarea', { rows: 6, oninput: (e) => notes(e.target.value), placeholder: 'Raumbeschreibung, Fallen, Schätze …' }, sc.notes || '')),
    // Plätze der Spieler ganz unten
    ...seatsSection(),
  ];
}

function moveScene(i, dir) {
  const ids = state.scenes.map((s) => s.id);
  const j = i + dir;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  act({ type: 'scene.reorder', ids });
}

// ================================================================ Tab: Figuren (F1–F12)

function tabTokens() {
  const sc = editScene();
  const tokens = h('ul.list', {}, ...sc.tokens.map((t) => h(`li${selection.includes(t.id) ? '.selected' : ''}`, {},
    h('span.token-dot', { style: { background: t.color || '#8a6d3b' } }, t.label || ''),
    h('button.link', { onclick: () => editToken(t) }, t.name || '(ohne Name)'),
    t.ownerSeat ? h('span.badge', {}, `Platz ${t.ownerSeat}`) : null,
    Array.isArray(t.visibleTo) ? h('span.badge', { title: 'Nur für bestimmte Plätze sichtbar' }, `👁 ${t.visibleTo.join(',') || '–'}`) : null,
    h('span.spacer'),
    h('button.icon', { title: t.hidden ? 'Aufdecken' : 'Verstecken', onclick: () => act({ type: 'token.update', sceneId: sc.id, id: t.id, patch: { hidden: !t.hidden } }) }, t.hidden ? '🙈' : '👁'),
    h('button.icon', { title: 'Markieren (für Aktionen mit mehreren)', onclick: () => board.toggleSelect(t.id) }, selection.includes(t.id) ? '☑' : '☐'),
    h('button.icon', { title: 'Löschen', onclick: () => act({ type: 'token.delete', sceneId: sc.id, id: t.id }) }, '🗑'))));

  return [
    h('h3', {}, `Figuren in „${sc.name}“`),
    h('p.hint', {}, 'Figuren sind alles, was rund auf der Karte steht. Mit einem NPC oder Spielercharakter verbunden, übernimmt die Figur dessen Namen, Bild und Werte. Neue Figuren: Reiter „NPCs“ → „Auf Karte setzen …“ oder unter „Inhalte → Bilder“ ein Bild auf die Karte ziehen.'),
    h('p.hint', {}, 'Mehrere markieren: Umschalt + Klick auf Figuren, Umschalt + Rahmen ziehen oder ☐ in der Liste. Rechtsklick (lange drücken) öffnet das Menü.'),
    sc.tokens.length ? tokens : h('p.hint', {}, 'Noch keine Figuren.'),
    h('div.row', {},
      h('button.small', { onclick: () => startPlacing({ kind: 'token', token: { kind: 'marker', name: '', label: '' } }, 'eine Markierung') }, 'Figur ohne Bild setzen'),
      h('button.small', { onclick: placeObject }, 'Objekt setzen (eckig, drehbar)')),
    h('h3', {}, `Objekte und Schablonen (${sc.drawings.filter((d) => d.type === 'image' || d.type === 'template').length})`),
    sc.drawings.some((d) => d.type === 'image' || d.type === 'template') ? h('ul.list', {}, ...sc.drawings.filter((d) => d.type === 'image' || d.type === 'template').map((d) => h('li', {},
      icon(d.type === 'image' ? 'object' : 'template', 16),
      h('span', {}, d.label || { rect: 'Rechteck', ellipse: 'Ellipse', line: 'Linie', image: 'Objekt', template: `Schablone ${d.sizeFt} ft` }[d.type]),
      d.ownerSeat ? h('span.badge', {}, `Platz ${d.ownerSeat}`) : null,
      h('span.spacer'),
      h('button.icon', { title: d.hidden ? 'Zeigen' : 'Verstecken', onclick: () => act({ type: 'drawing.update', sceneId: sc.id, id: d.id, patch: { hidden: !d.hidden } }) }, d.hidden ? '🙈' : '👁'),
      h('button.icon', { title: 'Löschen', onclick: () => act({ type: 'drawing.delete', sceneId: sc.id, id: d.id }) }, '🗑')))) : h('p.hint', {}, 'Noch keine Objekte oder Schablonen. Zeichnungen stehen unter „Zeichnen und Malen“.'),
  ];
}

// ================================================================ Tab: Bilder (Bildersammlung mit Ordnern, nur DM)

function tabImages() {
  const list = galleryAssets(imageFolder);
  const gallery = h('div.gallery', {}, ...list.map((a) => h('div.asset', {
    draggable: imageFolder === 'characters' || imageFolder === 'objects',
    title: imageFolder === 'characters' ? 'Auf die Karte ziehen = Figur' : imageFolder === 'objects' ? 'Auf die Karte ziehen = Objekt' : '',
    ondragstart: (e) => { e.dataTransfer.setData('text/asset', a.id); e.dataTransfer.effectAllowed = 'copy'; },
  },
  h('button.asset-img', { title: 'Was soll mit dem Bild passieren?', onclick: (e) => assetMenu(a, e.clientX, e.clientY) },
    h('img', { src: assetUrl(state, a.id), alt: a.name, loading: 'lazy' })),
  h('div.asset-name', { 'data-raw': '' }, a.name),
  h('div.asset-tools', {},
    h('button.small.asset-more', { title: 'Was soll mit dem Bild passieren?', onclick: (e) => assetMenu(a, e.clientX, e.clientY) }, '⋯ Verwenden')))));
  const hints = {
    characters: 'Porträts für Spielercharaktere und NPCs. Antippen → „Als NPC anlegen“ oder „Porträt für …“. Auf die Karte ziehen = Figur.',
    objects: 'Wagen, Türen, Tische … Antippen → „Als Objekt setzen“, oder auf die Karte ziehen.',
    maps: 'Szenenkarten und die Weltkarte. Antippen → „Als Karte von …“ oder „Als Weltkarte“.',
    misc: 'Alles andere. Bilder hier tauchen in keiner Auswahl auf; bei Bedarf in einen anderen Ordner verschieben.',
  };
  return [
    h('div.section-head', {}, h('h3', {}, 'Bildersammlung'),
      h('button.small.primary', { onclick: async () => uploadToFolder(await pickFiles(true)) }, '+ Bilder')),
    h('div.folder-tabs', {}, ...FOLDERS.map((f) => h(`button.folder-tab${f.key === imageFolder ? '.on' : ''}`, {
      onclick: () => { imageFolder = f.key; renderPanel(true); },
    }, `${f.icon} `, f.label, h('span.count', {}, String(galleryAssets(f.key).length))))),
    h('p.hint', {}, hints[imageFolder]),
    list.length ? gallery : h('p.hint', {}, 'Dieser Ordner ist leer. „+ Bilder“ oder Dateien ins Fenster ziehen.'),
    h('p.hint', {}, 'Nur du siehst die Bildersammlung. Spieler schicken dir ihre Charakterbilder, du lädst sie hier hoch und gibst sie den Charakteren.'),
  ];
}

/** Menü an einem Bild der Sammlung: je nach Ordner die passenden Verwendungen. */
function assetMenu(a, x, y) {
  const sc = editScene();
  const folder = a.folder || 'misc';
  const items = [];
  const asFigure = ['🙂 Als Figur setzen (rund)', () => startPlacing({ kind: 'token', token: { assetId: a.id, name: a.name, kind: 'marker' } }, `„${a.name}“`)];
  if (folder === 'characters') {
    items.push(asFigure);
    items.push(['👹 Als NPC anlegen (mit Werten)', () => npcFromImage(a, null)]);
    items.push(['📍 Als NPC auf die Karte setzen', () => startPlacing({ kind: 'npcImage', assetId: a.id }, `„${a.name}“`)]);
    items.push([a.cropAssetId ? '✂️ Ausschnitt ändern (rund)' : '✂️ Ausschnitt anpassen (rund)', () => cropPortrait(a.id)]);
    for (const c of state.characters) items.push([`🙂 Porträt für ${c.name}`, () => { const e = sheets.get(c.id); if (e) e.sheet.signature = ''; act({ type: 'character.update', id: c.id, patch: { portraitAssetId: a.id } }); }]);
  }
  if (folder === 'objects') { items.push(['🧱 Als Objekt setzen (eckig, drehbar)', () => placeObject(a.id)]); items.push(asFigure); }
  if (folder === 'maps') {
    items.push([`🗺 Als Karte von „${sc.name}“`, async () => { await act({ type: 'scene.update', id: sc.id, patch: { background: { assetId: a.id }, mapScale: 1 } }); board.fittedSceneId = null; }]);
    items.push(['🌍 Als Weltkarte', async () => { await act({ type: 'world.setMap', assetId: a.id }); world.update(state); world.open(); }]);
  }
  items.push(['📂 In Ordner verschieben …', async () => {
    const r = await dialog({ title: `„${a.name}“ verschieben`, fields: [{ name: 'folder', label: 'Ordner', type: 'select', value: folder,
      options: FOLDERS.map((f) => ({ value: f.key, label: `${f.icon} ${f.label}` })) }], okText: 'Verschieben' });
    if (r) act({ type: 'asset.move', id: a.id, folder: r.folder });
  }]);
  items.push(['✎ Umbenennen', async () => {
    const r = await dialog({ title: 'Bild umbenennen', fields: [{ name: 'name', label: 'Name', value: a.name }] });
    if (r) act({ type: 'asset.rename', id: a.id, name: r.name });
  }]);
  items.push(['🗑 Löschen', async () => {
    if (await dialog({ title: 'Bild löschen?', body: a.name, okText: 'Löschen', danger: true })) act({ type: 'asset.delete', id: a.id });
  }, 'danger']);
  showMenu(a.name, items, x, y);
}

// ================================================================ Tab: Spieler (V8, V10, C1–C7, A5, Szene pro Spieler)

function tabPlayers() {
  const party = h('div.party', {}, ...state.characters.map((c) => {
    const r = hpRatio(c) ?? 0;
    return h(`button.party-card${selected.players === c.id ? '.selected' : ''}`, { onclick: () => openSheet('players', c.id) },
      c.portraitAssetId ? h('img', { src: assetUrl(state, c.portraitAssetId), alt: '' }) : h('span.ph', {}, initials(c.name)),
      h('span.pname', {}, c.name),
      h('span.hpbar', {}, h('span', { style: { width: `${Math.max(0, Math.min(1, r)) * 100}%` } })),
      h('span.hptext', {}, c.hp.cur <= 0 ? 'am Boden' : `${c.hp.cur}/${c.hp.max}${c.hp.temp ? ` +${c.hp.temp}` : ''}`),
      c.conditions.length ? h('span.mini-dots', {}, ...c.conditions.slice(0, 5).map((x) => h('span', { style: { background: x.color }, title: x.label }))) : null);
  }));

  const out = [
    h('div.section-head', {}, h('h3', {}, 'Gruppe'),
      h('button.small', { title: 'Alle Spielercharaktere in die Porträtleiste', onclick: async () => {
        // Nur Charaktere, die mitspielen: Platz belegt oder Figur auf einer Karte
        const used = (c) => state.seats.find((s) => s.seat === c.seat)?.taken || state.scenes.some((sc) => sc.tokens.some((t) => t.refId === c.id));
        for (const c of state.characters) if (used(c) && !state.initiative.entries.some((e) => e.refId === c.id)) await act({ type: 'initiative.add', kind: 'character', refId: c.id });
      } }, 'Alle in Leiste')),
    party,
  ];
  const c = selected.players && character(selected.players);
  if (c) {
    out.push(sheetFor('players', c));
    out.push(abilityDetails('character', c));
  }
  return out;
}

/**
 * Schieberegler mit Zahlenfeld daneben (Pfeile zum genauen Einstellen). Beide bleiben gleich,
 * gespeichert wird beim Loslassen bzw. nach der Eingabe.
 */
function sliderSpin({ label, unit, min, max, step, value, name, onCommit }) {
  const clamp = (v) => Math.min(max, Math.max(min, Number(v) || min));
  const range = h('input', { type: 'range', min, max, step, value, 'aria-label': label });
  const spin = h('input.spin', { type: 'number', min, max, step, value, name, 'aria-label': `${label} (${unit})`, inputmode: 'decimal' });
  range.oninput = () => { spin.value = range.value; };
  range.onchange = () => onCommit(clamp(range.value));
  spin.oninput = () => { if (spin.value !== '') range.value = clamp(spin.value); };
  spin.onchange = () => { spin.value = clamp(spin.value); range.value = spin.value; onCommit(Number(spin.value)); };
  return h('label.field.slider-spin', {}, h('span', {}, label),
    h('div.row', {}, range, spin, h('span.unit', {}, unit)));
}

/** Licht bzw. Nebel/Wolken malen: Knöpfe, Farbe, Rückgängig, alles löschen (Tag und Nacht). */
const PAINT = {
  light: { list: 'lights', legend: 'Licht', brush: 'Licht malen', eraser: 'Licht radieren', clearQ: 'Alle Lichter löschen?', clear: 'Alle Lichter löschen', count: (n) => `${n} Licht(er)`,
    color: 'lightColor', colorLabel: 'Farbe des Lichts',
    hint: 'Ruhiges Licht, z. B. Fenster, Laternen oder magisches Leuchten: Dort leuchtet es für alle, bei Nacht wird es dort hell. Antippen ohne Ziehen = runder Lichtkreis.' },
  fire: { list: 'fires', legend: 'Feuerschein', brush: 'Feuerschein malen', eraser: 'Feuerschein radieren', clearQ: 'Allen Feuerschein löschen?', clear: 'Allen Feuerschein löschen', count: (n) => `${n} Feuer`,
    color: 'fireColor', colorLabel: 'Farbe des Feuers',
    hint: 'Flackernder Schein für Fackeln, Lagerfeuer, Kamine oder Brände. Wie stark es flackert, stellst du unten ein; ganz schwach ist fast ruhig.' },
  cloud: { color: 'cloudColor', colorLabel: 'Farbe des Nebels', list: 'clouds', legend: 'Nebel und Wolken', brush: 'Nebel malen', eraser: 'Nebel radieren', clearQ: 'Allen Nebel löschen?', clear: 'Allen Nebel löschen', count: (n) => `${n} Nebelstrich(e)`,
    hint: 'Nebelschwaden, Rauch oder Wolken über die Karte malen; alle sehen sie. Grünlich passt z. B. für Giftgas. Figuren bleiben darüber sichtbar.' },
  bolt: { color: 'boltColor', colorLabel: 'Farbe des Blitzlichts', list: 'bolts', legend: 'Blitze', brush: 'Blitze malen', eraser: 'Blitze radieren', clearQ: 'Alle Blitze löschen?', clear: 'Alle Blitze löschen', count: (n) => `${n} Blitzgebiet(e)`,
    hint: 'Ein Gebiet malen, z. B. unter einer Gewitterwolke: Dort blitzt es grell auf, in unregelmäßigen Abständen an und aus, für alle sichtbar.' },
};

/** Licht, Nebel/Wolken bzw. Blitze malen: Knöpfe, Rückgängig, alles löschen (Tag und Nacht). */
function paintBox(sc, kind) {
  const k = PAINT[kind];
  const list = sc[k.list] || [];
  const n = list.filter((l) => !l.erase).length;
  const on = (t) => board.tool === t;
  return h('fieldset.lights-box', {}, h('legend', {}, icon(`${kind}-brush`, 18), ` ${k.legend}`),
    h('p.hint', {}, k.hint),
    h('div.row.wrap', {},
      h(`button.small.tool-btn${on(`${kind}-brush`) ? '.active' : ''}`, { onclick: () => setTool(on(`${kind}-brush`) ? 'select' : `${kind}-brush`) }, icon(`${kind}-brush`, 18), ` ${k.brush}`),
      h(`button.small.tool-btn${on(`${kind}-eraser`) ? '.active' : ''}`, { onclick: () => setTool(on(`${kind}-eraser`) ? 'select' : `${kind}-eraser`) }, icon(`${kind}-eraser`, 18), ` ${k.eraser}`),
      h('button.small', { disabled: !list.length, onclick: () => act({ type: `${kind}.undo`, sceneId: sc.id }) }, 'Rückgängig'),
      h('button.small', { disabled: !list.length, onclick: async () => {
        if (await dialog({ title: k.clearQ, okText: 'Löschen', danger: true })) act({ type: `${kind}.clear`, sceneId: sc.id });
      } }, k.clear),
      h('span.hint', {}, k.count(n))),
    h('div.paint-settings', {},
      h('label.field.paint-color', {}, h('span', {}, k.colorLabel),
        h('input', { type: 'color', value: board[k.color], oninput: (e) => { board[k.color] = e.target.value; } })),
      paintRange('Pinselgröße', 15, 300, 1, board.brushSizes[kind], (v) => { board.brushSizes[kind] = v; }, ['klein', 'groß']),
      paintRange(kind === 'fire' ? 'Stärke des Scheins' : 'Stärke', 1, 10, 1, Math.round(board.intensity[kind] * 10), (v) => { board.intensity[kind] = v / 10; }, ['schwach', 'stark']),
      kind === 'fire' ? paintRange('Flackern', 0, 10, 1, Math.round(board.fireFlicker * 10), (v) => { board.fireFlicker = v / 10; }, ['ruhig', 'wild']) : null,
      kind === 'light' ? h('div.field.light-mode', {}, h('span', {}, 'Leuchten'),
        h('div.row.wrap', {}, ...[[null, 'Ruhig'], ['pulse', 'Pulsieren'], ['blink', 'Blinken']].map(([v, l]) =>
          h(`button.small${board.lightPulse === v ? '.primary' : ''}`, { 'aria-pressed': String(board.lightPulse === v), dataset: { pulse: v || 'off' },
            onclick: () => { board.lightPulse = v; renderPanel(true); } }, l)))) : null,
      kind === 'light' && board.lightPulse ? paintRange('Tempo', 1, 10, 1, Math.round(board.lightPulseSpeed * 10), (v) => { board.lightPulseSpeed = v / 10; }, ['langsam', 'schnell']) : null,
      h('p.hint', {}, 'Gilt für die nächsten Striche. Schon Gemaltes bleibt, wie es ist.')));
}

/** Farbstich über der ganzen Karte (z. B. Rot bei Gefahr, Grün bei Gift), für alle sichtbar. */
const TINT_PRESETS = [['#c0392b', 'Rot'], ['#2e8b57', 'Grün'], ['#2b53a7', 'Blau'], ['#7b4fb3', 'Lila'], ['#a0703c', 'Sepia']];
function tintBox(sc) {
  const t = sc.tint;
  const set = (patch) => act({ type: 'scene.update', id: sc.id, patch: { tint: patch ? { ...(t || { color: '#c0392b', strength: 0.35 }), ...patch } : null } });
  return h('fieldset.lights-box.tint-box', {}, h('legend', {}, icon('tint', 18), ' Farbstich'),
    h('p.hint', {}, 'Färbt die ganze Karte ein, z. B. rot bei Gefahr oder im Blutrausch, grün bei Giftgas oder Fieberträumen. Alle sehen es.'),
    h('div.row.wrap', {},
      h(`button.small${!t ? '.primary' : ''}`, { 'aria-pressed': String(!t), dataset: { tint: 'off' }, onclick: () => set(null) }, 'Aus'),
      ...TINT_PRESETS.map(([c, l]) => h(`button.small.tint-swatch${t && t.color === c ? '.primary' : ''}`, { dataset: { tint: c }, title: l, onclick: () => set({ color: c }) },
        h('span.swatch', { style: { background: c } }), ` ${l}`))),
    h('div.paint-settings', {},
      h('label.field.paint-color', {}, h('span', {}, 'Eigene Farbe'),
        h('input', { type: 'color', value: t ? t.color : '#c0392b', onchange: (e) => set({ color: e.target.value }) })),
      paintRange('Stärke', 1, 9, 1, Math.round((t ? t.strength : 0.35) * 10), (v) => { clearTimeout(tintBox.timer); tintBox.timer = setTimeout(() => set({ strength: v / 10 }), 250); }, ['leicht', 'kräftig'])));
}

/** Regler mit Beschriftung an beiden Enden, z. B. schwach … stark. */
function paintRange(label, min, max, step, value, onInput, ends) {
  const out = h('output', {}, String(value));
  return h('label.field.paint-range', {}, h('span', {}, label, ' ', out),
    h('div.row', {}, h('span.unit', {}, ends[0]),
      h('input', { type: 'range', min, max, step, value, 'aria-label': label,
        oninput: (e) => { const v = Number(e.target.value); out.textContent = String(v); onInput(v); } }),
      h('span.unit', {}, ends[1])));
}

/** Farbe, Füllung und Strichstärke für Rechteck, Ellipse und Freihand; Größe des Radierers. */
function drawStyleControls() {
  const style = board.drawStyle;
  return h('div.paint-settings', {},
    h('div.row.wrap', {},
      h('label.field.paint-color', {}, h('span', {}, 'Linienfarbe'), h('input', { type: 'color', value: style.stroke, oninput: (e) => { style.stroke = e.target.value; } })),
      h('label.check', {}, h('input', { type: 'checkbox', checked: !!style.fill, onchange: (e) => { style.fill = e.target.checked ? (style.lastFill || '#8a6d3b') : null; renderPanel(true); } }), 'Füllen'),
      style.fill ? h('label.field.paint-color', {}, h('span', {}, 'Füllfarbe'), h('input', { type: 'color', value: style.fill, oninput: (e) => { style.fill = e.target.value; style.lastFill = e.target.value; } })) : null),
    paintRange('Strichstärke', 1, 30, 1, style.strokeWidth, (v) => { style.strokeWidth = v; }, ['dünn', 'dick']),
    paintRange('Größe des Radierers', 5, 120, 1, board.eraserRadius, (v) => { board.eraserRadius = v; }, ['klein', 'groß']));
}

/** Plätze der Spieler mit ihrem Ort (Szene), steht im Reiter „Szenen“. */
function seatsSection() {
  const sceneOpts = state.scenes.map((s) => ({ value: s.id, label: s.name }));
  const seats = h('ul.list', {}, ...state.seats.map((s) => {
    const c = state.characters.find((x) => x.seat === s.seat);
    return h('li.seat-row', {},
      h('div.seat-line', {},
        h('span', { class: `dot ${s.online ? 'on' : ''}`, title: s.online ? 'online' : 'offline' }),
        h('b', {}, `Platz ${s.seat}`),
        h('span', {}, s.taken && s.color ? h('span.seat-color', { style: { background: s.color }, title: 'Ping-Farbe' }) : null, s.playerName || (s.taken ? '(ohne Namen)' : 'frei')),
        h('span.muted', {}, c ? `– ${c.name}` : ''),
        h('span.spacer'),
        s.taken ? h('button.small', { title: 'Platz freigeben (V10)', onclick: async () => {
          if (await dialog({ title: `Platz ${s.seat} freigeben?`, body: 'Der Spieler wird getrennt und kann sich neu anmelden.', okText: 'Freigeben', danger: true })) act({ type: 'seat.release', seat: s.seat });
        } }, 'Freigeben') : null),
      h('label.seat-scene', {}, h('span', {}, 'Ort:'),
        h('select', { title: 'Wo ist dieser Spieler? (getrennte Gruppen)', onchange: (e) => act({ type: 'seat.setScene', seat: s.seat, sceneId: e.target.value }) },
          ...sceneOpts.map((o) => h('option', { value: o.value, selected: o.value === s.sceneId }, o.label)))));
  }));

  return [
    h('h3', {}, 'Plätze'),
    h('p.hint', {}, 'Mit „Ort“ legst du fest, welche Szene ein Spieler sieht. So kann sich die Gruppe aufteilen. „Live schalten“ holt alle wieder zusammen.'),
    seats,
  ];
}

// ================================================================ Tab: NPCs (N1–N8)

/** Marker der Figur eines NPCs (Farbe oder Kennung), damit gleichnamige NPCs unterscheidbar bleiben. */
function npcMark(id) {
  const t = state.scenes.flatMap((x) => x.tokens).find((k) => k.refId === id && (k.badgeColor || k.label));
  if (!t) return null;
  return t.badgeColor ? h('span.npc-mark', { style: { background: t.badgeColor }, title: 'Farbmarker der Figur' })
    : h('span.npc-mark.text', { title: 'Kennung der Figur', 'data-raw': '' }, t.label);
}

/** Mehrfachauswahl in der NPC-Liste (Umschalt + Klick, lang drücken auf dem Handy). */
const npcSel = new Set();

function npcTokenCount(ids) {
  const set = new Set(ids);
  return state.scenes.reduce((k, x) => k + x.tokens.filter((t) => t.kind === 'npc' && set.has(t.refId)).length, 0);
}

async function deleteNpcs(ids) {
  ids = ids.filter((id) => npc(id));
  if (!ids.length) return;
  const nTok = npcTokenCount(ids);
  const title = ids.length === 1 ? `„${npc(ids[0]).name}“ löschen?` : `${ids.length} NPCs löschen?`;
  const body = nTok ? (nTok === 1 ? 'Die zugehörige Figur auf der Karte wird mit gelöscht.' : `Die zugehörigen Figuren auf der Karte werden mit gelöscht (${nTok} Figuren).`) : '';
  if (!(await dialog({ title, body, okText: 'Löschen', danger: true }))) return;
  for (const id of ids) {
    await act({ type: 'npc.delete', id });
    npcSel.delete(id); sheets.delete(id);
    if (selected.npcs === id) selected.npcs = null;
  }
  renderPanel(true);
}

/** Unterreiter im Reiter NPCs: 'npc' (NPCs) oder 'enemy' (Gegner); beide gleich aufgebaut. */
let npcCat = 'npc';
let npcListOpen = true;
const catOf = (n) => (n && n.category === 'enemy' ? 'enemy' : 'npc');

function tabNpcs() {
  for (const id of [...npcSel]) if (!npc(id) || catOf(npc(id)) !== npcCat) npcSel.delete(id);
  const toggleSel = (id) => { if (npcSel.has(id)) npcSel.delete(id); else npcSel.add(id); renderPanel(true); };
  const enemy = npcCat === 'enemy';
  const shown = state.npcs.filter((n) => catOf(n) === npcCat);
  const list = h('ul.list.npc-list', {}, ...shown.map((n) => {
    const r = hpRatio(n) ?? 0;
    let pressTimer = null; let longPressed = false;
    const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
    return h(`li${selected.npcs === n.id ? '.selected' : ''}${npcSel.has(n.id) ? '.multi' : ''}`, {
      // lang drücken (Handy) = zur Auswahl hinzufügen
      onpointerdown: (e) => {
        if (e.button > 0 || e.target.closest('.npc-del')) return;
        longPressed = false;
        pressTimer = setTimeout(() => { longPressed = true; navigator.vibrate?.(20); toggleSel(n.id); }, 500);
      },
      onpointerup: cancelPress, onpointerleave: cancelPress, onpointercancel: cancelPress,
      oncontextmenu: (e) => { if (longPressed || e.pointerType === 'touch') e.preventDefault(); },
      onclickcapture: (e) => {
        if (e.target.closest('.npc-del')) return;
        if (longPressed) { e.stopPropagation(); e.preventDefault(); longPressed = false; return; }
        // Umschalt + Klick, oder wenn schon etwas ausgewählt ist: Auswahl umschalten
        if (e.shiftKey || npcSel.size) { e.stopPropagation(); e.preventDefault(); toggleSel(n.id); }
      },
    },
    npcSel.size ? h('span.sel-box', { 'aria-hidden': 'true' }, npcSel.has(n.id) ? '✓' : '') : null,
    n.portraitAssetId ? h('img.mini', { src: assetUrl(state, n.portraitAssetId), alt: '' }) : h('span.mini.ph', {}, initials(n.name)),
    h('button.link', { onclick: () => openSheet('npcs', n.id) }, n.name),
    npcMark(n.id),
    h('span.spacer'),
    n.conditions.length ? h('span.mini-dots', {}, ...n.conditions.slice(0, 4).map((x) => h('span', { style: { background: x.color }, title: x.label }))) : null,
    h('span.hpbar.small', { title: n.condition, style: { outline: `2px solid ${HEALTH_COLORS[n.condition] || 'transparent'}` } }, h('span', { style: { width: `${Math.max(0, Math.min(1, r)) * 100}%` } })),
    h('span.hptext', {}, n.hp.cur <= 0 ? (n.dead ? 'tot' : 'am Boden') : `${n.hp.cur}/${n.hp.max}`),
    h('button.icon.npc-del', { title: `„${n.name}“ löschen`, onclick: (e) => { e.stopPropagation(); deleteNpcs([n.id]); } }, '🗑'));
  }));
  const selIds = [...npcSel];
  const selBar = selIds.length ? h('div.sel-bar', {},
    h('b', {}, selIds.length === 1 ? '1 NPC ausgewählt' : `${selIds.length} NPCs ausgewählt`),
    h('button.small', { onclick: async () => {
      for (const id of selIds) if (!state.initiative.entries.some((e) => e.refId === id || (e.refIds || []).includes(id))) await act({ type: 'initiative.add', kind: 'npc', refId: id });
    } }, 'In Leiste'),
    h('button.small', { onclick: () => groupDialog(selIds) }, 'Als Gruppe'),
    h('button.small', { onclick: () => hpDialog(selIds.map((id) => ({ kind: 'npc', id })), `${selIds.length} NPCs`) }, '± HP'),
    h('button.small', { onclick: async () => {
      for (const id of selIds) await act({ type: 'npc.update', id, patch: { category: enemy ? 'npc' : 'enemy' } });
      npcSel.clear(); renderPanel(true);
    } }, enemy ? '→ zu NPCs' : '→ zu Gegnern'),
    h('button.small', { title: 'Ausgewählte als eine Datei speichern', onclick: () => downloadPart(`/api/part/npcs?ids=${selIds.join(',')}`) }, 'Speichern'),
    h('button.small.danger', { onclick: () => deleteNpcs(selIds) }, '🗑 Löschen'),
    h('button.small', { onclick: () => { npcSel.clear(); renderPanel(true); } }, 'Auswahl aufheben')) : null;
  const count = (cat) => state.npcs.filter((x) => catOf(x) === cat).length;
  const out = [
    // Unterreiter: NPCs | Gegner
    h('div.subtabs', { role: 'tablist' },
      ...[['npc', 'NPCs'], ['enemy', 'Gegner']].map(([cat, label]) => h(`button.subtab${npcCat === cat ? '.active' : ''}`, {
        role: 'tab', 'aria-selected': String(npcCat === cat), dataset: { cat },
        onclick: () => { if (npcCat === cat) return; npcCat = cat; npcSel.clear(); if (selected.npcs && catOf(npc(selected.npcs)) !== cat) selected.npcs = null; renderPanel(true); },
      }, `${label} (${count(cat)})`))),
    h('div.section-head', {}, h('h3', {}, enemy ? 'Gegner' : 'NPCs'),
      h('div.row', {},
        h('button.small', { onclick: () => groupDialog() }, 'Gruppe für Leiste'),
        h('button.small', { title: enemy ? 'Gespeicherte Gegner aus einer Datei laden' : 'Gespeicherte NPCs aus einer Datei laden', onclick: () => importNpcs() }, 'Laden …'),
        h('button.small.primary', { onclick: async () => {
          const r = await dialog({ title: enemy ? 'Neuer Gegner' : 'Neuer NPC', fields: [{ name: 'name', label: 'Name', value: '' }], okText: 'Anlegen' });
          if (r) { const res = await act({ type: 'npc.create', name: r.name, category: npcCat }); if (res) openSheet('npcs', res.id); }
        } }, enemy ? '+ Neuer Gegner' : '+ Neuer NPC'))),
    shown.length ? h('p.hint', {}, 'Mehrere auswählen: Umschalt + Klick, auf dem Handy lang drücken.') : null,
    selBar,
    shown.length
      ? h('details.npc-list-box', { open: npcListOpen, ontoggle: (e) => { npcListOpen = e.target.open; } },
        h('summary', {}, `Liste (${shown.length})`), list)
      : h('p.hint', {}, enemy ? 'Noch keine Gegner. Spieler sehen nie die genauen Werte, nur einen groben Zustand.' : 'Noch keine NPCs. Spieler sehen nie die genauen Werte, nur einen groben Zustand.'),
  ];
  const n = selected.npcs && npc(selected.npcs);
  if (n && catOf(n) === npcCat) {
    out.push(sheetFor('npcs', n));
    out.push(abilityDetails('npc', n));
  }
  return out;
}

// ================================================================ Bögen

function openSheet(kind, id) {
  selected[kind] = id;
  if (kind === 'npcs' && npc(id)) npcCat = catOf(npc(id)); // in den passenden Unterreiter springen
  tab = kind;
  document.body.classList.add('panel-open');
  renderPanel(true);
}

function sheetFor(kind, src) {
  let entry = sheets.get(src.id);
  const isNpc = kind === 'npcs';
  if (!entry) {
    const el = h('div.sheet-wrap');
    const sheet = new Sheet(el, {
      kind: isNpc ? 'npc' : 'character',
      showPrivateNotes: false,
      showNote: isNpc,
      canPickPortrait: true,
      onPickPortrait: () => pickPortrait(isNpc ? 'npc' : 'character', src.id),
      onPatch: (patch) => act({ type: isNpc ? 'npc.update' : 'character.update', id: src.id, patch }),
      onConditions: (list) => act({ type: 'conditions.set', target: { kind: isNpc ? 'npc' : 'character', id: src.id }, conditions: list }),
      actions: sheetActions(kind, src.id),
      mark: () => npcMark(src.id), // Marker der Figur am Porträt
      showAttacks: isNpc, // Angriffe wie „Aktuelle Waffen“ im Inventar
      statsLast: isNpc, // Werte (RK …) direkt über den Attributen
    });
    entry = { sheet, el };
    sheets.set(src.id, entry);
  }
  entry.sheet.opts.actions = sheetActions(kind, src.id);
  entry.sheet.update(src, state);
  return entry.el;
}

function sheetActions(kind, id) {
  const isNpc = kind === 'npcs';
  const fresh = () => (isNpc ? npc(id) : character(id));
  const src = fresh();
  if (!src) return [];
  const inIni = state.initiative.entries.some((e) => e.refId === id || (e.refIds || []).includes(id));
  const acts = [
    { label: isNpc ? 'Auf Karte setzen …' : 'Figur setzen', title: 'Figur auf die Karte setzen', onClick: async () => {
      const s = fresh();
      if (!isNpc) {
        startPlacing({ kind: 'token', token: { kind: 'player', refId: id, name: s.name, assetId: s.portraitAssetId, ownerSeat: s.seat } }, `„${s.name}“`);
        return;
      }
      // Mehrfach setzen (Vorschlag 6): Anzahl und Kennungen, von Hand änderbar
      const r = await dialog({ title: `„${s.name}“ auf die Karte`, fields: [
        { name: 'count', label: 'Anzahl', type: 'number', value: 1, min: 1, max: 30 },
        { name: 'style', label: 'Kennungen', type: 'select', value: 'color', options: [{ value: 'color', label: 'Farbmarker (zufällige Farben)' }, { value: 'num', label: '1, 2, 3 …' }, { value: 'abc', label: 'A, B, C …' }, { value: 'none', label: 'keine' }] },
        { name: 'hidden', label: 'Versteckt setzen (z. B. Hinterhalt)', type: 'checkbox', value: false },
      ], okText: 'Weiter' });
      if (!r) return;
      const count = Math.max(1, Math.min(30, r.count || 1));
      if (r.style === 'color') {
        // Farbmarker: der Kreis wird eingefärbt, die Farben vergibt der Server zufällig
        startPlacing({ kind: 'spawn', npcId: id, labels: Array(count).fill(''), style: 'color', hidden: r.hidden }, count > 1 ? `${count}× „${s.name}“` : `„${s.name}“`);
        return;
      }
      // Vorschlag ohne Doppelbelegung: Kennungen, die gleichnamige NPCs in der Szene schon tragen, auslassen
      const group = s.baseName || s.name;
      const used = new Set(editScene().tokens.filter((t) => t.kind === 'npc' && t.label && (npc(t.refId)?.baseName || npc(t.refId)?.name) === group).map((t) => t.label));
      const pool = r.style === 'abc' ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('') : Array.from({ length: 99 }, (_, i) => String(i + 1));
      const freeLabels = pool.filter((l) => !used.has(l));
      const suggestion = Array.from({ length: count }, (_, i) => (r.style === 'none' ? '' : freeLabels[i] || ''));
      const r2 = await dialog({ title: 'Kennungen', body: 'Durch Komma getrennt. Du kannst sie frei ändern (F3).',
        fields: [{ name: 'labels', label: 'Kennungen', value: suggestion.join(', ') }], okText: 'Auf die Karte tippen …' });
      if (!r2) return;
      const labels = r2.labels.split(',').map((x) => x.trim()).slice(0, count);
      while (labels.length < count) labels.push('');
      startPlacing({ kind: 'spawn', npcId: id, labels, hidden: r.hidden }, count > 1 ? `${count}× „${s.name}“` : `„${s.name}“`);
    } },
    inIni ? null : { label: 'In Leiste', title: 'In die Porträtleiste / Initiative aufnehmen', onClick: () => act({ type: 'initiative.add', kind: isNpc ? 'npc' : 'character', refId: id }) },
    { label: '± HP', title: 'Schaden oder Heilung', onClick: () => hpDialog([{ kind: isNpc ? 'npc' : 'character', id }], fresh().name) },
    src.portraitAssetId ? { label: '✂️ Bildausschnitt', title: 'Bild im runden Rahmen verschieben und zoomen', onClick: () => cropPortrait(fresh().portraitAssetId) } : null,
    isNpc ? null : { label: 'Bogen', title: 'Charakterbogen groß anzeigen, mit Assistent für Erstellung und Stufenaufstieg', onClick: () => openSheetView(id) },
    { label: 'Speichern', title: isNpc ? 'NPC als Datei speichern, z. B. für ein anderes Abenteuer' : 'Charakter als Datei speichern, z. B. für die nächste Kampagne',
      onClick: () => downloadPart(isNpc ? `/api/part/npcs?ids=${id}` : `/api/part/character/${id}`) },
    isNpc ? null : { label: 'Laden …', title: 'Gespeicherten Charakter auf diesen Platz laden', onClick: () => importCharacter(fresh()) },
  ];
  if (isNpc) {
    acts.push({ label: 'Kopieren', onClick: async () => {
      const r = await act({ type: 'npc.duplicate', id });
      if (r) openSheet('npcs', r.id);
    } });
    acts.push({ label: catOf(src) === 'enemy' ? '→ zu NPCs' : '→ zu Gegnern', title: 'In den anderen Unterreiter verschieben', onClick: async () => {
      await act({ type: 'npc.update', id, patch: { category: catOf(fresh()) === 'enemy' ? 'npc' : 'enemy' } });
      openSheet('npcs', id);
    } });
    acts.push({ label: 'Löschen', onClick: () => deleteNpcs([id]) });
  }
  return acts.filter(Boolean);
}

/** Runden Ausschnitt eines Porträts einstellen (gilt überall, wo das Bild rund erscheint). */
function cropPortrait(assetId) {
  const a = state.assets.find((x) => x.id === assetId);
  if (a) cropDialog({ state, session: conn.session, asset: a, act });
}

async function pickPortrait(kind, id) {
  const opts = [{ value: '', label: 'kein Bild' }, { value: '__upload', label: 'Neues Bild hochladen …' }, ...galleryAssets('characters').map((a) => ({ value: a.id, label: a.name }))];
  const src = kind === 'npc' ? npc(id) : character(id);
  const r = await dialog({ title: 'Porträt wählen', fields: [{ name: 'asset', label: 'Bild', type: 'select', value: src.portraitAssetId || '', options: opts }] });
  if (!r) return;
  let assetId = r.asset || null;
  if (assetId === '__upload') {
    const [a] = await pickAndUploadImages(conn.session, { multiple: false, folder: 'characters' }).catch((e) => { toast(e.message, 'error'); return []; });
    if (!a) return;
    assetId = a.id;
  }
  const entry = sheets.get(id);
  if (entry) entry.sheet.signature = '';
  act({ type: kind === 'npc' ? 'npc.update' : 'character.update', id, patch: { portraitAssetId: assetId } });
}

/** Attribute, Fertigkeiten und Attribut-Effekte eines Charakters oder NPCs (aufklappbar). */
function abilityDetails(kind, src) {
  let ab = abilitySheets.get(src.id);
  if (!ab) {
    ab = new AbilitySheet(h('div.ability-wrap'), {
      kind, isDM: true, act: (a) => act(a),
      effects: () => state.effects, round: () => state.initiative.round,
      onPatch: (patch) => act({ type: kind === 'npc' ? 'npc.update' : 'character.update', id: src.id, patch }),
    });
    ab.open = kind === 'npc';
    abilitySheets.set(src.id, ab);
  }
  ab.update(src);
  return h('details.dm-abilities', { open: !!ab.open, ontoggle: (e) => { ab.open = e.target.open; } },
    h('summary', {}, kind === 'npc' ? 'Attribute, Fertigkeiten und Effekte' : 'Attribute, Fertigkeiten und Effekte (Reiter „Attribute“ beim Spieler)'), ab.container);
}

// ================================================================ Tab: Inventar (pro Charakter, C5)

function tabInventory() {
  if (!selected.inventory || !character(selected.inventory)) selected.inventory = state.characters[0]?.id;
  const c = character(selected.inventory);
  const picker = h('div.inv-picker', {}, ...state.characters.map((x) => h(`button.inv-pick${x.id === selected.inventory ? '.selected' : ''}`, {
    onclick: () => { selected.inventory = x.id; renderPanel(true); },
  },
  x.portraitAssetId ? h('img', { src: assetUrl(state, x.portraitAssetId), alt: '' }) : h('span.ph', {}, initials(x.name)),
  h('span.pname', {}, x.name))));
  if (!invEditor) {
    invEditor = new InventoryEditor(h('div.inv-wrap'), {
      isDM: true,
      onPatch: (patch) => act({ type: 'character.update', id: selected.inventory, patch }),
      coinNames: () => state.settings.coinNames || {},
      coinImage: (key) => coinImage(key, state),
      onCoinImage: async (key) => {
        const coin = COINS.find((c) => c.key === key);
        const custom = state.settings.coinImages && state.settings.coinImages[key];
        const r = await dialog({
          title: `Bild für ${coinLabel(coin, state.settings.coinNames).label}`,
          body: 'Eigenes Bild für diese Münze, für alle Spieler. Es landet nicht in der Bildersammlung.',
          buttons: [custom ? { label: 'Standardbild', value: 'reset', cls: '' } : null, { label: 'Bild hochladen …', value: 'upload' }].filter(Boolean),
        });
        if (!r) return;
        if (r === 'reset' || r._button === 'reset') return act({ type: 'settings.update', patch: { coinImages: { [key]: null } } });
        const [a] = await pickAndUploadImages(conn.session, { multiple: false, maxPx: 256, purpose: 'coin' }).catch((e) => { toast(e.message, 'error'); return []; });
        if (a) act({ type: 'settings.update', patch: { coinImages: { [key]: a.id } } });
      },
      onCoinNames: (names) => act({ type: 'settings.update', patch: { coinNames: names } }),
    });
  }
  if (c) invEditor.update(c);
  return [
    h('h3', {}, 'Inventar der Charaktere'),
    h('p.hint', {}, 'Jeder Charakter hat sein eigenes Inventar mit Waffen, Zaubern, Münzen und Gegenständen. Die Spieler pflegen es selbst, du kannst hier mitlesen und etwas eintragen, z. B. gefundene Beute. ⚙ bei „Münzen“ gibt den Münzen eigene Namen.'),
    picker,
    c ? h('h3', {}, c.name) : null,
    c ? invEditor.container : null,
  ];
}

// ================================================================ Tab: Spiel (Einladen, Plätze, Speichern, Beenden)

function tabGame() {
  const out = [h('h3', {}, 'Spieler einladen')];
  if (!info) out.push(h('p.hint', {}, 'Lade …'));
  else {
    if (!info.addresses.length) out.push(h('p.hint', {}, 'Keine Netzwerkadresse gefunden. Ist der Rechner mit dem WLAN verbunden?'));
    for (const a of info.addresses) {
      out.push(h('div.invite', {},
        h('img', { src: a.qr, alt: `QR-Code für ${a.url}` }),
        h('div', {}, h('b', {}, a.kind === 'tailscale' ? 'Von zu Hause (Tailscale)' : 'Am selben Tisch (WLAN)'), h('br'), h('code', {}, a.url),
          h('p.hint', {}, a.kind === 'tailscale' ? 'Spieler brauchen Tailscale und müssen in deinem Tailscale-Netz sein.' : 'Handy ins selbe WLAN, QR-Code scannen.'))));
    }
    out.push(h('div.row', {},
      h('label.num', {}, h('span', {}, 'Raum-PIN'), h('input', { value: info.pin || '', placeholder: 'keine', onchange: async (e) => {
        await act({ type: 'settings.update', patch: { pin: e.target.value } });
        info.pin = e.target.value.trim();
        toast(info.pin ? `PIN ist jetzt ${info.pin}` : 'PIN entfernt');
      } })),
      h('label.num', {}, h('span', {}, 'Anzahl Spielerplätze'), h('input', { type: 'number', min: 1, max: info.maxSeats || 20, value: state.seats.length, onchange: async (e) => {
        const r = await act({ type: 'settings.update', patch: { seatCount: Number(e.target.value) } });
        if (r) toast(`Jetzt ${r.seatCount} Plätze`); else e.target.value = state.seats.length;
      } })),
      h('p.hint', {}, `Die PIN brauchen nur neue Spieler. Plätze: 1 bis ${info.maxSeats || 20}; belegte Plätze werden beim Verkleinern nicht entfernt.`)));
  }

  out.push(h('h3', {}, 'Zuschauer-Bildschirm'),
    h('p.hint', {}, 'Nur die Karte und die Porträtleiste, so wie die Spieler sie sehen: z. B. für einen Fernseher oder zweiten Bildschirm am Tisch. Belegt keinen Spielerplatz.'),
    h('div.row.wrap', {},
      h('a.button.small.primary', { href: '/spectator', target: '_blank', rel: 'noopener' }, 'Zuschauer-Ansicht öffnen'),
      info && info.addresses[0] ? h('code', {}, `${info.addresses[0].url.replace(/\/$/, '')}/spectator`) : null));

  const lastSaved = info && info.lastSaved ? new Date(info.lastSaved).toLocaleTimeString('de-DE') : 'noch nicht';
  out.push(
    h('h3', {}, 'Speichern und Laden'),
    h('p', {}, `Automatisch gespeichert wird alle ${info ? info.autosaveMinutes : 5} Minuten. Zuletzt: ${lastSaved}.`),
    h('div.row.wrap', {},
      h('button.small', { onclick: async () => { const r = await conn.request('save.now'); if (r && r.ok) { info.lastSaved = r.lastSaved; toast('Gespeichert'); renderPanel(true); } } }, 'Jetzt speichern'),
      h('a.button.small.primary', { href: `/api/export?session=${encodeURIComponent(conn.session)}`, download: '' }, 'Spielstand herunterladen'),
      h('button.small', { onclick: importSave }, 'Spielstand laden')),
    h('h3', {}, 'Infotexte als Dokument'),
    h('p.hint', {}, 'Alle Infopunkte (ⓘ) mit Überschrift und Text in einem Dokument, mit deinen Änderungen. Gut zum Ausdrucken, Nachlesen oder Überarbeiten.'),
    h('div.row.wrap', {},
      h('a.button.small', { href: `/api/help-doc.docx?lang=${LANG}&session=${encodeURIComponent(conn.session)}`, download: '' }, 'Word-Datei (.docx)'),
      h('a.button.small', { href: `/api/help-doc.html?lang=${LANG}&session=${encodeURIComponent(conn.session)}`, target: '_blank', rel: 'noopener' }, 'Zum Drucken / als PDF')),
    h('p.hint', {}, 'Die ZIP-Datei enthält alles: Szenen, Bilder, Figuren, Zeichnungen, Nebel, Werte, Inventare und Notizen. Du kannst sie auch auf einem anderen Rechner laden.'),
    info ? h('p.hint', {}, 'Spielstand-Ordner: ', h('code', {}, info.dataDir)) : null,
    h('h3', {}, 'Beenden'),
    h('button.small.danger', { disabled: !(info && info.canShutdown), onclick: async () => {
      if (!(await dialog({ title: 'Server beenden?', body: 'Der Spielstand wird gespeichert, alle Spieler werden getrennt.', okText: 'Beenden', danger: true }))) return;
      const r = await conn.request('server.shutdown');
      if (!r || !r.ok) toast((r && r.error) || 'Beenden nicht möglich', 'error');
    } }, 'Server beenden'),
  );
  return out;
}

// ---------- Bausteine: Charakter, NPCs, Karte einzeln speichern und übernehmen ----------

/** Datei herunterladen (Server liefert die ZIP mit passendem Namen). */
async function downloadPart(url) {
  const res = await fetch(url, { headers: { 'x-session': conn.session } });
  if (!res.ok) { const b = await res.json().catch(() => ({})); toast(b.error || 'Speichern fehlgeschlagen', 'error'); return; }
  const name = (/filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '') || [])[1] || 'baustein.zip';
  const link = h('a', { href: URL.createObjectURL(await res.blob()), download: name });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

/** Bausteindatei wählen und übernehmen. expect: 'character' | 'npcs' | 'map'. */
async function importPart(expect, query = '') {
  const file = await new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: '.zip,application/zip' });
    input.onchange = () => resolve(input.files[0]);
    input.click();
  });
  if (!file) return null;
  const res = await fetch(`/api/part/import?expect=${expect}${query}`, { method: 'POST', headers: { 'content-type': 'application/zip', 'x-session': conn.session }, body: file });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { toast(body.error || 'Laden fehlgeschlagen', 'error'); return null; }
  return body;
}

async function importCharacter(c) {
  if (!(await dialog({ title: `Charakter auf Platz ${c.seat} laden?`, body: `Der geladene Charakter ersetzt „${c.name}“ auf Platz ${c.seat}. Das Tagebuch des Spielers bleibt.`, okText: 'Datei wählen …' }))) return;
  const r = await importPart('character', `&seat=${c.seat}`);
  if (r) { sheets.delete(c.id); toast(`„${r.name}“ sitzt jetzt auf Platz ${c.seat}`); }
}

async function importNpcs() {
  const r = await importPart('npcs');
  if (!r) return;
  // Geladene NPCs landen im aktuellen Unterreiter
  for (const id of r.ids) await act({ type: 'npc.update', id, patch: { category: npcCat } });
  toast(r.names.length === 1 ? `„${r.names[0]}“ geladen` : `${r.names.length} NPCs geladen`);
}

async function importMap() {
  const r = await importPart('map');
  if (r) { editSceneId = r.id; board.fittedSceneId = null; toast(`Karte „${r.name}“ als neue Szene geladen`); render(); }
}

async function importSave() {
  const file = await new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: '.zip,application/zip' });
    input.onchange = () => resolve(input.files[0]);
    input.click();
  });
  if (!file) return;
  if (!(await dialog({ title: 'Spielstand laden?', body: `„${file.name}“ ersetzt den aktuellen Stand komplett. Lade vorher den aktuellen Stand herunter, falls du ihn behalten willst.`, okText: 'Laden', danger: true }))) return;
  const res = await fetch('/api/import', { method: 'POST', headers: { 'content-type': 'application/zip', 'x-session': conn.session }, body: file });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return toast(body.error || 'Laden fehlgeschlagen', 'error');
  sheets.clear();
  selected = { players: null, npcs: null };
  editSceneId = null;
  board.fittedSceneId = null;
  prevNpcHp = new Map();
  toast('Spielstand geladen');
}

// Bilder per Drag & Drop direkt aus dem Dateimanager hochladen
document.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
document.addEventListener('drop', async (e) => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  await uploadToFolder(e.dataTransfer.files);
});

renderToolbar();
setupViewToggles('dm', board);
start();

// Für automatische Tests (Koordinaten der Karte): window.dnd.board
window.dnd = { board, act: (a) => act(a), get state() { return state; } }; // für Tests und die Browser-Konsole
