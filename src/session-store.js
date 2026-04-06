import { v4 as uuidv4 } from 'uuid';
import fs from 'node:fs';
import path from 'node:path';

const STORE_PATH = path.join(process.cwd(), 'data', 'sessions.json');

// sessions[channelId] = { id: UUID, started: boolean }
let sessions = {};

export function loadSessions() {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8'));
      // Migrate old format (plain UUID strings) to new format
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string') {
          sessions[k] = { id: v, started: true }; // Assume already used
        } else {
          sessions[k] = v;
        }
      }
    }
  } catch {
    console.warn('[session-store] Failed to load sessions, starting fresh');
    sessions = {};
  }
}

function saveSessions() {
  const dir = path.dirname(STORE_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmp = STORE_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(sessions, null, 2));
  fs.renameSync(tmp, STORE_PATH);
}

/**
 * Get session info for a channel.
 * Returns { id, isNew } where isNew means this session hasn't been used yet.
 */
export function getSession(channelId) {
  if (!sessions[channelId]) {
    sessions[channelId] = { id: uuidv4(), started: false };
    saveSessions();
  }
  const isNew = !sessions[channelId].started;
  return { id: sessions[channelId].id, isNew };
}

/**
 * Mark a session as started (has been used at least once).
 */
export function markSessionStarted(channelId) {
  if (sessions[channelId]) {
    sessions[channelId].started = true;
    saveSessions();
  }
}

export function resetSession(channelId) {
  sessions[channelId] = { id: uuidv4(), started: false };
  saveSessions();
  return sessions[channelId].id;
}

export function getAllSessions() {
  return { ...sessions };
}
