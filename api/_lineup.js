// "Guess the lineup": hidden acts on the ticket page. People guess a name with their email; once staff reveal
// an act, one right guess is drawn and wins a free ticket, which is emailed to them.
// Stored in the kv table:
//   lineup/config.json            { on, title, text, rules, slots: [{ id, label, name, aliases, hint, revealed, img, winner }] }
//   lineup/img/<slotId>.json      { type, data }   the photo (base64), served only once the act is revealed
//   lineup/guess/<slotId>/<h>.json { name, email, guess, at }   one per email per act (h = hash of the email)
// The answer (name, aliases) and the photo of a hidden act never leave the server.
import crypto from "node:crypto";
import { readJson, save, remove, listAll } from "./_act1.js";

const CONFIG = "lineup/config.json";
const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
export const DEFAULTS = {
  on: false,
  title: "Who's in the dark?",
  text: "Every time a shadow steps out of the dark, one right guess walks into Act 1 free. The ticket comes by email.",
  slots: [1, 2, 3, 4, 5, 6].map(n => ({ id: "s" + n, label: "Shadow 0" + n, name: "", aliases: "", hint: "", revealed: false, img: false, winner: null })),
};

// The first version's wording. A lineup saved with these untouched gets the NOCTRA wording instead;
// anything staff typed themselves is kept.
const OLD_TITLE = "Guess the lineup";
const OLD_TEXT = "One winner every time a name is revealed. Winners get a free ticket by email. 18+ only.";
// Saved wording that still says "18+ only": the event has no age limit, so that part is dropped.
const AGE_NOTE = /\s*18\+ only\.?/gi;
export async function loadLineup() {
  const c = await readJson(CONFIG);
  if (!c) return JSON.parse(JSON.stringify(DEFAULTS));
  const out = { ...DEFAULTS, ...c, slots: Array.isArray(c.slots) ? c.slots : DEFAULTS.slots };
  if (out.title === OLD_TITLE) out.title = DEFAULTS.title;
  if (out.text === OLD_TEXT) out.text = DEFAULTS.text;
  if (typeof out.text === "string") out.text = out.text.replace(AGE_NOTE, "").trim();
  out.slots = out.slots.map(s => /^Act \d{2}$/.test(s.label || "") ? { ...s, label: "Shadow " + s.label.slice(4) } : s);
  return out;
}
const saveConfig = c => save(CONFIG, c, true);

// What the public page may see.
export function publicLineup(c) {
  return {
    on: !!c.on, title: c.title, text: c.text,
    slots: c.slots.map(s => ({
      id: s.id, label: s.label, revealed: !!s.revealed, hint: s.hint || "",
      name: s.revealed ? s.name : "", img: !!(s.revealed && s.img),
      v: s.revealed && s.img ? s.imgV || 1 : undefined,
      winner: s.revealed && s.winner ? s.winner.short : "",
      revealedAt: s.revealed ? s.revealedAt || null : null,
    })),
  };
}

// Staff edits: titles, the acts and their answers. Photos and winners are kept from what's stored.
export async function saveLineup(b) {
  const old = await loadLineup(), byId = Object.fromEntries(old.slots.map(s => [s.id, s]));
  const slots = (Array.isArray(b.slots) ? b.slots : []).slice(0, 24).map((s, i) => {
    const id = /^s[a-z0-9]{1,12}$/.test(String(s.id || "")) ? s.id : "s" + crypto.randomBytes(4).toString("hex");
    const prev = byId[id] || {};
    return { id, label: clean(s.label, 30) || "Shadow " + String(i + 1).padStart(2, "0"), name: clean(s.name, 60), aliases: clean(s.aliases, 200), hint: clean(s.hint, 80),
      revealed: !!s.revealed, img: !!prev.img, imgV: prev.imgV, winner: prev.winner || null,
      // When the act came out of the dark: dates the post on the main site and puts the newest first.
      revealedAt: s.revealed ? (prev.revealed ? prev.revealedAt || null : new Date().toISOString()) : null };
  });
  for (const s of slots) if (s.revealed && !s.name) return { error: `${s.label} is out of the dark but has no name. Add the artist name first.` };
  const next = { on: !!b.on, title: clean(b.title, 60) || DEFAULTS.title, text: clean(b.text, 240), slots };
  await saveConfig(next);
  // Photos of acts that were removed.
  for (const s of old.slots) if (!slots.some(x => x.id === s.id)) { await remove(`lineup/img/${s.id}.json`).catch(() => {}); }
  return { ok: true, lineup: next };
}

