'use strict';
/**
 * Ende-zu-Ende-Tests: echter Server, echte Socket.IO-Clients.
 * Laufen unter Linux und Windows (siehe .github/workflows/ci.yml).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io: ioc } = require('socket.io-client');
const { createApp } = require('../server/index');

let inst; let base; let dataDir;
const clients = [];

function connect() {
  const c = ioc(base, { transports: ['websocket'], forceNew: true });
  clients.push(c);
  return c;
}
const emit = (c, ev, payload) => new Promise((r) => c.emit(ev, payload, r));
const nextState = (c) => new Promise((r) => c.once('state', r));
const act = async (c, action) => {
  const res = await emit(c, 'action', action);
  return res;
};
async function joinDM() {
  const c = connect();
  const st = nextState(c);
  const res = await emit(c, 'join', { mode: 'dm' });
  assert.equal(res.ok, true, res.error);
  return { c, session: res.session, state: await st };
}
async function joinPlayer(seat, extra = {}) {
  const c = connect();
  const st = nextState(c);
  // Ist der Platz aus einem früheren Test noch belegt, mit dessen Schlüssel wieder einsteigen.
  const claimToken = inst.getState().seats.find((s) => s.seat === seat).claimToken || undefined;
  const res = await emit(c, 'join', { mode: 'player', seat, pin: '4711', playerName: `P${seat}`, claimToken, ...extra });
  if (!res.ok) return { c, res };
  return { c, res, state: await st };
}
const settle = () => new Promise((r) => setTimeout(r, 80));

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnd-test-'));
  inst = createApp({ port: 0, host: '127.0.0.1', dataDir, openBrowser: false, pin: '4711', autosaveMinutes: 60, language: 'de' });
  const port = await inst.start();
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  clients.forEach((c) => c.close());
  await inst.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('DM meldet sich am Host-Rechner ohne Passwort an', async () => {
  const { state } = await joinDM();
  assert.equal(state.scenes.length, 1);
  assert.equal(state.characters.length, 5);
});

test('Spieler braucht die richtige PIN', async () => {
  const c = connect();
  const res = await emit(c, 'join', { mode: 'player', seat: 1, pin: 'falsch' });
  assert.equal(res.ok, false);
  assert.match(res.error, /PIN/);
});

test('Spieler sieht nur aktive Szene, nichts Verstecktes, keine NPC-Werte', async () => {
  const dm = await joinDM();
  const sceneId = dm.state.activeSceneId;
  const other = (await act(dm.c, { type: 'scene.create', name: 'Geheimer Ort' })).result.id;
  const npcId = (await act(dm.c, { type: 'npc.create', name: 'Goblin' })).result.id;
  await act(dm.c, { type: 'npc.update', id: npcId, patch: { hp: { max: 20, cur: 5 }, note: 'Geheim' } });
  await act(dm.c, { type: 'token.create', sceneId, token: { name: 'Goblin', label: 'A', kind: 'npc', refId: npcId } });
  await act(dm.c, { type: 'token.create', sceneId, token: { name: 'Hinterhalt', hidden: true } });
  await act(dm.c, { type: 'token.create', sceneId: other, token: { name: 'Anderswo' } });
  await act(dm.c, { type: 'dm.notes', text: 'Der Graf ist der Drache' });

  const p = await joinPlayer(2);
  assert.equal(p.res.ok, true, p.res.error);
  await settle();
  const st = await new Promise((r) => { p.c.once('state', r); act(dm.c, { type: 'initiative.add', kind: 'npc', refId: npcId }); });

  assert.equal(st.scenes.length, 1);
  assert.equal(st.scenes[0].id, sceneId);
  const names = st.scenes[0].tokens.map((t) => t.name);
  assert.ok(names.includes('Goblin'));
  assert.ok(!names.includes('Hinterhalt'), 'versteckte Figur darf nicht ankommen');
  assert.ok(!('dmNotes' in st));
  assert.ok(!('npcs' in st));
  const goblin = st.scenes[0].tokens.find((t) => t.name === 'Goblin');
  assert.equal(goblin.condition, 'schwer verletzt');
  assert.equal(st.initiative.entries[0].name, 'Goblin');
  assert.equal(st.initiative.entries[0].condition, 'schwer verletzt');
  assert.ok(!JSON.stringify(st).includes('Geheim'), 'keine NPC-Notiz, keine fremde Szene');
  // eigener Charakter vollständig, fremde nur Name/Bild
  const mine = st.characters.find((c) => c.seat === 2);
  const foreign = st.characters.find((c) => c.seat === 3);
  assert.ok(mine.hp && mine.slots);
  assert.equal(foreign.hp, undefined);
});

test('Private Spielernotizen sieht niemand außer dem Spieler', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(3);
  assert.equal(p.res.ok, true, p.res.error);
  const charId = p.state.characters.find((c) => c.seat === 3).id;
  const dmState = nextState(dm.c);
  const res = await act(p.c, { type: 'character.update', id: charId, patch: { privateNotes: 'Ich traue dem Grafen nicht', inventory: 'Seil' } });
  assert.equal(res.ok, true, res.error);
  const ds = await dmState;
  const c = ds.characters.find((x) => x.id === charId);
  assert.equal(c.privateNotes, undefined);
  assert.equal(c.inventory, 'Seil');
  assert.ok(!JSON.stringify(ds).includes('Grafen nicht'));
  // DM darf private Notizen auch nicht schreiben
  await act(dm.c, { type: 'character.update', id: charId, patch: { privateNotes: 'überschrieben' } });
  assert.equal(inst.getState().characters.find((x) => x.id === charId).privateNotes, 'Ich traue dem Grafen nicht');
});

test('Spieler bewegt nur eigene Figuren, DM alle', async () => {
  const dm = await joinDM();
  const sceneId = dm.state.activeSceneId;
  const own = (await act(dm.c, { type: 'token.create', sceneId, token: { name: 'Held', ownerSeat: 4, kind: 'player' } })).result.id;
  const foreign = (await act(dm.c, { type: 'token.create', sceneId, token: { name: 'Fremd', ownerSeat: 5 } })).result.id;
  const p = await joinPlayer(4);
  assert.equal(p.res.ok, true, p.res.error);
  assert.equal((await act(p.c, { type: 'token.move', sceneId, id: own, x: 100, y: 50, final: true })).ok, true);
  assert.equal((await act(p.c, { type: 'token.move', sceneId, id: foreign, x: 1, y: 1 })).ok, false);
  assert.equal((await act(p.c, { type: 'token.create', sceneId, token: {} })).ok, false, 'Spieler setzen keine Figuren');
  assert.equal((await act(dm.c, { type: 'token.move', sceneId, id: foreign, x: 9, y: 9 })).ok, true);
  const t = inst.getState().scenes[0].tokens.find((x) => x.id === own);
  assert.deepEqual([t.x, t.y], [100, 50]);
});

test('Belegter Platz: abgelehnt, mit Schlüssel wieder verbinden, DM gibt frei', async () => {
  const first = await joinPlayer(5);
  assert.equal(first.res.ok, true, first.res.error);
  const intruder = await joinPlayer(5, { claimToken: undefined });
  assert.equal(intruder.res.ok, false);
  // Wiederverbinden mit dem gemerkten Schlüssel (V9), ohne PIN
  const back = connect();
  const again = await emit(back, 'join', { mode: 'player', seat: 5, claimToken: first.res.claimToken });
  assert.equal(again.ok, true, again.error);
  // DM gibt Platz frei (V10)
  const dm = await joinDM();
  const kicked = new Promise((r) => back.once('kicked', r));
  await act(dm.c, { type: 'seat.release', seat: 5 });
  await kicked;
  const now = await joinPlayer(5, { claimToken: undefined });
  assert.equal(now.res.ok, true, now.res.error);
});

test('Export und Import stellen den Stand exakt wieder her (L3, L4)', async () => {
  const dm = await joinDM();
  // Bild hochladen
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const up = await fetch(`${base}/api/assets?name=Karte&w=1&h=1`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-session': dm.session }, body: png });
  assert.equal(up.status, 200);
  const asset = await up.json();
  const sceneId = inst.getState().activeSceneId;
  await act(dm.c, { type: 'scene.update', id: sceneId, patch: { background: { assetId: asset.id }, night: true, grid: { size: 55 } } });
  await settle();
  const before = JSON.parse(JSON.stringify(inst.getState().scenes));

  const res = await fetch(`${base}/api/export?session=${dm.session}`);
  assert.equal(res.status, 200);
  const zip = Buffer.from(await res.arrayBuffer());

  // Stand verändern, dann Import
  await act(dm.c, { type: 'scene.create', name: 'Wird verworfen' });
  await act(dm.c, { type: 'scene.update', id: sceneId, patch: { night: false } });
  const imp = await fetch(`${base}/api/import`, { method: 'POST', headers: { 'content-type': 'application/zip', 'x-session': dm.session }, body: zip });
  assert.equal(imp.status, 200, await imp.text());
  assert.deepEqual(inst.getState().scenes, before);
  const img = await fetch(`${base}/assets/${asset.file}`);
  assert.equal(img.status, 200);

  // Spieler ohne DM-Session dürfen nicht exportieren
  assert.equal((await fetch(`${base}/api/export`)).status, 403);
});

test('Autosave-Datei wird geschrieben und wieder geladen (L1, L2)', async () => {
  const dm = await joinDM();
  await act(dm.c, { type: 'dm.notes', text: 'Merken!' });
  inst.saveNow();
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
  assert.equal(saved.dmNotes, 'Merken!');
  const { normalizeState } = require('../server/state');
  assert.equal(normalizeState(saved).dmNotes, 'Merken!');
});

test('Initiative-Leiste: hinzufügen, umsortieren, weiterschalten (N7)', async () => {
  const dm = await joinDM();
  const s = inst.getState();
  await act(dm.c, { type: 'initiative.clear' });
  const n = (await act(dm.c, { type: 'npc.create', name: 'Ork' })).result.id;
  await act(dm.c, { type: 'initiative.add', kind: 'npc', refId: n });
  await act(dm.c, { type: 'initiative.add', kind: 'character', refId: s.characters[0].id });
  const ids = inst.getState().initiative.entries.map((e) => e.id);
  assert.equal(inst.getState().initiative.currentId, ids[0]);
  assert.equal((await act(dm.c, { type: 'initiative.reorder', ids: [...ids].reverse() })).ok, true);
  let ini = inst.getState().initiative;
  assert.equal(ini.entries[0].kind, 'character');
  assert.equal(ini.currentId, ids[0], 'die Markierung bleibt beim Ork, auch wenn er nach hinten rutscht');
  await act(dm.c, { type: 'initiative.next' });
  ini = inst.getState().initiative;
  assert.equal(ini.currentId, ini.entries[0].id, 'nach dem letzten geht es wieder vorne los');
});

// ---------------------------------------------------------------- Stufe 0

test('Leck geschlossen: versteckte Gegner tauchen nicht in der Porträtleiste auf (P1)', async () => {
  const dm = await joinDM();
  const sceneId = inst.getState().activeSceneId;
  await act(dm.c, { type: 'initiative.clear' });
  const n = (await act(dm.c, { type: 'npc.create', name: 'Lauernder Goblin' })).result.id;
  const t = (await act(dm.c, { type: 'token.create', sceneId, token: { kind: 'npc', refId: n, name: 'Goblin', hidden: true } })).result.id;
  await act(dm.c, { type: 'initiative.add', kind: 'npc', refId: n, value: 15 });
  const p = await joinPlayer(1, { claimToken: undefined });
  const view = () => require('../server/state').viewForPlayer(inst.getState(), 1);
  assert.equal(view().initiative.entries.some((e) => e.name === 'Lauernder Goblin'), false, 'versteckt = nicht in der Leiste');
  await act(dm.c, { type: 'token.update', sceneId, id: t, patch: { hidden: false } });
  assert.equal(view().initiative.entries.some((e) => e.name === 'Lauernder Goblin'), true, 'aufgedeckt = in der Leiste');
  const entry = inst.getState().initiative.entries.find((e) => e.refId === n);
  await act(dm.c, { type: 'initiative.update', id: entry.id, patch: { visibility: 'hide' } });
  assert.equal(view().initiative.entries.some((e) => e.name === 'Lauernder Goblin'), false, 'DM kann Eintrag fest verbergen');
  p.c.close();
});

test('Bei 0 HP: Spieler sehen „am Boden“, erst „tot“ wenn der DM es sagt (P5)', async () => {
  const dm = await joinDM();
  const sceneId = inst.getState().activeSceneId;
  const n = (await act(dm.c, { type: 'npc.create', name: 'Gefangener' })).result.id;
  await act(dm.c, { type: 'npc.update', id: n, patch: { hp: { max: 7, cur: 7 } } });
  await act(dm.c, { type: 'token.create', sceneId, token: { kind: 'npc', refId: n, name: 'Gefangener' } });
  const res = await act(dm.c, { type: 'hp.apply', targets: [{ kind: 'npc', id: n }], amount: 9, mode: 'damage' });
  assert.deepEqual(res.result.downed.map((d) => d.id), [n], 'DM bekommt Rückmeldung: wer ist auf 0');
  const { viewForPlayer } = require('../server/state');
  const tok = () => viewForPlayer(inst.getState(), 1).scenes[0].tokens.find((t) => t.refId === n);
  assert.equal(tok().condition, 'am Boden');
  await act(dm.c, { type: 'npc.update', id: n, patch: { dead: true } });
  assert.equal(tok().condition, 'tot');
  await act(dm.c, { type: 'hp.apply', targets: [{ kind: 'npc', id: n }], amount: 3, mode: 'heal' });
  assert.equal(tok().condition, 'schwer verletzt', 'Heilung hebt „tot“ wieder auf');
});

// ---------------------------------------------------------------- Stufe 1

test('Zustände: DM an NPCs, Spieler nur am eigenen Charakter; Spieler sehen sie an Figuren (P4)', async () => {
  const dm = await joinDM();
  const sceneId = inst.getState().activeSceneId;
  const n = (await act(dm.c, { type: 'npc.create', name: 'Wolf' })).result.id;
  await act(dm.c, { type: 'token.create', sceneId, token: { kind: 'npc', refId: n, name: 'Wolf' } });
  assert.equal((await act(dm.c, { type: 'conditions.set', target: { kind: 'npc', id: n }, conditions: [{ key: 'unconscious' }, { key: 'custom', label: 'Schläft (Sleep)', color: '#3a3a6a' }] })).ok, true);
  const p = await joinPlayer(2);
  const me = inst.getState().characters.find((c) => c.seat === 2);
  assert.equal((await act(p.c, { type: 'conditions.set', target: { kind: 'character', id: me.id }, conditions: [{ key: 'prone' }] })).ok, true);
  assert.equal((await act(p.c, { type: 'conditions.set', target: { kind: 'npc', id: n }, conditions: [] })).ok, false);
  const { viewForPlayer } = require('../server/state');
  const wolf = viewForPlayer(inst.getState(), 2).scenes[0].tokens.find((t) => t.refId === n);
  assert.deepEqual(wolf.conditions.map((c) => c.label), ['Bewusstlos', 'Schläft (Sleep)']);
  assert.equal(inst.getState().characters.find((c) => c.seat === 2).conditions[0].label, 'Liegend');
  // Todesrettungswürfe
  await act(p.c, { type: 'character.update', id: me.id, patch: { deathSaves: { success: 2, fail: 1 } } });
  assert.deepEqual(inst.getState().characters.find((c) => c.seat === 2).deathSaves, { success: 2, fail: 1 });
  p.c.close();
});

test('Initiativwerte sortieren, Gruppen-Eintrag „Goblins“ (P6)', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  await act(dm.c, { type: 'initiative.clear' });
  const g1 = (await act(dm.c, { type: 'npc.create', name: 'G1' })).result.id;
  const g2 = (await act(dm.c, { type: 'npc.create', name: 'G2' })).result.id;
  await act(dm.c, { type: 'initiative.add', kind: 'character', refId: st.characters[0].id, value: 12 });
  await act(dm.c, { type: 'initiative.add', kind: 'character', refId: st.characters[1].id, value: 20 });
  await act(dm.c, { type: 'initiative.add', kind: 'npc', refId: g1 });
  const grp = (await act(dm.c, { type: 'initiative.addGroup', name: 'Goblins', refIds: [g1, g2], value: 15 })).result.id;
  const ini = inst.getState().initiative;
  assert.equal(ini.entries.filter((e) => e.kind === 'npc').length, 0, 'einzelner Eintrag wandert in die Gruppe');
  await act(dm.c, { type: 'initiative.sort', startTop: true });
  const order = inst.getState().initiative.entries.map((e) => e.value);
  assert.deepEqual(order, [20, 15, 12]);
  assert.equal(inst.getState().initiative.entries[1].id, grp);
  assert.equal(inst.getState().initiative.currentId, inst.getState().initiative.entries[0].id);
});

test('Schaden für mehrere auf einmal, temporäre HP zuerst (P7)', async () => {
  const dm = await joinDM();
  const [a, b] = inst.getState().characters;
  await act(dm.c, { type: 'character.update', id: a.id, patch: { hp: { max: 20, cur: 20, temp: 5 } } });
  await act(dm.c, { type: 'character.update', id: b.id, patch: { hp: { max: 20, cur: 20, temp: 0 } } });
  await act(dm.c, { type: 'hp.apply', targets: [{ kind: 'character', id: a.id }, { kind: 'character', id: b.id }], amount: 8, mode: 'damage' });
  const s = inst.getState();
  assert.deepEqual(s.characters[0].hp, { max: 20, cur: 17, temp: 0 });
  assert.deepEqual(s.characters[1].hp, { max: 20, cur: 12, temp: 0 });
});

test('Mehrfach setzen: 5 Goblins mit eigenen HP und Kennungen (P8)', async () => {
  const dm = await joinDM();
  const sceneId = inst.getState().activeSceneId;
  const base = (await act(dm.c, { type: 'npc.create', name: 'Goblin' })).result.id;
  await act(dm.c, { type: 'npc.update', id: base, patch: { hp: { max: 7, cur: 7 } } });
  const res = await act(dm.c, { type: 'npc.spawn', sceneId, npcId: base, labels: ['A', 'B', 'C', 'D', 'E'], x: 35, y: 35, hidden: true });
  assert.equal(res.result.created.length, 5);
  const s = inst.getState();
  const names = res.result.created.map((c) => s.npcs.find((n) => n.id === c.npcId).name);
  assert.deepEqual(names, ['Goblin', 'Goblin', 'Goblin', 'Goblin', 'Goblin'], 'Kennung steht nur am Marker, nicht im Namen');
  assert.equal(new Set(res.result.created.map((c) => c.npcId)).size, 5, 'jeder Goblin hat eigene HP');
  const toks = s.scenes.find((x) => x.id === sceneId).tokens.filter((t) => res.result.created.some((c) => c.tokenId === t.id));
  assert.ok(toks.every((t) => t.hidden));
  assert.deepEqual(toks.map((t) => t.label), ['A', 'B', 'C', 'D', 'E']);
  // Zweite Welle: Namen wachsen nicht
  const again = await act(dm.c, { type: 'npc.spawn', sceneId, npcId: base, labels: ['F'], x: 0, y: 0 });
  assert.equal(inst.getState().npcs.find((n) => n.id === again.result.created[0].npcId).name, 'Goblin');
});

// ---------------------------------------------------------------- Stufe 2

test('Fog of War: Figuren im Nebel kommen beim Spieler nicht an, eigene schon (P2)', async () => {
  const dm = await joinDM();
  const sceneId = (await act(dm.c, { type: 'scene.create', name: 'Höhle' })).result.id;
  await act(dm.c, { type: 'scene.activate', id: sceneId });
  const inFog = (await act(dm.c, { type: 'token.create', sceneId, token: { name: 'Bugbear', x: 500, y: 500 } })).result.id;
  const mine = (await act(dm.c, { type: 'token.create', sceneId, token: { name: 'Held', ownerSeat: 1, x: 900, y: 900 } })).result.id;
  await act(dm.c, { type: 'fog.reset', sceneId, mode: 'hideAll' });
  const { viewForPlayer } = require('../server/state');
  const ids = () => viewForPlayer(inst.getState(), 1).scenes[0].tokens.map((t) => t.id);
  assert.deepEqual(ids(), [mine]);
  await act(dm.c, { type: 'fog.add', sceneId, shape: { op: 'reveal', type: 'rect', x: 400, y: 400, w: 200, h: 200 } });
  assert.ok(ids().includes(inFog));
  await act(dm.c, { type: 'fog.add', sceneId, shape: { op: 'hide', type: 'stroke', points: [450, 450, 550, 550], r: 30 } });
  assert.ok(!ids().includes(inFog), 'Pinsel verdeckt wieder');
  await act(dm.c, { type: 'fog.undo', sceneId });
  assert.ok(ids().includes(inFog));
  assert.equal(viewForPlayer(inst.getState(), 1).scenes[0].fog.enabled, true);
});

test('Szene pro Spieler: getrennte Gruppen, „Live schalten“ führt zusammen (P3)', async () => {
  const dm = await joinDM();
  const main = inst.getState().activeSceneId;
  const side = (await act(dm.c, { type: 'scene.create', name: 'Kamin' })).result.id;
  await act(dm.c, { type: 'seat.setScene', seat: 2, sceneId: side });
  const { viewForPlayer } = require('../server/state');
  assert.equal(viewForPlayer(inst.getState(), 2).scenes[0].id, side);
  assert.equal(viewForPlayer(inst.getState(), 3).scenes[0].id, main);
  const tok = (await act(dm.c, { type: 'token.create', sceneId: side, token: { name: 'Kletterer', ownerSeat: 2 } })).result.id;
  const p = await joinPlayer(2);
  assert.equal((await act(p.c, { type: 'token.move', sceneId: side, id: tok, x: 10, y: 10 })).ok, true);
  await act(dm.c, { type: 'scene.activate', id: main });
  assert.equal(viewForPlayer(inst.getState(), 2).scenes[0].id, main);
  p.c.close();
});

test('Sicht pro Spieler: nur wer den Wurf geschafft hat, sieht den Goblin (P1/Vorschlag 9)', async () => {
  const dm = await joinDM();
  const sceneId = (await act(dm.c, { type: 'scene.create', name: 'Wald' })).result.id;
  await act(dm.c, { type: 'scene.activate', id: sceneId });
  const t = (await act(dm.c, { type: 'token.create', sceneId, token: { name: 'Späher', visibleTo: [1, 3] } })).result.id;
  const { viewForPlayer } = require('../server/state');
  const sees = (seat) => viewForPlayer(inst.getState(), seat).scenes[0].tokens.some((x) => x.id === t);
  assert.deepEqual([1, 2, 3].map(sees), [true, false, true]);
  await act(dm.c, { type: 'token.update', sceneId, id: t, patch: { visibleTo: null } });
  assert.deepEqual([1, 2, 3].map(sees), [true, true, true]);
});

test('Zeichnungen: Spieler dürfen nur Schablonen legen, versteckte Zeichnungen bleiben geheim (P9)', async () => {
  const dm = await joinDM();
  const sceneId = inst.getState().activeSceneId;
  const secret = (await act(dm.c, { type: 'drawing.create', sceneId, drawing: { type: 'rect', x: 10, y: 10, w: 50, h: 50, hidden: true, label: 'Falltür' } })).result.id;
  const wagon = (await act(dm.c, { type: 'drawing.create', sceneId, drawing: { type: 'rect', x: 100, y: 100, w: 140, h: 70, rotation: 30, label: 'Wagen' } })).result.id;
  const p = await joinPlayer(3);
  assert.equal((await act(p.c, { type: 'drawing.create', sceneId, drawing: { type: 'rect' } })).ok, false);
  const tpl = await act(p.c, { type: 'drawing.create', sceneId, drawing: { type: 'template', shape: 'cone', sizeFt: 15, x: 0, y: 0 } });
  assert.equal(tpl.ok, true);
  assert.equal((await act(p.c, { type: 'drawing.delete', sceneId, id: wagon })).ok, false);
  const { viewForPlayer } = require('../server/state');
  const ids = viewForPlayer(inst.getState(), 3).scenes[0].drawings.map((d) => d.id);
  assert.ok(ids.includes(wagon) && ids.includes(tpl.result.id) && !ids.includes(secret));
  assert.equal(inst.getState().scenes.find((x) => x.id === sceneId).drawings.find((d) => d.id === wagon).rotation, 30);
  p.c.close();
});

// ---------------------------------------------------------------- Stufe 3

test('Gemeinsame Notizen: alle dürfen schreiben, XP und Spieldatum gibt es nicht mehr', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(4);
  assert.equal((await act(p.c, { type: 'party.update', patch: { notes: 'Quest: Gundren finden', xp: 5 } })).ok, true);
  const { viewForPlayer } = require('../server/state');
  assert.deepEqual(viewForPlayer(inst.getState(), 4).party, { notes: 'Quest: Gundren finden' });
  dm.c.close(); p.c.close();
});

test('Questlog: Spieler und DM legen an, ändern, haken ab und löschen', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(4);
  const a = await act(p.c, { type: 'quest.add', title: 'Gundren finden' });
  const b = await act(dm.c, { type: 'quest.add', title: 'Höhle erkunden' });
  assert.equal((await act(dm.c, { type: 'quest.update', id: a.result.id, patch: { done: true, text: 'Er ist in Cragmaw' } })).ok, true);
  assert.equal((await act(p.c, { type: 'quest.delete', id: b.result.id })).ok, true);
  const { viewForPlayer } = require('../server/state');
  const qs = viewForPlayer(inst.getState(), 4).quests;
  assert.equal(qs.length, 1);
  assert.equal(qs[0].done, true);
  assert.equal(qs[0].text, 'Er ist in Cragmaw');
  await act(p.c, { type: 'quest.delete', id: a.result.id });
  dm.c.close(); p.c.close();
});

test('Weltkarte: alle sehen sie, Spieler setzen eigene Pins, Szenen-Verknüpfung bleibt beim DM', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(4);
  const p5 = await joinPlayer(5);
  const st = inst.getState();
  const asset = { id: 'a_world', file: 'a_world.png', name: 'Welt', width: 100, height: 80 };
  st.assets.push(asset);
  assert.equal((await act(p.c, { type: 'world.setMap', assetId: asset.id })).ok, false);
  assert.equal((await act(dm.c, { type: 'world.setMap', assetId: asset.id })).ok, true);
  const dmPin = await act(dm.c, { type: 'world.pin.add', x: 0.2, y: 0.3, name: 'Phandalin', sceneId: st.scenes[0].id });
  const myPin = await act(p.c, { type: 'world.pin.add', x: 0.5, y: 0.5, name: 'Lager', sceneId: st.scenes[0].id });
  assert.equal((await act(p.c, { type: 'world.pin.update', id: myPin.result.id, patch: { name: 'Unser Lager' } })).ok, true);
  assert.equal((await act(p5.c, { type: 'world.pin.delete', id: myPin.result.id })).ok, false, 'fremde Pins sind tabu');
  assert.equal((await act(p.c, { type: 'world.pin.delete', id: dmPin.result.id })).ok, false);
  const { viewForPlayer } = require('../server/state');
  const v = viewForPlayer(st, 4);
  assert.equal(v.world.assetId, asset.id);
  assert.ok(v.assets.some((x) => x.id === asset.id), 'Kartenbild wird mitgeschickt');
  const pins = v.world.pins;
  assert.equal(pins.length, 2);
  assert.ok(pins.every((x) => !('sceneId' in x)), 'Spieler sehen keine Szenen-Verknüpfung');
  assert.equal(pins.find((x) => x.id === myPin.result.id).by, 4);
  assert.equal(st.world.pins.find((x) => x.id === myPin.result.id).sceneId, null, 'Spieler können keine Szene verknüpfen');
  assert.equal(st.world.pins.find((x) => x.id === dmPin.result.id).sceneId, st.scenes[0].id);
  st.world = { assetId: null, pins: [] };
  st.assets = st.assets.filter((x) => x.id !== asset.id);
  dm.c.close(); p.c.close(); p5.c.close();
});

test('Rundenzähler und Effekttimer: neue Runde beim Weiterschalten über das Ende, Effekte zählen herunter', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(4);
  const st = inst.getState();
  await act(dm.c, { type: 'initiative.clear' });
  for (const c of st.characters.slice(0, 2)) await act(dm.c, { type: 'initiative.add', kind: 'character', refId: c.id });
  const segen = await act(dm.c, { type: 'effect.add', name: 'Segen', rounds: 2 });
  const geheim = await act(dm.c, { type: 'effect.add', name: 'Falle scharf', rounds: 5, hidden: true });
  const eigen = await act(p.c, { type: 'effect.add', name: 'Schild', rounds: 1, hidden: true });
  assert.equal(st.initiative.round, 1);
  await act(dm.c, { type: 'initiative.next' });
  assert.equal(st.initiative.round, 1);
  const r = await act(dm.c, { type: 'initiative.next' });
  assert.equal(r.result.round, 2, 'vom Letzten zum Ersten = Runde 2');
  const { viewForPlayer } = require('../server/state');
  const eff = viewForPlayer(st, 4).effects;
  assert.deepEqual(eff.map((e) => e.name).sort(), ['Schild', 'Segen'], 'verdeckte DM-Effekte sehen Spieler nicht, eigene schon');
  const rem = (id) => { const e = st.effects.find((x) => x.id === id); return e.endRound - st.initiative.round + 1; };
  assert.equal(rem(segen.result.id), 1);
  assert.equal(rem(eigen.result.id), 0, 'abgelaufen');
  assert.equal((await act(p.c, { type: 'effect.delete', id: geheim.result.id })).ok, false);
  assert.equal((await act(p.c, { type: 'effect.update', id: eigen.result.id, patch: { remaining: 3 } })).ok, true);
  assert.equal(rem(eigen.result.id), 3);
  await act(dm.c, { type: 'initiative.prev' });
  assert.equal(st.initiative.round, 1, 'zurück über den Anfang = Runde zurück');
  assert.equal((await act(p.c, { type: 'initiative.round', round: 7 })).ok, false);
  await act(dm.c, { type: 'initiative.round', round: 7 });
  assert.equal(st.initiative.round, 7);
  await act(dm.c, { type: 'initiative.clear' });
  assert.equal(st.initiative.round, 1);
  assert.equal(st.effects.length, 0);
  dm.c.close(); p.c.close();
});

test('Charakterbogen: Attribute, Fertigkeiten, Waffen; nur eigener Charakter, andere sehen nichts', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(4);
  const st = inst.getState();
  const mine = st.characters.find((c) => c.seat === 4);
  const other = st.characters.find((c) => c.seat === 5);
  const res = await act(p.c, { type: 'character.update', id: mine.id, patch: {
    level: 5, abilities: { str: 16, dex: 99 }, saveProf: { str: true }, skills: { athletics: 2, perception: 1, bogus: 2 },
    personal: { age: '27', alignment: 'Neutral gut' },
    weapons: [{ name: 'Langbogen', attack: '+7', damage: '1W8+3 Stich', ammo: { cur: 25, max: 20 } }],
    spells: [{ name: 'Feuerpfeil', attack: '+5', damage: '1W10 Feuer', range: '36 m' }],
  } });
  assert.equal(res.ok, true);
  assert.equal(mine.level, 5);
  assert.equal(mine.abilities.str, 16);
  assert.equal(mine.abilities.dex, 30, 'Attribute höchstens 30');
  assert.equal(mine.skills.athletics, 2);
  assert.ok(!('bogus' in mine.skills));
  assert.equal(mine.weapons[0].ammo.cur, 20, 'Munition nicht über Maximum');
  assert.equal(mine.spells[0].range, '36 m');
  assert.equal((await act(p.c, { type: 'character.update', id: other.id, patch: { level: 3 } })).ok, false);
  assert.equal((await act(dm.c, { type: 'character.update', id: mine.id, patch: { level: 6 } })).ok, true);
  const { viewForPlayer } = require('../server/state');
  const seen = viewForPlayer(st, 5).characters.find((c) => c.seat === 4);
  assert.equal(seen.abilities, undefined);
  assert.equal(seen.weapons, undefined);
  dm.c.close(); p.c.close();
});

test('Münznamen und Infotexte: nur der DM ändert sie, Spieler bekommen sie', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(4);
  assert.equal((await act(p.c, { type: 'settings.update', patch: { coinNames: { gp: 'Kronen' } } })).ok, false);
  assert.equal((await act(dm.c, { type: 'settings.update', patch: { coinNames: { gp: 'Kronen' } } })).ok, true);
  assert.equal((await act(p.c, { type: 'help.set', key: 'hp', lines: ['x'] })).ok, false);
  assert.equal((await act(dm.c, { type: 'help.set', key: 'hp', title: 'Lebenspunkte', lines: ['Erste Zeile', ' ', 'Zweite'] })).ok, true);
  assert.equal((await act(dm.c, { type: 'help.set', group: 'conditions', key: 'prone', lines: ['Hinlegen'] })).ok, true);
  const { viewForPlayer } = require('../server/state');
  const v = viewForPlayer(inst.getState(), 4);
  assert.equal(v.coinNames.gp, 'Kronen');
  assert.deepEqual(v.helpTexts.terms.hp, { lines: ['Erste Zeile', 'Zweite'], title: 'Lebenspunkte' });
  assert.deepEqual(v.helpTexts.conditions.prone.lines, ['Hinlegen']);
  await act(dm.c, { type: 'help.set', key: 'hp', lines: null });
  await act(dm.c, { type: 'help.set', group: 'conditions', key: 'prone', lines: null });
  await act(dm.c, { type: 'settings.update', patch: { coinNames: { gp: '' } } });
  const ht = inst.getState().helpTexts;
  assert.deepEqual([ht.terms, ht.conditions], [{}, {}]);
  dm.c.close(); p.c.close();
});

test('Zuschauer: sieht die Live-Szene wie ein Spieler, aber keine Bögen, Notizen oder Verstecktes', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const hidden = await act(dm.c, { type: 'token.create', sceneId: sc.id, token: { name: 'Hinterhalt', hidden: true } });
  const onlyMia = await act(dm.c, { type: 'token.create', sceneId: sc.id, token: { name: 'Nur Mia', visibleTo: [1] } });
  const open = await act(dm.c, { type: 'token.create', sceneId: sc.id, token: { name: 'Offen' } });
  const c = connect();
  const first = nextState(c);
  const res = await emit(c, 'join', { mode: 'spectator' });
  assert.equal(res.ok, true, res.error);
  const v = await first;
  assert.equal(v.spectator, true);
  const ids = v.scenes[0].tokens.map((t) => t.id);
  assert.ok(ids.includes(open.result.id));
  assert.ok(!ids.includes(hidden.result.id));
  assert.ok(!ids.includes(onlyMia.result.id));
  assert.deepEqual(v.characters, []);
  assert.equal(v.party, undefined);
  assert.equal(v.quests, undefined);
  assert.equal(typeof v.initiative.round, 'number');
  assert.equal((await act(c, { type: 'quest.add', title: 'x' })).ok, false, 'Zuschauer dürfen nichts ändern');
  const chat = await emit(c, 'chat.send', { to: 'all', text: 'hallo' });
  assert.equal(chat.ok, false);
  await act(dm.c, { type: 'token.delete', sceneId: sc.id, ids: [hidden.result.id, onlyMia.result.id, open.result.id] });
  c.close(); dm.c.close();
});

test('Szene drehen: Karte, Figuren, Nebel und Raster drehen mit, viermal = wie vorher', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const before = JSON.parse(JSON.stringify(sc));
  const tok = await act(dm.c, { type: 'token.create', sceneId: sc.id, token: { name: 'Dreher', x: 100, y: 200 } });
  sc.fog.shapes.push({ type: 'rect', op: 'reveal', x: 10, y: 20, w: 300, h: 100 });
  const W = 70 * 30; const H = 70 * 20;
  assert.equal((await act(dm.c, { type: 'scene.rotate', id: sc.id, dir: 1 })).result.rotation, 90);
  const t = sc.tokens.find((x) => x.id === tok.result.id);
  assert.deepEqual([t.x, t.y], [H - 200, 100], 'im Uhrzeigersinn: (x, y) → (H − y, x)');
  const f = sc.fog.shapes[sc.fog.shapes.length - 1];
  assert.deepEqual([f.x, f.y, f.w, f.h], [H - 120, 10, 100, 300]);
  for (let i = 0; i < 3; i++) await act(dm.c, { type: 'scene.rotate', id: sc.id, dir: 1 });
  assert.equal(sc.rotation, 0);
  assert.deepEqual([t.x, t.y], [100, 200]);
  await act(dm.c, { type: 'scene.rotate', id: sc.id, dir: -1 });
  await act(dm.c, { type: 'scene.rotate', id: sc.id, dir: 1 });
  assert.deepEqual([t.x, t.y], [100, 200], 'gegen und mit dem Uhrzeigersinn heben sich auf');
  assert.deepEqual([sc.grid.offsetX, sc.grid.offsetY], [before.grid.offsetX, before.grid.offsetY]);
  const p = await joinPlayer(4);
  assert.equal((await act(p.c, { type: 'scene.rotate', id: sc.id, dir: 1 })).ok, false);
  sc.fog.shapes.pop();
  await act(dm.c, { type: 'token.delete', sceneId: sc.id, ids: [tok.result.id] });
  dm.c.close(); p.c.close();
});

test('Münzbilder: landen nicht in der Bildersammlung, Spieler bekommen sie', async () => {
  const dm = await joinDM();
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const res = await fetch(`${base}/api/assets?name=Krone&w=1&h=1&purpose=coin`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-session': dm.session }, body: png });
  const asset = await res.json();
  assert.equal(asset.purpose, 'coin');
  assert.equal((await act(dm.c, { type: 'settings.update', patch: { coinImages: { gp: asset.id } } })).ok, true);
  assert.equal((await act(dm.c, { type: 'settings.update', patch: { coinImages: { sp: 'gibtsnicht' } } })).ok, false);
  const { viewForPlayer } = require('../server/state');
  const v = viewForPlayer(inst.getState(), 4);
  assert.equal(v.coinImages.gp, asset.id);
  assert.ok(v.assets.some((a) => a.id === asset.id));
  await act(dm.c, { type: 'settings.update', patch: { coinImages: { gp: null } } });
  dm.c.close();
});

test('Infotexte: Deutsch und Englisch werden getrennt angepasst', async () => {
  const dm = await joinDM();
  await act(dm.c, { type: 'help.set', key: 'ac', lang: 'en', title: 'AC', lines: ['English line'] });
  const ht = inst.getState().helpTexts;
  assert.deepEqual(ht.en.terms.ac.lines, ['English line']);
  assert.equal(ht.terms.ac, undefined);
  await act(dm.c, { type: 'help.set', key: 'ac', lang: 'en', lines: null });
  assert.equal(ht.en.terms.ac, undefined);
  dm.c.close();
});

test('Bildordner: Upload mit Ordner, verschieben; alte Bilder werden nach Verwendung einsortiert', async () => {
  const dm = await joinDM();
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const up = async (folder) => (await fetch(`${base}/api/assets?name=x&w=1&h=1${folder ? `&folder=${folder}` : ''}`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-session': dm.session }, body: png })).json();
  const a = await up('maps');
  const b = await up('');
  assert.equal(a.folder, 'maps');
  assert.equal(b.folder, 'misc');
  assert.equal((await act(dm.c, { type: 'asset.move', id: b.id, folder: 'objects' })).ok, true);
  assert.equal(inst.getState().assets.find((x) => x.id === b.id).folder, 'objects');
  assert.equal((await act(dm.c, { type: 'asset.move', id: b.id, folder: 'quatsch' })).ok, false);
  const S = require('../server/state');
  const raw = S.createInitialState();
  raw.assets = [{ id: 'a1', file: 'a1.png', name: 'Karte' }, { id: 'a2', file: 'a2.png', name: 'Held' }, { id: 'a3', file: 'a3.png', name: 'Rest' }];
  raw.scenes[0].background = { assetId: 'a1' };
  raw.characters[0].portraitAssetId = 'a2';
  const n = S.normalizeState(raw);
  assert.deepEqual(n.assets.map((x) => x.folder), ['maps', 'characters', 'misc']);
  dm.c.close();
});

test('Figuren ohne Verknüpfung bleiben erlaubt; NPCs haben Werte', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const before = st.npcs.length;
  const r = await act(dm.c, { type: 'token.create', sceneId: sc.id, token: { name: 'Fass', x: 10, y: 10 } });
  const t = sc.tokens.find((x) => x.id === r.result.id);
  assert.equal(t.kind, 'marker', 'reine Figur ohne NPC');
  assert.equal(st.npcs.length, before, 'kein NPC angelegt');
  const horse = await act(dm.c, { type: 'npc.create', name: 'Pferd' });
  const n = st.npcs.find((x) => x.id === horse.result.id);
  assert.equal(n.abilities.str, 10, 'auch ein Pferd hat Werte');
  // alter Spielstand mit Markierung bleibt Markierung
  const S = require('../server/state');
  const raw = S.createInitialState();
  raw.scenes[0].tokens.push({ id: 't_old', name: 'Fass', kind: 'marker', refId: null, x: 0, y: 0, assetId: null });
  const norm = S.normalizeState(raw);
  assert.equal(norm.scenes[0].tokens.find((x) => x.id === 't_old').kind, 'marker');
  await act(dm.c, { type: 'token.delete', sceneId: sc.id, ids: [t.id] });
  await act(dm.c, { type: 'npc.delete', id: n.id });
  dm.c.close();
});

test('NPC-Änderungen gehen auf die Figuren über, Löschen nimmt die Figur mit', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const r = await act(dm.c, { type: 'npc.create', name: 'Wolf' });
  const id = r.result.id;
  const sp = await act(dm.c, { type: 'npc.spawn', sceneId: sc.id, npcId: id, labels: [''], x: 0, y: 0 });
  const tokId = sp.result.created[0].tokenId;
  await act(dm.c, { type: 'npc.update', id, patch: { name: 'Grauwolf', portraitAssetId: 'a_test' } });
  const t = sc.tokens.find((x) => x.id === tokId);
  assert.equal(t.name, 'Grauwolf');
  assert.equal(t.assetId, 'a_test');
  const del = await act(dm.c, { type: 'npc.delete', id });
  assert.equal(del.result.removedTokens, 1);
  assert.ok(!sc.tokens.some((x) => x.id === tokId), 'Figur mit gelöscht');
  dm.c.close();
});

test('Farbmarker: mehrere NPCs bekommen verschiedene, zufällige Farben ohne Kennung', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const r = await act(dm.c, { type: 'npc.create', name: 'Goblin' });
  const sp = await act(dm.c, { type: 'npc.spawn', sceneId: sc.id, npcId: r.result.id, labels: ['', '', '', ''], style: 'color', x: 0, y: 0 });
  const toks = sp.result.created.map((c) => sc.tokens.find((t) => t.id === c.tokenId));
  assert.equal(toks.length, 4);
  assert.ok(toks.every((t) => /^#[0-9a-f]{6}$/.test(t.badgeColor) && t.label === ''));
  assert.equal(new Set(toks.map((t) => t.badgeColor)).size, 4, 'alle verschieden');
  const names = sp.result.created.map((c) => st.npcs.find((n) => n.id === c.npcId).name);
  assert.deepEqual(names, ['Goblin', 'Goblin', 'Goblin', 'Goblin'], 'Farbe steht nicht im Namen');
  for (const c of sp.result.created) await act(dm.c, { type: 'npc.delete', id: c.npcId });
  dm.c.close();
});

test('Attribut-Effekte: Spieler nur für den eigenen Charakter, DM für alle, auch verdeckt', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(4);
  const st = inst.getState();
  const mine = st.characters.find((c) => c.seat === 4);
  const other = st.characters.find((c) => c.seat === 5);
  const ok = await act(p.c, { type: 'effect.add', name: '+8 Stärke', rounds: 8, target: { kind: 'character', id: mine.id }, ability: 'str', delta: 8 });
  assert.equal(ok.ok, true, ok.error);
  const e = st.effects.find((x) => x.id === ok.result.id);
  assert.deepEqual(e.target, { kind: 'character', id: mine.id, ability: 'str', delta: 8 });
  assert.equal((await act(p.c, { type: 'effect.add', name: 'x', rounds: 2, target: { kind: 'character', id: other.id }, ability: 'dex', delta: 2 })).ok, false);
  const npcR = await act(dm.c, { type: 'npc.create', name: 'Oger' });
  assert.equal((await act(p.c, { type: 'effect.add', name: 'x', rounds: 2, target: { kind: 'npc', id: npcR.result.id }, ability: 'str', delta: -2 })).ok, false);
  const secret = await act(dm.c, { type: 'effect.add', name: '−2 Stärke', rounds: 3, target: { kind: 'npc', id: npcR.result.id }, ability: 'str', delta: -2, hidden: true });
  assert.equal(secret.ok, true);
  assert.equal((await act(dm.c, { type: 'effect.add', name: 'x', rounds: 3, target: { kind: 'npc', id: npcR.result.id }, ability: 'str', delta: 0 })).ok, false);
  const { viewForPlayer } = require('../server/state');
  const v = viewForPlayer(st, 4).effects;
  assert.ok(v.some((x) => x.id === ok.result.id));
  assert.ok(!v.some((x) => x.id === secret.result.id));
  await act(dm.c, { type: 'initiative.clear' });
  await act(dm.c, { type: 'npc.delete', id: npcR.result.id });
  dm.c.close(); p.c.close();
});

test('Lichter: nur der DM malt; Spieler sehen sie bei Tag und Nacht; drehen mit', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(4);
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  assert.equal((await act(p.c, { type: 'light.add', sceneId: sc.id, light: { points: [1, 2], r: 50 } })).ok, false);
  assert.equal((await act(dm.c, { type: 'light.add', sceneId: sc.id, light: { points: [100, 200, 120, 210], r: 80 } })).ok, true);
  assert.equal((await act(dm.c, { type: 'light.add', sceneId: sc.id, light: { points: [], r: 80 } })).ok, false);
  const { viewForPlayer } = require('../server/state');
  assert.equal(viewForPlayer(st, 4).scenes[0].lights.length, 1, 'Licht auch am Tag');
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { night: true } });
  assert.equal(viewForPlayer(st, 4).scenes[0].lights.length, 1);
  await act(dm.c, { type: 'scene.rotate', id: sc.id, dir: 1 });
  assert.deepEqual(sc.lights[0].points.slice(0, 2), [70 * 20 - 200, 100]);
  await act(dm.c, { type: 'scene.rotate', id: sc.id, dir: -1 });
  await act(dm.c, { type: 'light.undo', sceneId: sc.id });
  assert.equal(sc.lights.length, 0);
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { night: false } });
  dm.c.close(); p.c.close();
});

test('Chat: an alle, an einzelne; was nicht an den DM geht, sieht der DM nicht', async () => {
  const dm = await joinDM();
  const p4 = await joinPlayer(4);
  const p5 = await joinPlayer(5);
  const got = { dm: [], 4: [], 5: [] };
  dm.c.on('chat', (m) => got.dm.push(m.text));
  p4.c.on('chat', (m) => got[4].push(m.text));
  p5.c.on('chat', (m) => got[5].push(m.text));
  assert.equal((await emit(p4.c, 'chat.send', { to: 'all', text: 'Hallo alle' })).ok, true);
  assert.equal((await emit(p4.c, 'chat.send', { to: [5], text: 'Psst, nur du' })).ok, true);
  assert.equal((await emit(dm.c, 'chat.send', { to: [4], text: 'Du hörst ein Geräusch' })).ok, true);
  assert.equal((await emit(p5.c, 'chat.send', { to: ['dm'], text: 'Ich klaue den Ring' })).ok, true);
  assert.equal((await emit(p5.c, 'chat.send', { to: [], text: 'an niemanden' })).ok, false);
  await settle();
  assert.deepEqual(got.dm, ['Hallo alle', 'Du hörst ein Geräusch', 'Ich klaue den Ring']);
  assert.deepEqual(got[4], ['Hallo alle', 'Psst, nur du', 'Du hörst ein Geräusch']);
  assert.deepEqual(got[5], ['Hallo alle', 'Psst, nur du', 'Ich klaue den Ring']);
  // Verlauf beim Wiederverbinden: ebenfalls gefiltert
  const c = connect();
  const hist = new Promise((r) => c.once('chat:history', r));
  await emit(c, 'join', { mode: 'dm' });
  const h = (await hist).map((m) => m.text);
  assert.ok(!h.includes('Psst, nur du'));
  assert.ok(!JSON.stringify(inst.getState()).includes('Psst'), 'Chat landet nicht im Spielstand');
  c.close(); dm.c.close(); p4.c.close(); p5.c.close();
});

test('Würfel: offene Würfe sehen alle, verdeckte DM-Würfe nur der DM (X1, X2)', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(5);
  const seen = [];
  p.c.on('dice', (r) => seen.push(r));
  const open = await act(p.c, { type: 'dice.roll', expr: '1d20+5' });
  assert.ok(open.result.roll.total >= 6 && open.result.roll.total <= 25);
  const hidden = await act(dm.c, { type: 'dice.roll', expr: '2d20kh1', secret: true });
  assert.equal(hidden.ok, true);
  assert.equal((await act(p.c, { type: 'dice.roll', expr: 'd20+' })).ok, false, 'Tippfehler gibt eine Meldung statt Absturz');
  await settle();
  const { viewForPlayer, viewForDM } = require('../server/state');
  const pl = viewForPlayer(inst.getState(), 5).diceLog.map((d) => d.id);
  assert.ok(pl.includes(open.result.roll.id) && !pl.includes(hidden.result.roll.id));
  assert.ok(viewForDM(inst.getState()).diceLog.some((d) => d.id === hidden.result.roll.id));
  assert.ok(seen.some((r) => r.id === open.result.roll.id) && !seen.some((r) => r.id === hidden.result.roll.id));
  p.c.close();
});

// ---------------------------------------------------------------- Feedback des DM (21.11.)

test('Inventar pro Charakter: Münzen und Gegenstände ändern Spieler selbst und der DM, sonst niemand', async () => {
  const dm = await joinDM();
  const p1 = await joinPlayer(1);
  const p2 = await joinPlayer(2);
  const mine = inst.getState().characters.find((c) => c.seat === 1);
  assert.equal((await act(p1.c, { type: 'character.update', id: mine.id, patch: { coins: { gp: 23, sp: 4 }, inventory: 'Seil' } })).ok, true);
  assert.equal((await act(dm.c, { type: 'character.update', id: mine.id, patch: { coins: { pp: 1 } } })).ok, true, 'DM darf etwas eintragen');
  assert.equal((await act(p2.c, { type: 'character.update', id: mine.id, patch: { coins: { gp: 0 } } })).ok, false, 'fremdes Inventar ist tabu');
  const c = inst.getState().characters.find((x) => x.seat === 1);
  assert.deepEqual(c.coins, { pp: 1, gp: 23, sp: 4, cp: 0 });
  assert.equal(c.inventory, 'Seil');
  // Fremde Spieler sehen weder Münzen noch Gegenstände
  const { viewForPlayer } = require('../server/state');
  const seenBy2 = viewForPlayer(inst.getState(), 2).characters.find((x) => x.seat === 1);
  assert.equal(seenBy2.coins, undefined);
  assert.equal(seenBy2.inventory, undefined);
  // Negative oder kaputte Werte werden abgefangen
  await act(p1.c, { type: 'character.update', id: mine.id, patch: { coins: { cp: -5, gp: 'viel' } } });
  assert.deepEqual(inst.getState().characters.find((x) => x.seat === 1).coins, { pp: 1, gp: 0, sp: 4, cp: 0 });
  p1.c.close(); p2.c.close();
});

test('Bogen anpassen: Zauberplätze und Zähler ausblendbar, Spieler dürfen das am eigenen Bogen', async () => {
  const p3 = await joinPlayer(3);
  const me = inst.getState().characters.find((c) => c.seat === 3);
  assert.deepEqual(me.sheetPrefs, { slots: true, counters: true });
  assert.equal((await act(p3.c, { type: 'character.update', id: me.id, patch: { sheetPrefs: { slots: false } } })).ok, true);
  assert.deepEqual(inst.getState().characters.find((c) => c.seat === 3).sheetPrefs, { slots: false, counters: true });
  p3.c.close();
});

test('Zustand „Blutend“ gibt es', async () => {
  const dm = await joinDM();
  const n = (await act(dm.c, { type: 'npc.create', name: 'Ork' })).result.id;
  await act(dm.c, { type: 'conditions.set', target: { kind: 'npc', id: n }, conditions: [{ key: 'bleeding' }] });
  assert.equal(inst.getState().npcs.find((x) => x.id === n).conditions[0].label, 'Blutend');
});

test('Infotexte: jeder Zustand aus dem Katalog hat eine Erklärung, Quelle ist SRD 5.1', () => {
  const help = require('../shared/rules-help.json');
  const cat = require('../shared/conditions.json');
  for (const c of cat.conditions) assert.ok(help.conditions[c.key], `Erklärung fehlt: ${c.key}`);
  assert.match(help.attribution, /System Reference Document 5\.1/);
  assert.match(help.attribution, /creativecommons\.org\/licenses\/by\/4\.0/);
});

test('Zauberplätze einzeln abhaken: nur der gewählte Platz ist verbraucht', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const c = st.characters[0];
  await act(dm.c, { type: 'character.update', id: c.id, patch: { slots: [{ level: 1, max: 4, marks: [false, false, true, false] }] } });
  const sl = c.slots.find((x) => x.level === 1);
  assert.deepEqual(sl.marks, [false, false, true, false]);
  assert.equal(sl.used, 1);
  // alter Stand: nur Anzahl → die ersten sind verbraucht
  const S = require('../server/state');
  const raw = S.createInitialState();
  raw.characters[0].slots = [{ level: 2, max: 3, used: 2 }];
  const n = S.normalizeState(raw);
  assert.deepEqual(n.characters[0].slots.find((x) => x.level === 2).marks, [true, true, false]);
  await act(dm.c, { type: 'character.update', id: c.id, patch: { slots: [] } });
  dm.c.close();
});

test('Radierer: Linie zerfällt in Stücke, ganz wegradiert = gelöscht; nur DM', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(2);
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const r = await act(dm.c, { type: 'drawing.create', sceneId: sc.id, drawing: { type: 'line', x: 0, y: 0, points: [0, 0, 100, 0, 200, 0], stroke: '#123456', strokeWidth: 5 } });
  const id = r.result.id;
  assert.equal((await act(p.c, { type: 'drawing.erase', sceneId: sc.id, id, pieces: [] })).ok, false);
  const e = await act(dm.c, { type: 'drawing.erase', sceneId: sc.id, id, pieces: [{ x: 0, y: 0, points: [0, 0, 50, 0] }, { x: 150, y: 0, points: [0, 0, 50, 0] }] });
  assert.equal(e.result.ids.length, 2);
  assert.ok(!sc.drawings.some((d) => d.id === id));
  const parts = sc.drawings.filter((d) => e.result.ids.includes(d.id));
  assert.ok(parts.every((d) => d.stroke === '#123456' && d.strokeWidth === 5));
  await act(dm.c, { type: 'drawing.erase', sceneId: sc.id, id: parts[0].id, pieces: [] });
  assert.ok(!sc.drawings.some((d) => d.id === parts[0].id), 'ganz wegradiert');
  await act(dm.c, { type: 'drawing.delete', sceneId: sc.id, id: parts[1].id });
  p.c.close(); dm.c.close();
});

test('Jede Szene hat ihre eigene Porträtleiste; neue Szene startet leer', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const first = st.activeSceneId;
  const r = await act(dm.c, { type: 'npc.create', name: 'Ork' });
  await act(dm.c, { type: 'initiative.add', kind: 'npc', refId: r.result.id, value: 12 });
  await act(dm.c, { type: 'initiative.round', round: 3 });
  await act(dm.c, { type: 'effect.add', name: 'Segen', rounds: 5 });
  const eff = st.effects[st.effects.length - 1];
  const n0 = st.initiative.entries.length;
  const sc = await act(dm.c, { type: 'scene.create', name: 'Leer' });
  const fresh = st.scenes.find((x) => x.id === sc.result.id);
  assert.equal(fresh.tokens.length, 0);
  await act(dm.c, { type: 'scene.activate', id: sc.result.id });
  assert.equal(st.initiative.entries.length, 0, 'leere Leiste');
  assert.equal(st.initiative.round, 1);
  assert.equal(eff.endRound - st.initiative.round + 1, 5, 'Effekt behält seine Runden');
  // NPC löschen entfernt ihn auch aus der gespeicherten Leiste der anderen Szene
  const r2 = await act(dm.c, { type: 'npc.create', name: 'Troll' });
  await act(dm.c, { type: 'scene.activate', id: first });
  assert.equal(st.initiative.entries.length, n0, 'alte Leiste zurück');
  assert.equal(st.initiative.round, 3);
  await act(dm.c, { type: 'initiative.add', kind: 'npc', refId: r2.result.id });
  await act(dm.c, { type: 'scene.activate', id: sc.result.id });
  await act(dm.c, { type: 'npc.delete', id: r2.result.id });
  assert.ok(!st.scenes.find((x) => x.id === first).initiative.entries.some((e) => e.refId === r2.result.id));
  // gelöschte Live-Szene: Leiste der anderen wird geladen
  await act(dm.c, { type: 'scene.delete', id: sc.result.id });
  assert.equal(st.activeSceneId === first || st.scenes.some((x) => x.id === st.activeSceneId), true);
  if (st.activeSceneId === first) assert.equal(st.initiative.round, 3);
  // Spieler bekommen keine fremden Leisten
  const p = await joinPlayer(1);
  assert.equal(p.state.scenes[0].initiative, undefined);
  await act(dm.c, { type: 'effect.delete', id: eff.id });
  await act(dm.c, { type: 'npc.delete', id: r.result.id });
  await act(dm.c, { type: 'initiative.round', round: 1 });
  p.c.close(); dm.c.close();
});

test('NPC-Initiative würfeln: W20 + GE-Bonus, Spieler unverändert, nicht sortiert', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  await act(dm.c, { type: 'initiative.clear' });
  const a = await act(dm.c, { type: 'npc.create', name: 'Flink' });
  await act(dm.c, { type: 'npc.update', id: a.result.id, patch: { abilities: { dex: 18 } } });
  const b = await act(dm.c, { type: 'npc.create', name: 'Lahm' });
  const c = st.characters[0];
  await act(dm.c, { type: 'initiative.add', kind: 'character', refId: c.id, value: 7 });
  await act(dm.c, { type: 'initiative.add', kind: 'npc', refId: a.result.id });
  await act(dm.c, { type: 'initiative.add', kind: 'npc', refId: b.result.id });
  const order = st.initiative.entries.map((e) => e.id);
  const p = await joinPlayer(1);
  assert.equal((await act(p.c, { type: 'initiative.rollNpcs' })).ok, false);
  const r = await act(dm.c, { type: 'initiative.rollNpcs' });
  assert.equal(r.result.rolls.length, 2);
  const fa = st.initiative.entries.find((e) => e.refId === a.result.id);
  assert.ok(fa.value >= 5 && fa.value <= 24, 'W20 + 4');
  assert.ok(r.result.rolls.every((x) => x.d20 >= 1 && x.d20 <= 20));
  assert.equal(st.initiative.entries.find((e) => e.refId === c.id).value, 7);
  assert.deepEqual(st.initiative.entries.map((e) => e.id), order, 'nicht sortiert');
  await act(dm.c, { type: 'npc.delete', id: a.result.id });
  await act(dm.c, { type: 'npc.delete', id: b.result.id });
  await act(dm.c, { type: 'initiative.clear' });
  p.c.close(); dm.c.close();
});

test('Licht radieren: Radierstriche werden gespeichert und mit „Rückgängig“ entfernt', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  await act(dm.c, { type: 'light.add', sceneId: sc.id, light: { points: [10, 10], r: 50 } });
  await act(dm.c, { type: 'light.add', sceneId: sc.id, light: { points: [10, 10, 30, 10], r: 20, erase: true } });
  assert.equal(sc.lights.at(-1).erase, true);
  assert.ok(!sc.lights.at(-2).erase);
  await act(dm.c, { type: 'light.undo', sceneId: sc.id });
  assert.ok(!sc.lights.some((l) => l.erase));
  await act(dm.c, { type: 'light.clear', sceneId: sc.id });
  dm.c.close();
});

test('Bildausschnitt: quadratischer Ausschnitt ersetzt das Porträt, Original bleibt, zurücksetzbar', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const post = (q) => fetch(`${base}/api/assets?${q}`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-session': dm.session }, body: png });
  const orig = await (await post('name=Ork&w=300&h=500&folder=characters')).json();
  const r = await post(`name=Ork%20(Ausschnitt)&w=512&h=512&purpose=crop&of=${orig.id}&cx=0.5&cy=0.3&z=1.5`);
  assert.equal(r.status, 200);
  const crop = await r.json();
  const a = st.assets.find((x) => x.id === orig.id);
  assert.equal(a.cropAssetId, crop.id);
  assert.deepEqual(a.crop, { x: 0.5, y: 0.3, z: 1.5 });
  assert.equal(st.assets.find((x) => x.id === crop.id).purpose, 'crop');
  // neuer Ausschnitt ersetzt den alten
  const crop2 = await (await post(`name=x&w=512&h=512&purpose=crop&of=${orig.id}&cx=0.4&cy=0.4&z=1`)).json();
  assert.ok(!st.assets.some((x) => x.id === crop.id));
  assert.equal(a.cropAssetId, crop2.id);
  // Spieler bekommen den Ausschnitt mit, wenn das Porträt sichtbar ist
  const c = st.characters[0];
  await act(dm.c, { type: 'character.update', id: c.id, patch: { portraitAssetId: orig.id } });
  const p = await joinPlayer(c.seat);
  assert.ok(p.state.assets.some((x) => x.id === crop2.id));
  assert.equal((await act(p.c, { type: 'asset.cropReset', id: orig.id })).ok, false);
  await act(dm.c, { type: 'asset.cropReset', id: orig.id });
  assert.equal(a.cropAssetId, undefined);
  assert.ok(!st.assets.some((x) => x.id === crop2.id));
  assert.equal((await post('name=y&w=1&h=1&purpose=crop&of=gibtsnicht')).status, 400);
  await act(dm.c, { type: 'character.update', id: c.id, patch: { portraitAssetId: null } });
  p.c.close(); dm.c.close();
});

test('Farbmarker: ein einzelner NPC bleibt ohne Marker und behält seinen Namen', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const r = await act(dm.c, { type: 'npc.create', name: 'Einsiedler' });
  const sp = await act(dm.c, { type: 'npc.spawn', sceneId: sc.id, npcId: r.result.id, labels: [''], style: 'color', x: 0, y: 0 });
  const t = sc.tokens.find((x) => x.id === sp.result.created[0].tokenId);
  assert.equal(t.badgeColor, null);
  assert.equal(st.npcs.find((n) => n.id === r.result.id).name, 'Einsiedler');
  await act(dm.c, { type: 'npc.delete', id: r.result.id });
  dm.c.close();
});

test('Licht mit Farbe, Nebel/Wolken malen und radieren', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(1);
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  await act(dm.c, { type: 'light.add', sceneId: sc.id, light: { points: [10, 10], r: 40, color: '#33aaff' } });
  assert.equal(sc.lights.at(-1).color, '#33aaff');
  assert.equal((await act(p.c, { type: 'cloud.add', sceneId: sc.id, cloud: { points: [1, 1], r: 30 } })).ok, false);
  await act(dm.c, { type: 'cloud.add', sceneId: sc.id, cloud: { points: [100, 100, 200, 120], r: 60, color: '#9fd18b' } });
  await act(dm.c, { type: 'cloud.add', sceneId: sc.id, cloud: { points: [150, 110], r: 20, erase: true } });
  assert.equal(sc.clouds.length, 2);
  assert.equal(sc.clouds[0].color, '#9fd18b');
  assert.equal(sc.clouds[1].erase, true);
  const pv = require('../server/state').viewForPlayer(st, 1).scenes[0];
  assert.equal(pv.clouds.length, 2, 'Spieler sehen den Nebel');
  await act(dm.c, { type: 'cloud.undo', sceneId: sc.id });
  assert.equal(sc.clouds.length, 1);
  await act(dm.c, { type: 'cloud.clear', sceneId: sc.id });
  await act(dm.c, { type: 'light.clear', sceneId: sc.id });
  assert.equal(sc.clouds.length, 0);
  p.c.close(); dm.c.close();
});

test('Sechseck-Raster: Rasterform speichern, beim Drehen wechselt die Ausrichtung', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const r = await act(dm.c, { type: 'scene.create', name: 'Hex' });
  const sc = st.scenes.find((x) => x.id === r.result.id);
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { grid: { type: 'hex', size: 63.5 } } });
  assert.equal(sc.grid.type, 'hex');
  assert.equal(sc.grid.size, 63.5);
  await act(dm.c, { type: 'scene.rotate', id: sc.id, dir: 1 });
  assert.equal(sc.grid.type, 'hexflat');
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { grid: { type: 'unsinn' } } });
  assert.equal(sc.grid.type, 'square');
  await act(dm.c, { type: 'scene.delete', id: sc.id });
  dm.c.close();
});

test('NPCs und Gegner, Angriffe, Kopien im aktuellen Zustand mit neuem Marker', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const g = await act(dm.c, { type: 'npc.create', name: 'Ork', category: 'enemy' });
  const n = st.npcs.find((x) => x.id === g.result.id);
  assert.equal(n.category, 'enemy');
  await act(dm.c, { type: 'npc.update', id: n.id, patch: { weapons: [{ name: 'Großaxt', attack: '+5', damage: '1W12+3 Hieb' }], hp: { max: 15, cur: 9 } } });
  assert.equal(n.weapons[0].name, 'Großaxt');
  // zwei Orks mit Buchstaben setzen
  const sp = await act(dm.c, { type: 'npc.spawn', sceneId: sc.id, npcId: n.id, labels: ['A', 'B'], x: 0, y: 0 });
  const tA = sc.tokens.find((t) => t.id === sp.result.created[0].tokenId);
  // Figur kopieren: eigener NPC, aktueller Zustand, nächster freier Buchstabe, Name ohne „Kopie“
  const d = await act(dm.c, { type: 'token.duplicate', sceneId: sc.id, id: tA.id });
  const cp = st.npcs.find((x) => x.id === d.result.npcId);
  const ct = sc.tokens.find((t) => t.id === d.result.id);
  assert.notEqual(cp.id, n.id);
  assert.equal(cp.name, 'Ork');
  assert.equal(cp.hp.cur, 9, 'aktueller Zustand');
  assert.equal(cp.category, 'enemy');
  assert.equal(ct.label, 'C');
  // Farbmarker: Kopie bekommt eine freie Farbe
  const w = await act(dm.c, { type: 'npc.create', name: 'Wolf' });
  const ws = await act(dm.c, { type: 'npc.spawn', sceneId: sc.id, npcId: w.result.id, labels: ['', ''], style: 'color', x: 0, y: 0 });
  const wt = ws.result.created.map((c) => sc.tokens.find((t) => t.id === c.tokenId));
  const dup = await act(dm.c, { type: 'npc.duplicate', id: ws.result.created[0].npcId });
  const dt = sc.tokens.find((t) => t.id === dup.result.tokenId);
  assert.ok(dt.badgeColor && !wt.some((t) => t.badgeColor === dt.badgeColor), 'freie Farbe');
  assert.equal(st.npcs.find((x) => x.id === dup.result.id).name, 'Wolf', 'ohne (Kopie)');
  // Bearbeitet und erneut gesetzt: Kopie hat den bearbeiteten Stand
  await act(dm.c, { type: 'npc.update', id: n.id, patch: { hp: { max: 30, cur: 30 }, abilities: { str: 18 } } });
  const again = await act(dm.c, { type: 'npc.spawn', sceneId: sc.id, npcId: n.id, labels: ['D'], x: 0, y: 0 });
  const an = st.npcs.find((x) => x.id === again.result.created[0].npcId);
  assert.equal(an.hp.max, 30); assert.equal(an.abilities.str, 18);
  for (const x of [...st.npcs]) if (['Ork', 'Wolf'].includes(x.baseName || x.name)) await act(dm.c, { type: 'npc.delete', id: x.id });
  dm.c.close();
});

test('Bearbeitungsmodus: Spieler sehen den letzten Live-Stand, Live schalten gibt alles frei', async () => {
  const dm = await joinDM();
  const S = require('../server/state');
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const p = await joinPlayer(1);
  assert.equal((await act(p.c, { type: 'live.set', live: false })).ok, false);
  await act(dm.c, { type: 'live.set', live: false });
  assert.equal(S.viewForDM(st).editMode, true);
  assert.equal(S.viewForDM(st).liveSnapshot, undefined);
  const t = await act(dm.c, { type: 'token.create', sceneId: sc.id, token: { name: 'Geheimtür', x: 10, y: 10 } });
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { night: !sc.night } });
  const pv = S.viewForPlayer(st, 1).scenes[0];
  assert.ok(!pv.tokens.some((x) => x.id === t.result.id), 'neue Figur noch unsichtbar');
  assert.notEqual(pv.night, sc.night, 'Nachtfilter noch alt');
  await act(dm.c, { type: 'live.set', live: true });
  const pv2 = S.viewForPlayer(st, 1).scenes[0];
  assert.ok(pv2.tokens.some((x) => x.id === t.result.id), 'nach Live sichtbar');
  assert.equal(pv2.night, sc.night);
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { night: false } });
  await act(dm.c, { type: 'token.delete', sceneId: sc.id, ids: [t.result.id] });
  p.c.close(); dm.c.close();
});

test('Ping-Farben: jede nur einmal, Ping geht an alle in der Szene', async () => {
  const S = require('../server/state');
  const dm = await joinDM();
  const st = inst.getState();
  for (const s of st.seats) if (s.seat >= 2 && s.seat <= 3 && s.claimToken) await act(dm.c, { type: 'seat.release', seat: s.seat });
  const join = (seat, color) => new Promise((resolve) => {
    const c = connect();
    c.emit('join', { mode: 'player', seat, pin: '4711', playerName: `P${seat}`, color }, (res) => resolve({ c, res }));
  });
  const a = await join(2, '#2b53a7');
  assert.equal(a.res.ok, true);
  assert.equal(st.seats.find((s) => s.seat === 2).color, '#2b53a7');
  const b = await join(3, '#2B53A7');
  assert.equal(b.res.ok, false, 'Farbe schon vergeben');
  assert.equal(b.res.colorTaken, true);
  b.c.close();
  const info = await (await fetch(`${base}/api/public-info`)).json();
  assert.deepEqual(info.pingColors, S.PING_COLORS);
  assert.equal(info.seats.find((s) => s.seat === 2).color, '#2b53a7');
  // Ping kommt beim DM an, mit Spielerfarbe
  const got = new Promise((resolve) => dm.c.once('ping:map', resolve));
  a.c.emit('ping:map', { sceneId: st.activeSceneId, x: 100, y: 200 }, () => {});
  const m = await got;
  assert.equal(m.color, '#2b53a7'); assert.equal(m.x, 100);
  // DM-Ping ist weiß
  await settle();
  const got2 = new Promise((resolve) => a.c.once('ping:map', resolve));
  dm.c.emit('ping:map', { sceneId: st.activeSceneId, x: 5, y: 5 }, () => {});
  assert.equal((await got2).color, '#e3ded5');
  await act(dm.c, { type: 'seat.release', seat: 2 });
  assert.equal(st.seats.find((s) => s.seat === 2).color, null, 'Farbe wieder frei');
  a.c.close(); dm.c.close();
});

test('Blitze malen: zufällige Farben oder feste Farbe, radieren, Spieler sehen sie', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(1);
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  assert.equal((await act(p.c, { type: 'bolt.add', sceneId: sc.id, bolt: { points: [1, 1], r: 30 } })).ok, false);
  await act(dm.c, { type: 'bolt.add', sceneId: sc.id, bolt: { points: [10, 10, 80, 20], r: 50, color: 'random' } });
  await act(dm.c, { type: 'bolt.add', sceneId: sc.id, bolt: { points: [200, 200], r: 40, color: '#ffe066' } });
  await act(dm.c, { type: 'bolt.add', sceneId: sc.id, bolt: { points: [200, 200], r: 20, erase: true } });
  assert.deepEqual(sc.bolts.map((b) => b.color || (b.erase && 'erase')), ['random', '#ffe066', 'erase']);
  assert.equal(require('../server/state').viewForPlayer(st, 1).scenes[0].bolts.length, 3);
  await act(dm.c, { type: 'bolt.undo', sceneId: sc.id });
  assert.equal(sc.bolts.length, 2);
  await act(dm.c, { type: 'bolt.clear', sceneId: sc.id });
  assert.equal(sc.bolts.length, 0);
  p.c.close(); dm.c.close();
});

test('Regen: nur DM, nur gültige Stufen, Spieler sehen ihn', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(1);
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  assert.equal((await act(p.c, { type: 'scene.update', id: sc.id, patch: { rain: 'heavy' } })).ok, false);
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { rain: 'heavy' } });
  assert.equal(sc.rain, 'heavy');
  assert.equal(require('../server/state').viewForPlayer(st, 1).scenes[0].rain, 'heavy');
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { rain: 'sintflut' } });
  assert.equal(sc.rain, 'off');
  p.c.close(); dm.c.close();
});

test('Feuerschein: eigene Ebene mit Stärke und Flackern, Stärke auch bei Licht, Nebel, Blitzen', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(1);
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  assert.equal((await act(p.c, { type: 'fire.add', sceneId: sc.id, fire: { points: [1, 1], r: 30 } })).ok, false);
  await act(dm.c, { type: 'fire.add', sceneId: sc.id, fire: { points: [10, 10, 40, 40], r: 50, color: '#ff7a1a', i: 0.9, f: 2 } });
  await act(dm.c, { type: 'fire.add', sceneId: sc.id, fire: { points: [10, 10], r: 20, erase: true, i: 1 } });
  assert.deepEqual([sc.fires[0].i, sc.fires[0].f], [0.9, 1], 'Flackern auf 0–1 begrenzt');
  assert.equal(sc.fires[1].i, undefined, 'Radierstrich ohne Stärke');
  assert.equal(require('../server/state').viewForPlayer(st, 1).scenes[0].fires.length, 2);
  for (const kind of ['light', 'cloud', 'bolt']) {
    await act(dm.c, { type: `${kind}.add`, sceneId: sc.id, [kind]: { points: [5, 5], r: 40, i: 0.02 } });
  }
  assert.deepEqual([sc.lights.at(-1).i, sc.clouds.at(-1).i, sc.bolts.at(-1).i], [0.1, 0.1, 0.1], 'Stärke mindestens 0,1');
  await act(dm.c, { type: 'fire.undo', sceneId: sc.id });
  assert.equal(sc.fires.length, 1);
  await act(dm.c, { type: 'fire.clear', sceneId: sc.id });
  assert.equal(sc.fires.length, 0);
  p.c.close(); dm.c.close();
});

test('Infotexte als Dokument: Word und Druckseite mit DM-Anpassungen, nur für den DM', async () => {
  const AdmZip = require('adm-zip');
  const dm = await joinDM();
  const p = await joinPlayer(1);
  await act(dm.c, { type: 'help.set', group: 'terms', key: 'ac', lang: 'de', title: 'Rüstungsklasse (RK)', lines: ['Hausregel: Schilde geben +3.'] });
  assert.equal((await fetch(`${base}/api/help-doc.docx?session=${p.session}`)).status, 403);
  const res = await fetch(`${base}/api/help-doc.docx?lang=de&session=${dm.session}`);
  assert.equal(res.status, 200);
  const zip = new AdmZip(Buffer.from(await res.arrayBuffer()));
  const xml = zip.readAsText('word/document.xml');
  for (const part of ['[Content_Types].xml', '_rels/.rels', 'word/styles.xml', 'word/numbering.xml']) assert.ok(zip.getEntry(part), part);
  assert.match(xml, /Trefferpunkte \(HP\)/);
  assert.match(xml, /Hausregel: Schilde geben \+3\./);
  assert.match(xml, /vom DM angepasst/);
  assert.match(xml, /Bezaubert/);
  const html = await (await fetch(`${base}/api/help-doc.html?lang=en&session=${dm.session}`)).text();
  assert.match(html, /<h1>Info texts<\/h1>/);
  assert.match(html, /Charmed/);
  await act(dm.c, { type: 'help.set', group: 'terms', key: 'ac', lang: 'de', lines: null });
  p.c.close(); dm.c.close();
});

test('Farbstich und pulsierendes Licht', async () => {
  const dm = await joinDM();
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { tint: { color: '#2e8b57', strength: 3 } } });
  assert.deepEqual(sc.tint, { color: '#2e8b57', strength: 0.9 });
  assert.deepEqual(require('../server/state').viewForPlayer(st, 1).scenes[0].tint, sc.tint);
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { tint: null } });
  assert.equal(sc.tint, null);
  await act(dm.c, { type: 'light.add', sceneId: sc.id, light: { points: [1, 1, 300, 1], r: 40, pulse: 'blink', ps: 0 } });
  await act(dm.c, { type: 'light.add', sceneId: sc.id, light: { points: [1, 1], r: 40, pulse: 'disco' } });
  assert.deepEqual([sc.lights.at(-2).pulse, sc.lights.at(-2).ps], ['blink', 0.1]);
  assert.equal(sc.lights.at(-1).pulse, undefined);
  dm.c.close();
});

test('Karten: Stapel, ziehen, Hand, Tisch, verdeckt/offen, Rechte', async () => {
  const dm = await joinDM();
  const p1 = await joinPlayer(1);
  const p2 = await joinPlayer(2);
  const st = inst.getState();
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const S = require('../server/state');
  assert.equal((await act(p1.c, { type: 'deck.create', name: 'X' })).ok, false, 'nur der DM legt Stapel an');
  const deckId = (await act(dm.c, { type: 'deck.create', name: 'Ereignisse' })).result.id;
  await act(dm.c, { type: 'deck.cardAdd', deckId, card: { name: 'Nebel', text: 'Sicht 1 Feld', count: 3 } });
  await act(dm.c, { type: 'deck.cardAdd', deckId, card: { name: 'Fledermäuse', count: 2 } });
  const deck = st.decks.find((d) => d.id === deckId);
  assert.equal(deck.pile.length, 5);
  // Spieler dürfen erst ziehen, wenn der DM es erlaubt
  assert.equal((await act(p1.c, { type: 'card.draw', deckId })).ok, false);
  await act(dm.c, { type: 'deck.update', id: deckId, patch: { playersDraw: true } });
  const drawn = (await act(p1.c, { type: 'card.draw', deckId, count: 2 })).result.ids;
  assert.equal(st.hands['1'].length, 2);
  assert.equal((await act(p1.c, { type: 'card.draw', deckId, to: { zone: 'hand', holder: 2 } })).ok, false, 'nicht auf fremde Hände');
  // Sicht: eigene Hand mit Vorderseite, fremde nur als Anzahl, keine Vorlagen
  let v1 = S.viewForPlayer(st, 1); let v2 = S.viewForPlayer(st, 2);
  assert.ok(v1.hands['1'][0].face.name);
  assert.equal(v2.hands['1'], undefined);
  assert.equal(v2.handCounts['1'], 2);
  assert.equal(v2.decks[0].cards, undefined, 'Spieler sehen die Kartenliste nicht');
  assert.equal(v2.decks[0].pileCount, 3);
  // verdeckt auf den Tisch: nur Besitzer und DM sehen die Vorderseite
  await act(p1.c, { type: 'card.move', id: drawn[0], to: { zone: 'table', x: 100, y: 120, faceUp: false } });
  v1 = S.viewForPlayer(st, 1); v2 = S.viewForPlayer(st, 2);
  assert.ok(v1.table[0].face, 'Besitzer sieht seine verdeckte Karte');
  assert.equal(v2.table[0].face, undefined, 'andere sehen nur die Rückseite');
  assert.equal(v2.table[0].back.deckName, 'Ereignisse');
  assert.ok(S.viewForDM(st).table[0].face);
  assert.equal((await act(p2.c, { type: 'card.flip', id: drawn[0] })).ok, false, 'fremde Karte nicht umdrehen');
  await act(p1.c, { type: 'card.flip', id: drawn[0] });
  assert.ok(S.viewForPlayer(st, 2).table[0].face, 'aufgedeckt: alle sehen sie');
  assert.equal(st.cardTable[0].sceneId, sc.id);
  // verschieben behält Lage, ablegen, Ablage oben sichtbar
  await act(p1.c, { type: 'card.move', id: drawn[0], to: { zone: 'table', x: 300, y: 50 } });
  assert.deepEqual([st.cardTable[0].x, st.cardTable[0].faceUp], [300, true]);
  await act(p1.c, { type: 'card.move', id: drawn[0], to: { zone: 'discard' } });
  assert.ok(S.viewForPlayer(st, 2).decks[0].discardTop.face);
  assert.equal((await act(p2.c, { type: 'card.move', id: drawn[1], to: { zone: 'discard' } })).ok, false, 'nicht die Karte eines anderen');
  // Karte weitergeben
  await act(p1.c, { type: 'card.move', id: drawn[1], to: { zone: 'hand', holder: 2 } });
  assert.equal(st.hands['2'].length, 1);
  // Anzahl ändern: weniger Exemplare zuerst aus dem Stapel
  const tpl = deck.cards[0];
  await act(dm.c, { type: 'deck.cardUpdate', deckId, cardId: tpl.id, card: { count: 1 } });
  const all = [...deck.pile, ...deck.discard, ...st.hands['1'], ...st.hands['2']].filter((c) => c.cardId === tpl.id);
  assert.ok(all.length >= 1 && all.length <= 2);
  // alles zurück und mischen
  await act(dm.c, { type: 'deck.reset', id: deckId });
  assert.equal(deck.pile.length, deck.cards.reduce((n, c) => n + c.count, 0));
  assert.equal(st.hands['2'].length, 0);
  // Stapel löschen räumt alles ab
  await act(dm.c, { type: 'card.draw', deckId, to: { zone: 'table', sceneId: sc.id, x: 0, y: 0, faceUp: true } });
  await act(dm.c, { type: 'deck.delete', id: deckId });
  assert.equal(st.cardTable.length, 0);
  p1.c.close(); p2.c.close(); dm.c.close();
});

test('Spezialwürfel: eigene Seiten, Summe nur bei Zahlen', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(3);
  const st = inst.getState();
  assert.equal((await act(dm.c, { type: 'die.create', die: { name: 'Kaputt', sides: ['nur eine'] } })).ok, false);
  const id = (await act(dm.c, { type: 'die.create', die: { name: 'Kampf', sides: ['Treffer', 'Ausweichen', 'Biss', '', 'Flucht'] } })).result.id;
  assert.deepEqual(st.customDice.find((d) => d.id === id).sides, ['Treffer', 'Ausweichen', 'Biss', 'Flucht']);
  const r = (await act(p.c, { type: 'dice.custom', dieId: id, count: 3 })).result.roll;
  assert.equal(r.faces.length, 3);
  assert.ok(r.faces.every((f) => ['Treffer', 'Ausweichen', 'Biss', 'Flucht'].includes(f)));
  assert.equal(r.total, null);
  assert.equal(r.expr, '3× Kampf');
  const n = (await act(dm.c, { type: 'die.create', die: { name: 'Fudge', sides: ['-1', '0', '+1'] } })).result.id;
  const r2 = (await act(dm.c, { type: 'dice.custom', dieId: n, count: 4 })).result.roll;
  assert.equal(typeof r2.total, 'number');
  assert.equal((await act(p.c, { type: 'die.delete', id })).ok, false);
  await act(dm.c, { type: 'die.delete', id });
  assert.equal(st.customDice.some((d) => d.id === id), false);
  p.c.close(); dm.c.close();
});

test('Bausteine: Charakter, NPCs und Karte exportieren und in ein anderes Spiel übernehmen', async () => {
  const AdmZip = require('adm-zip');
  const dm = await joinDM();
  const p = await joinPlayer(4);
  const st = inst.getState();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const up = async (folder) => (await fetch(`${base}/api/assets?name=x&w=1&h=1&folder=${folder}`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-session': dm.session }, body: png })).json();
  // Charakter mit Porträt
  const ch = st.characters.find((c) => c.seat === 4);
  const portrait = await up('characters');
  await act(dm.c, { type: 'character.update', id: ch.id, patch: { name: 'Borin', portraitAssetId: portrait.id } });
  ch.privateNotes = 'geheim';
  const r1 = await fetch(`${base}/api/part/character/${ch.id}?session=${p.res.session || p.res.claimToken}`);
  assert.equal(r1.status, 200, 'Spieler darf seinen Charakter speichern');
  const other = st.characters.find((c) => c.seat === 1);
  assert.equal((await fetch(`${base}/api/part/character/${other.id}?session=${p.res.session || p.res.claimToken}`)).status, 403);
  const charZip = Buffer.from(await r1.arrayBuffer());
  const z = new AdmZip(charZip);
  assert.equal(JSON.parse(z.readAsText('manifest.json')).type, 'character');
  assert.doesNotMatch(z.readAsText('data.json'), /geheim/, 'Tagebuch bleibt im Spiel');
  // NPCs
  const a = (await act(dm.c, { type: 'npc.create', name: 'Wolf' })).result.id;
  const b = (await act(dm.c, { type: 'npc.create', name: 'Bandit' })).result.id;
  const npcZip = Buffer.from(await (await fetch(`${base}/api/part/npcs?ids=${a},${b}&session=${dm.session}`)).arrayBuffer());
  // Karte
  const sc = st.scenes.find((x) => x.id === st.activeSceneId);
  const map = await up('maps');
  await act(dm.c, { type: 'scene.update', id: sc.id, patch: { background: { assetId: map.id }, grid: { ...sc.grid, size: 55, color: '#112233' } } });
  const mapRes = await fetch(`${base}/api/part/map/${sc.id}?session=${dm.session}`);
  assert.equal(mapRes.status, 200);
  const mapZip = Buffer.from(await mapRes.arrayBuffer());

  const imp = (zip, q) => fetch(`${base}/api/part/import?${q}&session=${dm.session}`, { method: 'POST', headers: { 'content-type': 'application/zip' }, body: zip }).then(async (r) => ({ status: r.status, body: await r.json() }));
  // falsche Art wird abgelehnt
  assert.equal((await imp(npcZip, 'expect=map')).status, 400);
  // Charakter auf Platz 2
  const nA = st.assets.length;
  const c2 = await imp(charZip, 'expect=character&seat=2');
  assert.equal(c2.status, 200, JSON.stringify(c2.body));
  const seat2 = st.characters.find((c) => c.seat === 2);
  assert.equal(seat2.name, 'Borin');
  assert.ok(seat2.portraitAssetId && seat2.portraitAssetId !== portrait.id, 'Bild mit neuer ID');
  assert.equal(st.assets.length, nA + 1);
  // NPCs kommen dazu, mit neuen IDs
  const n2 = await imp(npcZip, 'expect=npcs');
  assert.deepEqual(n2.body.names, ['Wolf', 'Bandit']);
  assert.ok(!n2.body.ids.includes(a));
  // Karte wird neue Szene mit Raster
  const m2 = await imp(mapZip, 'expect=map');
  const nsc = st.scenes.find((x) => x.id === m2.body.id);
  assert.equal(nsc.grid.size, 55);
  assert.equal(nsc.grid.color, '#112233');
  assert.ok(nsc.background.assetId !== map.id);
  // Ganzer Spielstand ist kein Baustein
  const full = Buffer.from(await (await fetch(`${base}/api/export?session=${dm.session}`)).arrayBuffer());
  assert.match((await imp(full, '')).body.error, /ganzer Spielstand/);
  assert.equal((await fetch(`${base}/api/part/npcs?ids=${a}&session=${p.res.claimToken}`)).status, 403);
  p.c.close(); dm.c.close();
});

test('Charakterbau und Homebrew: speichern, begrenzen, Rechte', async () => {
  const dm = await joinDM();
  const p = await joinPlayer(5);
  const st = inst.getState();
  const me = st.characters.find((c) => c.seat === 5);
  const build = { rules: 'srd52', classId: 'rogue', speciesId: 'elf', backgroundId: 'criminal', hpRolls: [5, 6], features: [{ ref: 'rogue-sneak-attack', source: 'class', level: 1 }], bad: () => 1, 'bö se': 1 };
  await act(p.c, { type: 'character.update', id: me.id, patch: { build, level: 3, spells: [{ name: 'Fire Bolt', ref: 'fire-bolt', level: 0 }] } });
  assert.equal(me.build.classId, 'rogue');
  assert.deepEqual(me.build.hpRolls, [5, 6]);
  assert.equal('bö se' in me.build, false, 'seltsame Schlüssel fallen weg');
  assert.deepEqual([me.spells[0].ref, me.spells[0].level], ['fire-bolt', 0]);
  assert.equal((await act(p.c, { type: 'character.update', id: me.id, patch: { build: { big: 'x'.repeat(6000), list: Array(300).fill('y'.repeat(500)) } } })).ok, false, 'zu groß');
  // Homebrew: nur der DM, Spieler sehen es
  assert.equal((await act(p.c, { type: 'homebrew.save', kind: 'species', item: { name: 'Kobold' } })).ok, false);
  const id = (await act(dm.c, { type: 'homebrew.save', kind: 'species', item: { name: ' Kobold ', size: 'Small', speed: 30, traits: [{ name: 'Rudeltaktik', text: 'Vorteil …' }] } })).result.id;
  assert.match(id, /^hb_/);
  await act(dm.c, { type: 'homebrew.save', kind: 'species', item: { id, name: 'Kobold', speed: 25 } });
  assert.equal(st.homebrew.species.length, 1);
  assert.equal(st.homebrew.species[0].speed, 25);
  assert.equal(require('../server/state').viewForPlayer(st, 5).homebrew.species[0].name, 'Kobold');
  assert.equal((await act(dm.c, { type: 'homebrew.save', kind: 'monster', item: { name: 'x' } })).ok, false);
  const imp = (await act(dm.c, { type: 'homebrew.import', pack: { feats: [{ id: 'hb_zaeh', name: 'Zäh', text: '+2 TP pro Stufe' }, { name: '' }], spells: [{ name: 'Funkenregen', level: 1, classes: ['wizard'] }] } })).result;
  assert.equal(imp.count, 2);
  assert.equal(st.homebrew.feats[0].id, 'hb_zaeh');
  await act(dm.c, { type: 'homebrew.delete', kind: 'species', id });
  assert.equal(st.homebrew.species.length, 0);
  p.c.close(); dm.c.close();
});
