import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// Where the list of channels with smart chat enabled is kept.
// On Railway the filesystem is ephemeral — see README to persist it with a volume.
const FILE = resolve(process.env.DATA_FILE || join(process.cwd(), "data", "enabled-channels.json"));

let channels = new Set();

function load() {
  try {
    const raw = JSON.parse(readFileSync(FILE, "utf8"));
    if (Array.isArray(raw)) channels = new Set(raw.filter((x) => typeof x === "string"));
  } catch {
    // no file yet — start empty
  }
}

function save() {
  try {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(FILE, JSON.stringify([...channels], null, 2));
  } catch (err) {
    console.error("store: could not persist enabled channels:", err.message);
  }
}

load();

export function enable(channelId) {
  channels.add(channelId);
  save();
}

export function disable(channelId) {
  channels.delete(channelId);
  save();
}

export function isEnabled(channelId) {
  return channels.has(channelId);
}

export function count() {
  return channels.size;
}