// A photo for an act, sent by the admin page already shrunk to a JPEG data URL.
export async function saveImage(slotId, dataUrl) {
  const c = await loadLineup(), s = c.slots.find(x => x.id === slotId);
  if (!s) return { error: "Save the act first, then add its photo." };
  if (dataUrl === "") { await remove(`lineup/img/${slotId}.json`).catch(() => {}); s.img = false; await saveConfig(c); return { ok: true, lineup: c }; }
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
  if (!m) return { error: "That isn't a JPEG, PNG or WebP picture." };
  if (m[2].length > 700000) return { error: "That photo is too big. Try a smaller one." };
  await save(`lineup/img/${slotId}.json`, { type: m[1], data: m[2] }, true);
  s.img = true; s.imgV = (s.imgV || 0) + 1;
  await saveConfig(c);
  return { ok: true, lineup: c };
}
// The photo, only for a revealed act (a hidden act's photo would give the answer away). staff = admin preview.
export async function readImage(slotId, staff = false) {
  const c = await loadLineup(), s = c.slots.find(x => x.id === slotId);
  if (!s || !s.img || (!s.revealed && !staff)) return null;
  return readJson(`lineup/img/${slotId}.json`);
}

// ---------- guesses ----------
const norm = s => String(s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/^(dj|mc)\s+/, "").replace(/[^a-z0-9]/g, "");
export function isRight(slot, guess) {
  const g = norm(guess);
  if (!g || !slot.name) return false;
  return [slot.name, ...String(slot.aliases || "").split(",")].map(norm).filter(Boolean).includes(g);
}
const keyOf = email => crypto.createHash("sha256").update(String(email).toLowerCase()).digest("hex").slice(0, 32);

// One guess per email per act; guessing again before the reveal changes it.
export async function addGuess({ slot: slotId, name, email, guess }) {
  const c = await loadLineup();
  if (!c.on) return { error: "The lineup game isn't open right now." };
  const s = c.slots.find(x => x.id === slotId);
  if (!s) return { error: "That act isn't in the lineup." };
  if (s.revealed) return { error: `${s.label} is already out of the dark. Guessing is closed for this one.` };
  name = clean(name, 60); email = clean(email, 120).toLowerCase(); guess = clean(guess, 60);
  if (name.length < 2) return { error: "Enter your name." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email. That's where we send a free ticket if you win." };
  if (guess.length < 2) return { error: "Type the artist you think it is." };
  const path = `lineup/guess/${s.id}/${keyOf(email)}.json`, before = await readJson(path);
  await save(path, { name, email, guess, at: new Date().toISOString() }, true);
  return { ok: true, label: s.label, email, changed: !!before };
}

export async function listGuesses(slotId) {
  const c = await loadLineup(), s = c.slots.find(x => x.id === slotId);
  if (!s) return null;
  const rows = (await listAll(`lineup/guess/${s.id}/`, true)).map(x => x.data).filter(Boolean)
    .map(g => ({ ...g, right: isRight(s, g.guess) })).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return { slot: s, rows };
}
// How many guesses each act has, and how many are right (for the admin list).
export async function guessCounts(c) {
  const all = await listAll("lineup/guess/", true), out = {};
  for (const s of c.slots) out[s.id] = { total: 0, right: 0 };
  for (const x of all) {
    const id = x.pathname.split("/")[2], s = c.slots.find(y => y.id === id);
    if (!s || !x.data) continue;
    out[id].total++; if (isRight(s, x.data.guess)) out[id].right++;
  }
  return out;
}

// Picks a random right guess for a revealed act. Someone who already won another act is skipped.
export async function pickWinner(slotId) {
  const c = await loadLineup(), s = c.slots.find(x => x.id === slotId);
  if (!s) return { error: "That act isn't in the lineup." };
  if (!s.revealed) return { error: "Reveal the act first, then draw." };
  if (s.winner) return { error: `${s.label} already has a winner: ${s.winner.name}.` };
  const won = new Set(c.slots.filter(x => x.winner).map(x => x.winner.email));
  const pool = (await listGuesses(slotId)).rows.filter(g => g.right && !won.has(g.email));
  if (!pool.length) return { error: "Nobody guessed this one right (or every right guesser has already won)." };
  const g = pool[crypto.randomInt(pool.length)];
  return { ok: true, slot: s, winner: g, pool: pool.length };
}
export async function setWinner(slotId, w) {
  const c = await loadLineup(), s = c.slots.find(x => x.id === slotId);
  if (!s) return;
  const parts = String((w && w.name) || "").split(" ");
  s.winner = w ? { name: w.name, email: w.email, ref: w.ref || "", at: new Date().toISOString(), short: parts[0] + (parts[1] ? " " + parts[1][0] + "." : "") } : null;
  await saveConfig(c);
  return c;
}
