require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const { Pool } = require('pg');
const {
  normalizeInstagramHandle,
  isValidInstagramHandle,
  getInstagramStatus,
  sendDareDM,
  sendDareCompletedDM,
  sendDareRedoDM,
  sendDareSubmittedAckDM,
  sendAlternateDareRequestMaDM,
  sendAlternateDareChildAckDM,
  sendAlternateDareLimitReachedDM,
  sendAlternateDareAlreadyPendingDM,
  sendWelcomeAndRulesDM,
  formatMaDareReminderDM,
  formatChildDareReminderDM,
  isAlternateDareRequestDMText,
  isDareCompletedDMText,
  fetchIncomingInstagramDMs,
  sendBulkReminderDMs,
  onboardParticipantsOnDraw
} = require('./services/instagram');

const JWT_SECRET = process.env.JWT_SECRET || 'chrismaverse_secret_key_2026_festive';
const PORT = process.env.PORT || 3000;
const rawCooldownEnv = (process.env.DARE_COOLDOWN_HOURS || '').trim();
const parsedCooldownHours = rawCooldownEnv === '' ? NaN : Number(rawCooldownEnv);
const DARE_COOLDOWN_HOURS =
  Number.isFinite(parsedCooldownHours) && parsedCooldownHours >= 0 ? parsedCooldownHours : 24;
const DARE_COOLDOWN_MS = DARE_COOLDOWN_HOURS * 60 * 60 * 1000;
const MAX_ALTERNATE_DARES = 3;

const rawAutoReminderEnv = (process.env.AUTO_DARE_REMINDERS_ENABLED || 'true').trim().toLowerCase();
const AUTO_DARE_REMINDERS_ENABLED = !['false', '0', 'no', 'off'].includes(rawAutoReminderEnv);
const DARE_REMINDER_TIMEZONE = (() => {
  const tz = (process.env.DARE_REMINDER_TIMEZONE || process.env.TZ || 'Asia/Kolkata').trim();
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return 'UTC';
  }
})();
function parseReminderSlots(rawTimes, legacyHour, legacyMinute) {
  const defaultSlots = [
    { hour: 16, minute: 0, slotKey: '16:00', totalMinutes: 16 * 60 },
    { hour: 22, minute: 0, slotKey: '22:00', totalMinutes: 22 * 60 }
  ];
  const raw = String(rawTimes || '').trim();
  const parsed = [];
  const seen = new Set();

  if (raw) {
    for (const token of raw.split(',')) {
      const m = token.trim().match(/^(\d{1,2})(?::(\d{2}))?$/);
      if (!m) continue;
      const hour = Number(m[1]);
      const minute = m[2] !== undefined ? Number(m[2]) : 0;
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
      if (!Number.isInteger(minute) || minute < 0 || minute > 59) continue;
      const slotKey = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      if (seen.has(slotKey)) continue;
      seen.add(slotKey);
      parsed.push({ hour, minute, slotKey, totalMinutes: hour * 60 + minute });
    }
  } else if (String(legacyHour || '').trim() !== '') {
    const hour = Number(String(legacyHour).trim());
    const minute = String(legacyMinute || '').trim() !== '' ? Number(String(legacyMinute).trim()) : 0;
    if (
      Number.isInteger(hour) &&
      hour >= 0 &&
      hour <= 23 &&
      Number.isInteger(minute) &&
      minute >= 0 &&
      minute <= 59
    ) {
      const slotKey = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      parsed.push({ hour, minute, slotKey, totalMinutes: hour * 60 + minute });
    }
  }

  const slots = parsed.length > 0 ? parsed : defaultSlots;
  return slots.sort((a, b) => a.totalMinutes - b.totalMinutes);
}

const DARE_REMINDER_SLOTS = parseReminderSlots(
  process.env.DARE_REMINDER_TIMES,
  process.env.DARE_REMINDER_HOUR,
  process.env.DARE_REMINDER_MINUTE
);
const REMINDER_CHECK_INTERVAL_MS = 60 * 1000;
const AUTO_REMINDER_GRACE_MS = 60 * 60 * 1000; // Wait 1h after chits are drawn before auto-nagging
const MANUAL_REMINDER_COOLDOWN_MS = 60 * 1000;

const rawAutoIgPollEnv = (process.env.AUTO_IG_DM_POLL_ENABLED || 'true').trim().toLowerCase();
const AUTO_IG_DM_POLL_ENABLED = !['false', '0', 'no', 'off'].includes(rawAutoIgPollEnv);
const parsedIgPollSecs = Number((process.env.IG_DM_POLL_INTERVAL_SECONDS || '').trim());
const IG_DM_POLL_INTERVAL_MS =
  Number.isFinite(parsedIgPollSecs) && parsedIgPollSecs >= 15
    ? parsedIgPollSecs * 1000
    : 60 * 1000;
const MANUAL_IG_REPLY_SYNC_COOLDOWN_MS = 10 * 1000;

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Lightweight keep-alive & health check endpoints
app.get(['/ping', '/health', '/api/ping'], (req, res) => {
  res.status(200).json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: Date.now(),
    dbConfigured: Boolean(pgPool),
    dbHealthy: Boolean(pgPool && dbHealthy)
  });
});

// Persistence setup (PostgreSQL when DATABASE_URL is set, plus local JSON fallback)
const DATA_DIR = path.join(__dirname, 'data');
const ROOMS_FILE = path.join(DATA_DIR, 'rooms.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const databaseUrl = (process.env.DATABASE_URL || '').trim();
const isLocalDb = databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1');
const pgPool = databaseUrl
  ? new Pool({
      connectionString: databaseUrl,
      ssl: isLocalDb ? false : { rejectUnauthorized: false }
    })
  : null;

let dbHealthy = false;
let dbLastError = null;
let dbTableEnsured = false;

if (pgPool) {
  pgPool.on('error', (err) => {
    dbHealthy = false;
    dbLastError = err.message;
    console.error('PostgreSQL pool error:', err.message);
  });
}

// Map<roomCode, RoomObject>
const rooms = new Map();

async function ensurePostgresTable() {
  if (!pgPool || dbTableEnsured) return;
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS chrismaverse_rooms (
      code TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  dbTableEnsured = true;
}

function loadRoomsFromJsonFile() {
  try {
    if (fs.existsSync(ROOMS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf-8'));
      if (Array.isArray(raw)) {
        raw.forEach((r) => {
          if (r && r.code) rooms.set(r.code, r);
        });
      }
    }
  } catch (err) {
    console.error('Error loading rooms from JSON:', err);
  }
}

async function initStorage() {
  if (pgPool) {
    try {
      await ensurePostgresTable();
      const { rows } = await pgPool.query('SELECT code, data FROM chrismaverse_rooms');
      rows.forEach((row) => {
        if (row && row.code && row.data) {
          rooms.set(row.code, row.data);
        }
      });
      dbHealthy = true;
      dbLastError = null;
      console.log(`🗄️ Loaded ${rooms.size} room(s) from PostgreSQL`);
      return;
    } catch (err) {
      dbHealthy = false;
      dbLastError = err.message;
      console.error('PostgreSQL init error, falling back to JSON file:', err.message);
    }
  }

  loadRoomsFromJsonFile();
}

let saveTimer = null;
let saveQueue = Promise.resolve();
const dirtyRoomCodes = new Set();
let dirtyAllRooms = false;

function enqueuePersist() {
  const targets = dirtyAllRooms
    ? Array.from(rooms.values())
    : Array.from(dirtyRoomCodes)
        .map((code) => rooms.get(code))
        .filter(Boolean);

  dirtyRoomCodes.clear();
  dirtyAllRooms = false;

  saveQueue = saveQueue
    .then(async () => {
      try {
        const arr = Array.from(rooms.values());
        const tmpFile = ROOMS_FILE + '.tmp';
        fs.writeFileSync(tmpFile, JSON.stringify(arr, null, 2));
        fs.renameSync(tmpFile, ROOMS_FILE);
      } catch (err) {
        console.error('Error saving rooms to JSON file:', err.message);
      }

      if (pgPool && targets.length > 0) {
        try {
          await ensurePostgresTable();
          for (const r of targets) {
            await pgPool.query(
              `INSERT INTO chrismaverse_rooms (code, data, updated_at)
               VALUES ($1, $2::jsonb, NOW())
               ON CONFLICT (code) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
              [r.code, JSON.stringify(r)]
            );
          }
          dbHealthy = true;
          dbLastError = null;
        } catch (err) {
          dbHealthy = false;
          dbLastError = err.message;
          console.error('Error saving rooms to PostgreSQL:', err.message);
        }
      }
    })
    .catch((err) => {
      console.error('Unexpected persistence error:', err);
    });

  return saveQueue;
}

function saveRooms(immediate = false, roomCode = null) {
  if (roomCode) {
    dirtyRoomCodes.add(roomCode);
  } else {
    dirtyAllRooms = true;
  }

  if (immediate) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    return enqueuePersist();
  }

  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    enqueuePersist();
  }, 150);
  return saveQueue;
}

// Track online sockets: Map<socketId, { roomCode, playerId }>
const socketSessions = new Map();
// Track playerId -> Set<socketId>
const onlinePlayersByRoom = new Map();

function getOnlinePlayerSet(roomCode) {
  if (!onlinePlayersByRoom.has(roomCode)) {
    onlinePlayersByRoom.set(roomCode, new Set());
  }
  return onlinePlayersByRoom.get(roomCode);
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'XMAS-';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function sanitizeRoomCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 20);
}

function createToken(roomCode, player) {
  return jwt.sign(
    {
      roomCode,
      playerId: player.id,
      name: player.name
    },
    JWT_SECRET,
    { expiresIn: '30d' }
  );
}

function getMaOf(room, childId) {
  for (const [maId, cId] of Object.entries(room.assignments || {})) {
    if (cId === childId) return maId;
  }
  return null;
}

function findPlayer(room, playerId) {
  return room.players.find((p) => p.id === playerId) || null;
}

function getNameStartLetter(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return '';
  const match = trimmed.match(/\p{L}/u);
  return (match ? match[0] : trimmed.charAt(0)).toLowerCase();
}

function shuffleArrayInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Build a single Hamiltonian cycle of Chris Ma -> Chris Child assignments
 * (no self-assignments, no 2-person mutual loops) while ensuring participants
 * with the same starting letter in their name are not paired together whenever
 * mathematically possible (each starting-letter group has size <= floor(n/2)).
 */
function buildShuffledAssignments(players) {
  const n = players.length;
  const letterById = new Map();
  const baseCounts = new Map();

  for (const p of players) {
    const letter = getNameStartLetter(p.name);
    letterById.set(p.id, letter);
    baseCounts.set(letter, (baseCounts.get(letter) || 0) + 1);
  }

  let maxGroupSize = 0;
  for (const count of baseCounts.values()) {
    if (count > maxGroupSize) maxGroupSize = count;
  }

  const canAvoidAllCollisions = maxGroupSize <= Math.floor(n / 2);

  if (canAvoidAllCollisions) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const pool = shuffleArrayInPlace([...players]);
      const start = pool[0];
      const startLetter = letterById.get(start.id);
      const remaining = pool.slice(1);
      const remCounts = new Map(baseCounts);
      remCounts.set(startLetter, (remCounts.get(startLetter) || 1) - 1);

      const used = new Set([start.id]);
      const path = [start];
      let steps = 0;
      const MAX_STEPS = 25000;

      const isStateFeasible = (currLetter, remTotal) => {
        for (const [letter, cnt] of remCounts.entries()) {
          if (cnt <= 0) continue;
          const otherCount = remTotal - cnt;
          const blockedEnds = (currLetter === letter ? 1 : 0) + (startLetter === letter ? 1 : 0);
          if (cnt > otherCount + 1 - blockedEnds) {
            return false;
          }
        }
        return true;
      };

      const backtrack = () => {
        if (steps++ > MAX_STEPS) return false;
        const curr = path[path.length - 1];
        const currLetter = letterById.get(curr.id);
        const remTotal = n - path.length;

        if (remTotal === 0) {
          return currLetter !== startLetter;
        }

        if (!isStateFeasible(currLetter, remTotal)) {
          return false;
        }

        const candidates = [];
        for (const p of remaining) {
          if (used.has(p.id)) continue;
          const l = letterById.get(p.id);
          if (l === currLetter) continue;
          candidates.push(p);
        }

        // Order by remaining frequency (highest first) with random tie-breaking
        shuffleArrayInPlace(candidates);
        candidates.sort((a, b) => {
          const ca = remCounts.get(letterById.get(a.id)) || 0;
          const cb = remCounts.get(letterById.get(b.id)) || 0;
          return cb - ca;
        });

        for (const cand of candidates) {
          const candLetter = letterById.get(cand.id);
          used.add(cand.id);
          remCounts.set(candLetter, (remCounts.get(candLetter) || 1) - 1);
          path.push(cand);

          if (backtrack()) return true;

          path.pop();
          remCounts.set(candLetter, (remCounts.get(candLetter) || 0) + 1);
          used.delete(cand.id);
        }
        return false;
      };

      if (backtrack()) {
        const assignments = {};
        for (let i = 0; i < path.length; i++) {
          assignments[path[i].id] = path[(i + 1) % path.length].id;
        }
        return { assignments, collisions: 0 };
      }
    }
  }

  // Fallback when one starting letter exceeds floor(n / 2): build a cycle minimizing same-letter pairs
  const pool = shuffleArrayInPlace([...players]);
  const remCounts = new Map(baseCounts);
  // Start with the largest letter group so remaining non-majority letters can separate as many as possible
  pool.sort((a, b) => (remCounts.get(letterById.get(b.id)) || 0) - (remCounts.get(letterById.get(a.id)) || 0));
  const start = pool[0];
  const startLetter = letterById.get(start.id);
  const used = new Set([start.id]);
  remCounts.set(startLetter, (remCounts.get(startLetter) || 1) - 1);
  const path = [start];

  while (path.length < n) {
    const currLetter = letterById.get(path[path.length - 1].id);
    const unused = shuffleArrayInPlace(pool.filter((p) => !used.has(p.id)));
    const nonMatching = unused.filter((p) => letterById.get(p.id) !== currLetter);
    const candidates = nonMatching.length > 0 ? nonMatching : unused;
    candidates.sort((a, b) => {
      const ca = remCounts.get(letterById.get(a.id)) || 0;
      const cb = remCounts.get(letterById.get(b.id)) || 0;
      if (cb !== ca) return cb - ca;
      // Prefer keeping a non-startLetter player for the final link if tied
      if (path.length === n - 1) {
        const aOk = letterById.get(a.id) !== startLetter ? 1 : 0;
        const bOk = letterById.get(b.id) !== startLetter ? 1 : 0;
        return bOk - aOk;
      }
      return 0;
    });
    const pick = candidates[0];
    const pickLetter = letterById.get(pick.id);
    used.add(pick.id);
    remCounts.set(pickLetter, (remCounts.get(pickLetter) || 1) - 1);
    path.push(pick);
  }

  const assignments = {};
  let collisions = 0;
  for (let i = 0; i < path.length; i++) {
    const ma = path[i];
    const child = path[(i + 1) % path.length];
    assignments[ma.id] = child.id;
    if (letterById.get(ma.id) === letterById.get(child.id)) {
      collisions += 1;
    }
  }
  return { assignments, collisions };
}

function getValidManualTargets(room, pickerId) {
  const assignments = room.assignments || {};
  const claimedIds = new Set(Object.values(assignments));
  const candidates = room.players.filter((p) => p.id !== pickerId && !claimedIds.has(p.id));
  const remainingOtherPickers = room.players.filter((p) => p.id !== pickerId && !assignments[p.id]);

  // If exactly 1 other picker remains and they are unclaimed, picking anyone else would trap them with themselves
  if (remainingOtherPickers.length === 1) {
    const lastPicker = remainingOtherPickers[0];
    if (!claimedIds.has(lastPicker.id) && candidates.some((c) => c.id === lastPicker.id)) {
      return [lastPicker];
    }
  }
  return candidates;
}

function getTimePartsInTimezone(dateInput = Date.now(), timeZone = DARE_REMINDER_TIMEZONE) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
  const parts = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }
  const hourNum = Number(parts.hour);
  const minuteNum = Number(parts.minute);
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number.isFinite(hourNum) ? hourNum % 24 : 0,
    minute: Number.isFinite(minuteNum) ? minuteNum : 0
  };
}

function getDateKeyInTimezone(dateInput, timeZone = DARE_REMINDER_TIMEZONE) {
  const ms = dateInput instanceof Date ? dateInput.getTime() : new Date(dateInput).getTime();
  if (!Number.isFinite(ms)) return '';
  return getTimePartsInTimezone(ms, timeZone).dateKey;
}

function formatSlot12h({ hour, minute }) {
  const period = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const mm = String(minute).padStart(2, '0');
  return `${h12}:${mm} ${period}`;
}

function formatReminderTimeLabel() {
  const labels = DARE_REMINDER_SLOTS.map(formatSlot12h);
  return `${labels.join(' & ')} (${DARE_REMINDER_TIMEZONE})`;
}

function getDareCooldownInfo(room, maId, nowMs = Date.now()) {
  const pendingAlternateCount = (room.tasks || []).filter(
    (t) => t.maId === maId && t.status === 'alternate_requested'
  ).length;

  if (!maId || DARE_COOLDOWN_MS <= 0) {
    return {
      onCooldown: false,
      cooldownMs: DARE_COOLDOWN_MS,
      lastDareAt: null,
      nextDareAt: null,
      remainingMs: 0,
      pendingAlternateCount,
      hasPendingAlternateRequest: pendingAlternateCount > 0
    };
  }
  let latestMs = 0;
  for (const t of room.tasks || []) {
    if (t.maId !== maId) continue;
    const anchorIso = t.cooldownBaseAt || t.createdAt;
    if (!anchorIso) continue;
    const ms = new Date(anchorIso).getTime();
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
    }
  }
  if (!latestMs) {
    return {
      onCooldown: false,
      cooldownMs: DARE_COOLDOWN_MS,
      lastDareAt: null,
      nextDareAt: null,
      remainingMs: 0,
      pendingAlternateCount,
      hasPendingAlternateRequest: pendingAlternateCount > 0
    };
  }
  const nextDareMs = latestMs + DARE_COOLDOWN_MS;
  const remainingMs = Math.max(0, nextDareMs - nowMs);
  return {
    onCooldown: remainingMs > 0,
    cooldownMs: DARE_COOLDOWN_MS,
    lastDareAt: new Date(latestMs).toISOString(),
    nextDareAt: new Date(nextDareMs).toISOString(),
    remainingMs,
    pendingAlternateCount,
    hasPendingAlternateRequest: pendingAlternateCount > 0
  };
}

function getPendingDareReminders(room, nowMs = Date.now(), timeZone = DARE_REMINDER_TIMEZONE) {
  if (!room || room.phase !== 'playing') {
    return { maReminders: [], childReminders: [] };
  }

  const todayKey = getTimePartsInTimezone(nowMs, timeZone).dateKey;
  const maReminders = [];
  const childReminders = [];

  for (const player of room.players || []) {
    if (!player || player.isBot) continue;

    // 1. Check if this player (as a Chris Ma) still needs to send today's dare
    const childId = room.assignments ? room.assignments[player.id] : null;
    const child = childId ? findPlayer(room, childId) : null;
    if (child) {
      let needsToSendDare = false;
      if (DARE_COOLDOWN_MS > 0) {
        needsToSendDare = !getDareCooldownInfo(room, player.id, nowMs).onCooldown;
      } else {
        const sentToday = (room.tasks || []).some(
          (t) => t.maId === player.id && getDateKeyInTimezone(t.createdAt, timeZone) === todayKey
        );
        needsToSendDare = !sentToday;
      }

      if (needsToSendDare) {
        maReminders.push({ ma: player, child });
      }
    }

    // 2. Check if this player (as a Chris Child) has uncompleted today's daily dare(s)
    const pendingDares = (room.tasks || [])
      .filter((t) => {
        if (t.childId !== player.id || t.status !== 'pending' || !t.createdAt) return false;
        const createdMs = new Date(t.createdAt).getTime();
        if (!Number.isFinite(createdMs)) return false;
        const isToday = getDateKeyInTimezone(createdMs, timeZone) === todayKey;
        const withinActiveCycle = DARE_COOLDOWN_MS > 0 && nowMs - createdMs >= 0 && nowMs - createdMs < DARE_COOLDOWN_MS;
        return isToday || withinActiveCycle;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    if (pendingDares.length > 0) {
      childReminders.push({ child: player, pendingDares });
    }
  }

  return { maReminders, childReminders };
}

function formatRemainingDuration(ms) {
  const totalSecs = Math.max(0, Math.ceil(ms / 1000));
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

// Build strictly privacy-safe state for a specific player
function buildClientState(room, viewerId) {
  const onlineSet = getOnlinePlayerSet(room.code);
  const viewer = findPlayer(room, viewerId);

  const publicPlayers = room.players.map((p) => ({
    id: p.id,
    name: p.name,
    avatar: p.avatar,
    instagramHandle: p.instagramHandle || '',
    isHost: p.id === room.hostId,
    isBot: !!p.isBot,
    online: p.isBot ? true : onlineSet.has(p.id),
    xp: p.xp || 0,
    daresCompleted: p.daresCompleted || 0,
    daresAssigned: p.daresAssigned || 0,
    hasPeeked: !!p.hasPeeked,
    hasGuessed: !!(room.guesses && room.guesses[p.id]),
    wishlist: p.wishlist || {
      favoriteColor: '',
      favoriteSnack: '',
      hobbies: '',
      avoid: ''
    }
  }));

  const myChildId = room.assignments ? room.assignments[viewerId] : null;
  const myChildPlayer = myChildId ? findPlayer(room, myChildId) : null;
  const myMaId = room.phase !== 'lobby' ? getMaOf(room, viewerId) : null;

  // Dares I assigned to my Chris Child
  const tasksForMyChild = (room.tasks || [])
    .filter((t) => t.maId === viewerId)
    .map((t) => ({ ...t }));

  // Dares assigned to ME by my Secret Chris Ma (strip maId!)
  const tasksFromMyMa = (room.tasks || [])
    .filter((t) => t.childId === viewerId)
    .map((t) => ({
      id: t.id,
      childId: t.childId,
      title: t.title,
      dayLabel: t.dayLabel,
      xpReward: t.xpReward,
      status: t.status,
      proofNote: t.proofNote || '',
      maFeedback: t.maFeedback || '',
      isAlternate: !!t.isAlternate,
      alternateRequestedAt: t.alternateRequestedAt || null,
      alternateRequestedVia: t.alternateRequestedVia || '',
      replacedAt: t.replacedAt || null,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt
    }));

  // Thread where viewer is the Chris Ma (keyed by myChildId)
  const maToChildThread = myChildId && room.secretThreads && room.secretThreads[myChildId]
    ? room.secretThreads[myChildId].map((m) => ({
        id: m.id,
        fromRole: m.fromRole,
        senderLabel: m.fromRole === 'ma' ? 'You (as Chris Ma)' : (myChildPlayer ? myChildPlayer.name : 'Chris Child'),
        text: m.text,
        timestamp: m.timestamp
      }))
    : [];

  // Thread where viewer is the Chris Child (keyed by viewerId) — NEVER reveal Chris Ma identity!
  const childToMaThread = room.secretThreads && room.secretThreads[viewerId]
    ? room.secretThreads[viewerId].map((m) => ({
        id: m.id,
        fromRole: m.fromRole,
        senderLabel: m.fromRole === 'ma' ? 'Your Secret Chris Ma 🎭' : 'You',
        text: m.text,
        timestamp: m.timestamp
      }))
    : [];

  let revealData = null;
  if (room.phase === 'revealed') {
    const chain = room.players
      .map((ma) => {
        const cId = room.assignments[ma.id];
        const child = findPlayer(room, cId);
        const childGuessId = room.guesses ? room.guesses[cId] : null;
        const guessedPlayer = childGuessId ? findPlayer(room, childGuessId) : null;
        const guessedRight = childGuessId === ma.id;
        return {
          ma: { id: ma.id, name: ma.name, avatar: ma.avatar },
          child: child ? { id: child.id, name: child.name, avatar: child.avatar } : null,
          childGuess: guessedPlayer ? { id: guessedPlayer.id, name: guessedPlayer.name, avatar: guessedPlayer.avatar } : null,
          guessedRight
        };
      })
      .filter((x) => x.child);

    revealData = {
      chain,
      awards: room.awards || [],
      revealedAt: room.revealedAt
    };
  }

  const unclaimedChildren =
    room.phase === 'playing' && room.pickMode === 'manual' && !myChildId
      ? getValidManualTargets(room, viewerId).map((p) => ({
          id: p.id,
          name: p.name,
          avatar: p.avatar,
          instagramHandle: p.instagramHandle || ''
        }))
      : [];

  return {
    code: room.code,
    name: room.name,
    budget: room.budget || 'Fun & Thoughtful',
    roundNumber: room.roundNumber || 1,
    phase: room.phase,
    pickMode: room.pickMode || 'random',
    seasonStartedAt: room.seasonStartedAt || null,
    persistentDb: Boolean(pgPool && dbHealthy),
    dbConfigured: Boolean(pgPool),
    dbError: dbHealthy ? null : dbLastError,
    hostId: room.hostId,
    isDemoRoom: !!room.isDemoRoom,
    unclaimedChildren,
    me: viewer
      ? {
          id: viewer.id,
          name: viewer.name,
          avatar: viewer.avatar,
          instagramHandle: viewer.instagramHandle || '',
          isHost: viewer.id === room.hostId,
          xp: viewer.xp || 0,
          hasPeeked: !!viewer.hasPeeked,
          alternateDaresUsed: viewer.alternateDaresUsed || 0,
          maxAlternateDares: MAX_ALTERNATE_DARES,
          alternateDaresRemaining: Math.max(0, MAX_ALTERNATE_DARES - (viewer.alternateDaresUsed || 0)),
          wishlist: viewer.wishlist || {
            favoriteColor: '',
            favoriteSnack: '',
            hobbies: '',
            avoid: ''
          },
          myGuessId: room.guesses ? room.guesses[viewer.id] || null : null
        }
      : null,
    myChrisChild: myChildPlayer
      ? {
          id: myChildPlayer.id,
          name: myChildPlayer.name,
          avatar: myChildPlayer.avatar,
          instagramHandle: myChildPlayer.instagramHandle || '',
          isBot: !!myChildPlayer.isBot,
          alternateDaresUsed: myChildPlayer.alternateDaresUsed || 0,
          maxAlternateDares: MAX_ALTERNATE_DARES,
          alternateDaresRemaining: Math.max(0, MAX_ALTERNATE_DARES - (myChildPlayer.alternateDaresUsed || 0)),
          wishlist: myChildPlayer.wishlist || {}
        }
      : null,
    instagramStatus: getInstagramStatus(),
    dareCooldownHours: DARE_COOLDOWN_HOURS,
    dareCooldown: viewer ? getDareCooldownInfo(room, viewerId) : null,
    reminderSummary:
      room.phase === 'playing'
        ? (() => {
            const { maReminders, childReminders } = getPendingDareReminders(room);
            return {
              pendingMaCount: maReminders.length,
              pendingChildCount: childReminders.length,
              autoReminderEnabled: AUTO_DARE_REMINDERS_ENABLED,
              reminderTimeLabel: formatReminderTimeLabel(),
              lastReminderRunAt: room.lastReminderRunAt || null,
              lastReminderSummary: room.lastReminderSummary || null
            };
          })()
        : null,
    hostVerificationQueue:
      room.phase === 'playing' && viewer && viewer.id === room.hostId
        ? (() => {
            // Strictly strip maId so Host never learns who any player's Chris Ma is!
            const toHostItem = (t) => {
              const child = findPlayer(room, t.childId);
              return {
                id: t.id,
                childId: t.childId,
                childName: child ? child.name : 'Chris Child',
                childAvatar: child ? child.avatar : '🎁',
                childInstagramHandle: child ? child.instagramHandle || '' : '',
                childIsBot: child ? !!child.isBot : false,
                title: t.title,
                dayLabel: t.dayLabel,
                xpReward: t.xpReward,
                status: t.status,
                submittedVia: t.submittedVia || 'web',
                proofNote: t.proofNote || '',
                maFeedback: t.maFeedback || '',
                completionIgStatus: t.completionIgStatus || '',
                completionIgTargetHandle: t.completionIgTargetHandle || '',
                completionIgDetail: t.completionIgDetail || '',
                redoIgStatus: t.redoIgStatus || '',
                redoIgTargetHandle: t.redoIgTargetHandle || '',
                redoIgDetail: t.redoIgDetail || '',
                redoRequestedAt: t.redoRequestedAt || null,
                verifiedByHost: !!t.verifiedByHost,
                verifiedAt: t.verifiedAt || null,
                createdAt: t.createdAt,
                updatedAt: t.updatedAt
              };
            };
            const pending = (room.tasks || [])
              .filter((t) => t.status === 'submitted')
              .sort((a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime())
              .map(toHostItem);
            const recentlyVerified = (room.tasks || [])
              .filter((t) => t.status === 'approved' && t.verifiedByHost)
              .sort((a, b) => new Date(b.verifiedAt || b.updatedAt).getTime() - new Date(a.verifiedAt || a.updatedAt).getTime())
              .slice(0, 25)
              .map(toHostItem);
            const recentlyRedo = (room.tasks || [])
              .filter((t) => t.status === 'pending' && t.redoRequestedAt)
              .sort((a, b) => new Date(b.redoRequestedAt || b.updatedAt).getTime() - new Date(a.redoRequestedAt || a.updatedAt).getTime())
              .slice(0, 25)
              .map(toHostItem);
            return { pending, recentlyVerified, recentlyRedo };
          })()
        : null,
    myChrisMaRevealed: room.phase === 'revealed' && myMaId ? findPlayer(room, myMaId) : null,
    players: publicPlayers,
    tasksForMyChild,
    tasksFromMyMa,
    maToChildThread,
    childToMaThread,
    publicFeed: (room.publicFeed || []).slice(-60),
    chatMessages: (room.chatMessages || []).slice(-100),
    revealData
  };
}

function broadcastRoomState(room) {
  for (const [sockId, session] of socketSessions.entries()) {
    if (session.roomCode === room.code) {
      const sock = io.sockets.sockets.get(sockId);
      if (sock) {
        sock.emit('room_state', buildClientState(room, session.playerId));
      }
    }
  }
}

function emitToPlayer(roomCode, playerId, event, payload) {
  for (const [sockId, session] of socketSessions.entries()) {
    if (session.roomCode === roomCode && session.playerId === playerId) {
      const sock = io.sockets.sockets.get(sockId);
      if (sock) sock.emit(event, payload);
    }
  }
}

function pushFeedItem(room, item) {
  if (!room.publicFeed) room.publicFeed = [];
  const entry = {
    id: 'feed_' + uuidv4().slice(0, 8),
    timestamp: new Date().toISOString(),
    reactions: {},
    ...item
  };
  room.publicFeed.push(entry);
  if (room.publicFeed.length > 100) {
    room.publicFeed = room.publicFeed.slice(-100);
  }
  return entry;
}

function notifyChrisMasInApp(roomObj) {
  for (const ma of roomObj.players || []) {
    if (ma.isBot) continue;
    const childId = roomObj.assignments ? roomObj.assignments[ma.id] : null;
    const child = childId ? findPlayer(roomObj, childId) : null;
    if (!child) continue;

    const childHandlePart =
      child.instagramHandle && !child.isBot ? ` (@${child.instagramHandle})` : '';
    const dareRule =
      DARE_COOLDOWN_HOURS > 0
        ? `Send 1 dare every ${DARE_COOLDOWN_HOURS}h`
        : 'Send secret dares anytime';

    emitToPlayer(roomObj.code, ma.id, 'secret_ping', {
      title: `Your Secret Chris Child: ${child.name} 🎭`,
      body: `Welcome! You are Chris Ma to ${child.name}${childHandlePart}. Rules: Keep it secret until Christmas, ${dareRule}, budget: ${roomObj.budget || 'Fun & Thoughtful'}.`
    });
  }
}

async function onboardRoomParticipantsOnDraw(
  roomObj,
  notifyHostId,
  { sendWelcomeDMs = false, onlyPlayerIds = null } = {}
) {
  const allowSet = Array.isArray(onlyPlayerIds) ? new Set(onlyPlayerIds) : null;
  const participants = (roomObj.players || [])
    .filter((p) => !p.isBot && p.instagramHandle && (!allowSet || allowSet.has(p.id)))
    .map((p) => {
      const childId = sendWelcomeDMs && roomObj.assignments ? roomObj.assignments[p.id] : null;
      const child = childId ? findPlayer(roomObj, childId) : null;
      return {
        roomName: roomObj.name,
        roomCode: roomObj.code,
        budget: roomObj.budget || 'Fun & Thoughtful',
        maName: p.name,
        maHandle: p.instagramHandle,
        isBot: !!p.isBot,
        childName: child ? child.name : '',
        childHandle: child ? child.instagramHandle || '' : '',
        childIsBot: child ? !!child.isBot : false,
        cooldownHours: DARE_COOLDOWN_HOURS
      };
    });

  if (participants.length === 0) return;

  const officialHandle = getInstagramStatus().officialHandle;
  const result = await onboardParticipantsOnDraw(participants);

  const latestRoom = rooms.get(roomObj.code);
  if (!latestRoom) return;

  if (result.status === 'done') {
    const sentFollows = result.summary?.followedOrRequested || 0;
    const dmsSent = result.summary?.dmsSent || 0;
    if (sentFollows > 0 || dmsSent > 0) {
      const parts = [];
      if (sentFollows > 0) parts.push(`sent follow requests to ${sentFollows} participant(s)`);
      if (dmsSent > 0) parts.push(`DM'd Chris Child assignments & rules to ${dmsSent} Chris Ma(s)`);
      pushFeedItem(latestRoom, {
        type: 'system',
        icon: '📸',
        text: `@${officialHandle} ${parts.join(' and ')} — check your Instagram & accept the follow request if your account is private!`
      });
      saveRooms(false, latestRoom.code);
      broadcastRoomState(latestRoom);
    }
    if (notifyHostId) {
      emitToPlayer(latestRoom.code, notifyHostId, 'toast', {
        type: 'info',
        message: result.detail
      });
    }
  } else if (result.status === 'failed' && notifyHostId) {
    emitToPlayer(latestRoom.code, notifyHostId, 'toast', {
      type: 'error',
      message: `IG onboarding failed: ${result.detail}`
    });
  } else if (result.status === 'dry_run') {
    console.log(`[IG ONBOARD] ${result.detail}`);
  }
}

async function dispatchWelcomeInstagramDM(roomObj, maPlayer, childPlayer, { notifyOnResult = false } = {}) {
  if (!roomObj || !maPlayer || !childPlayer || maPlayer.isBot || !maPlayer.instagramHandle) return;
  try {
    const result = await sendWelcomeAndRulesDM({
      roomName: roomObj.name,
      roomCode: roomObj.code,
      budget: roomObj.budget || 'Fun & Thoughtful',
      maName: maPlayer.name,
      maHandle: maPlayer.instagramHandle,
      isBot: !!maPlayer.isBot,
      childName: childPlayer.name,
      childHandle: childPlayer.instagramHandle || '',
      childIsBot: !!childPlayer.isBot,
      cooldownHours: DARE_COOLDOWN_HOURS
    });

    if (!result) return;
    if (result.status === 'failed') {
      console.error(`[IG WELCOME DM ERROR] @${maPlayer.instagramHandle}:`, result.detail);
      emitToPlayer(roomObj.code, maPlayer.id, 'toast', {
        type: 'error',
        message: `Welcome IG DM failed for @${maPlayer.instagramHandle}: ${result.detail}`
      });
    } else if (notifyOnResult) {
      if (result.status === 'sent') {
        emitToPlayer(roomObj.code, maPlayer.id, 'toast', {
          type: 'success',
          message: `Welcome IG DM sent from @${getInstagramStatus().officialHandle} to @${maPlayer.instagramHandle}!`
        });
      } else {
        emitToPlayer(roomObj.code, maPlayer.id, 'toast', {
          type: 'info',
          message: result.detail
        });
      }
    }
  } catch (err) {
    console.error(`[IG WELCOME DM ERROR] @${maPlayer.instagramHandle}:`, err.message);
    if (notifyOnResult) {
      emitToPlayer(roomObj.code, maPlayer.id, 'toast', {
        type: 'error',
        message: `Welcome IG DM failed for @${maPlayer.instagramHandle}: ${err.message}`
      });
    }
  }
}

const activeReminderRooms = new Set();
let reminderSchedulerTimer = null;

async function dispatchRoomDareReminders(roomObj, { target = 'both', source = 'manual', notifyHostId = null } = {}) {
  if (!roomObj || roomObj.phase !== 'playing') {
    return { status: 'skipped', detail: 'Room is not in playing phase.' };
  }
  if (activeReminderRooms.has(roomObj.code)) {
    if (notifyHostId) {
      emitToPlayer(roomObj.code, notifyHostId, 'toast', {
        type: 'info',
        message: 'Dare reminders are already being dispatched for this room...'
      });
    }
    return { status: 'busy', detail: 'Reminder dispatch already in progress.' };
  }

  activeReminderRooms.add(roomObj.code);
  try {
    const { maReminders, childReminders } = getPendingDareReminders(roomObj);
    const includeMa = target === 'both' || target === 'ma';
    const includeChild = target === 'both' || target === 'child';
    const selectedMa = includeMa ? maReminders : [];
    const selectedChild = includeChild ? childReminders : [];

    if (selectedMa.length === 0 && selectedChild.length === 0) {
      if (notifyHostId) {
        emitToPlayer(roomObj.code, notifyHostId, 'toast', {
          type: 'success',
          message: 'Everyone is caught up! All Chris Mas sent their dare and all Chris Children completed today\'s dare! 🎉'
        });
      }
      return {
        status: 'none_pending',
        detail: 'No pending Chris Ma or Chris Child reminders.',
        maCount: 0,
        childCount: 0
      };
    }

    // Send instant in-app pings to any online players who need a reminder
    for (const { ma, child } of selectedMa) {
      emitToPlayer(roomObj.code, ma.id, 'secret_ping', {
        title: `Dare Reminder: ${child.name} is waiting! ⏰`,
        body: `You haven't sent today's secret dare to your Chris Child (${child.name}) yet. Open "My Chris Child" → Dare Forge!`
      });
    }
    for (const { child, pendingDares } of selectedChild) {
      emitToPlayer(roomObj.code, child.id, 'secret_ping', {
        title: `Daily Dare Reminder! ⚡`,
        body: `You still have ${pendingDares.length} uncompleted daily dare${pendingDares.length > 1 ? 's' : ''} today. Submit proof in "My Chris Ma"!`
      });
    }

    // Build Instagram DM tasks
    const dmTasks = [];
    let maIgCount = 0;
    let childIgCount = 0;

    for (const { ma, child } of selectedMa) {
      const cleanHandle = normalizeInstagramHandle(ma.instagramHandle);
      if (!cleanHandle || cleanHandle.endsWith('.demo') || !isValidInstagramHandle(cleanHandle)) continue;
      maIgCount += 1;
      dmTasks.push({
        username: cleanHandle,
        kind: 'ma_reminder',
        isBot: !!ma.isBot,
        message: formatMaDareReminderDM({
          roomName: roomObj.name,
          roomCode: roomObj.code,
          maName: ma.name,
          maHandle: cleanHandle,
          childName: child.name,
          childHandle: child.instagramHandle || '',
          childIsBot: !!child.isBot,
          cooldownHours: DARE_COOLDOWN_HOURS
        })
      });
    }

    for (const { child, pendingDares } of selectedChild) {
      const cleanHandle = normalizeInstagramHandle(child.instagramHandle);
      if (!cleanHandle || cleanHandle.endsWith('.demo') || !isValidInstagramHandle(cleanHandle)) continue;
      childIgCount += 1;
      dmTasks.push({
        username: cleanHandle,
        kind: 'child_reminder',
        isBot: !!child.isBot,
        message: formatChildDareReminderDM({
          roomName: roomObj.name,
          roomCode: roomObj.code,
          childName: child.name,
          childHandle: cleanHandle,
          pendingDares
        })
      });
    }

    const dmResult = await sendBulkReminderDMs(dmTasks);
    const latestRoom = rooms.get(roomObj.code);
    if (!latestRoom) return dmResult;

    const dmsSent = dmResult.summary?.dmsSent || 0;
    const dmsFailed = dmResult.summary?.dmsFailed || 0;
    const summaryText = `${source === 'auto' ? 'Auto' : 'Manual'} reminders: ${selectedMa.length} Chris Ma(s), ${selectedChild.length} Chris Child(ren) (${dmsSent} IG DM${dmsSent === 1 ? '' : 's'} ${dmResult.status === 'dry_run' ? 'previewed' : 'sent'}${dmsFailed > 0 ? `, ${dmsFailed} failed` : ''}).`;

    latestRoom.lastReminderRunAt = new Date().toISOString();
    latestRoom.lastReminderSummary = summaryText;

    // Privacy-safe public feed notice (counts only — never leak who didn't send/complete)
    const parts = [];
    if (selectedMa.length > 0) parts.push(`${selectedMa.length} Chris Ma${selectedMa.length === 1 ? '' : 's'} to send a dare`);
    if (selectedChild.length > 0) parts.push(`${selectedChild.length} Chris Child${selectedChild.length === 1 ? '' : 'ren'} to finish today's dare`);
    pushFeedItem(latestRoom, {
      type: 'system',
      icon: '⏰',
      text: `${source === 'auto' ? 'Daily auto-reminder' : 'Host reminder'}: nudged ${parts.join(' and ')} via ${dmResult.status === 'dry_run' ? 'in-app ping & IG preview' : 'Instagram DM & in-app ping'}!`
    });

    saveRooms(false, latestRoom.code);
    broadcastRoomState(latestRoom);

    if (notifyHostId) {
      const toastType = dmResult.status === 'failed' ? 'error' : dmsFailed > 0 ? 'info' : 'success';
      emitToPlayer(latestRoom.code, notifyHostId, 'toast', {
        type: toastType,
        message: summaryText
      });
    } else if (dmResult.status === 'dry_run') {
      console.log(`[IG REMINDER] Room ${latestRoom.code}: ${summaryText}`);
    }

    return {
      ...dmResult,
      maCount: selectedMa.length,
      childCount: selectedChild.length,
      maIgCount,
      childIgCount,
      summaryText
    };
  } finally {
    activeReminderRooms.delete(roomObj.code);
  }
}

async function runScheduledDailyReminders(nowMs = Date.now()) {
  if (!AUTO_DARE_REMINDERS_ENABLED || DARE_REMINDER_SLOTS.length === 0) return;
  const { dateKey, hour, minute } = getTimePartsInTimezone(nowMs, DARE_REMINDER_TIMEZONE);
  const currentTotalMinutes = hour * 60 + minute;

  let latestDueSlot = null;
  for (const slot of DARE_REMINDER_SLOTS) {
    if (currentTotalMinutes >= slot.totalMinutes) {
      latestDueSlot = slot;
    }
  }
  if (!latestDueSlot) return;

  const slotToken = `${dateKey}@${latestDueSlot.slotKey}`;

  for (const room of rooms.values()) {
    if (!room || room.phase !== 'playing' || room.isDemoRoom) continue;
    if (room.lastAutoReminderSlot === slotToken) continue;

    if (room.seasonStartedAt) {
      const startedMs = new Date(room.seasonStartedAt).getTime();
      if (Number.isFinite(startedMs) && nowMs - startedMs < AUTO_REMINDER_GRACE_MS) {
        continue;
      }
    }

    const { maReminders, childReminders } = getPendingDareReminders(room, nowMs);
    room.lastAutoReminderSlot = slotToken;
    room.lastAutoReminderDate = dateKey;
    saveRooms(false, room.code);

    if (maReminders.length === 0 && childReminders.length === 0) {
      continue;
    }

    try {
      await dispatchRoomDareReminders(room, { target: 'both', source: 'auto' });
    } catch (err) {
      console.error(`[AUTO REMINDER ERROR] Room ${room.code}:`, err.message);
    }
  }
}

let igReplyPollTimer = null;
let activeIgReplySyncPromise = null;

function submitDareCompletion(r, task, child, { proofNote, viaInstagram = false, igMessageId = '', igMessageTimestamp = '' } = {}) {
  if (!r || r.phase !== 'playing' || !task || task.status !== 'pending' || !child) {
    return false;
  }

  task.status = 'submitted';
  task.submittedVia = viaInstagram ? 'instagram_dm' : 'web';
  task.proofNote = String(proofNote || (viaInstagram ? 'Submitted via Instagram DM! 📸' : 'Completed! 🎉'))
    .trim()
    .slice(0, 180);
  if (igMessageId) task.submittedIgMessageId = String(igMessageId);
  if (igMessageTimestamp) task.submittedIgAt = igMessageTimestamp;
  task.updatedAt = new Date().toISOString();

  pushFeedItem(r, {
    type: 'dare_submitted',
    icon: viaInstagram ? '📸' : '⚡',
    text: viaInstagram
      ? `${child.avatar} ${child.name} replied "dare completed" via Instagram DM for their "${task.dayLabel}" dare! (Waiting for Host verification)`
      : `${child.avatar} ${child.name} says they completed their "${task.dayLabel}" dare! (Waiting for Host verification)`
  });

  saveRooms(false, r.code);
  broadcastRoomState(r);

  emitToPlayer(r.code, r.hostId, 'secret_ping', {
    title: `Host Verification Needed: ${child.name} 🔍`,
    body: `"${task.title}" — ${viaInstagram ? 'IG DM: ' : 'Proof: '}${task.proofNote}`
  });
  if (task.maId && task.maId !== r.hostId) {
    emitToPlayer(r.code, task.maId, 'secret_ping', {
      title: `${child.name} submitted their dare! ✅`,
      body: `${task.proofNote} (Waiting for Host verification)`
    });
  }

  return true;
}

async function dispatchAlternateDareRequestMaDM(roomObj, maPlayer, childPlayer, dareObj) {
  if (!roomObj || !maPlayer || !childPlayer || !dareObj) return null;
  const officialHandle = getInstagramStatus().officialHandle;
  dareObj.alternateRequestDmStatus = 'sending';
  dareObj.alternateRequestDmTargetHandle = maPlayer.instagramHandle || '';
  dareObj.alternateRequestDmDetail = `Sending alternate dare DM from @${officialHandle}...`;
  saveRooms(false, roomObj.code);
  broadcastRoomState(roomObj);

  const result = await sendAlternateDareRequestMaDM({
    roomName: roomObj.name,
    roomCode: roomObj.code,
    maName: maPlayer.name,
    maHandle: maPlayer.instagramHandle,
    isBot: !!maPlayer.isBot,
    childName: childPlayer.name,
    childHandle: childPlayer.instagramHandle,
    childIsBot: !!childPlayer.isBot,
    dareTitle: dareObj.title,
    dayLabel: dareObj.dayLabel,
    xpReward: dareObj.xpReward,
    usedCount: childPlayer.alternateDaresUsed || 0,
    maxCount: MAX_ALTERNATE_DARES
  });

  const latestRoom = rooms.get(roomObj.code);
  if (!latestRoom) return result;
  const targetDare = (latestRoom.tasks || []).find((t) => t.id === dareObj.id);
  if (targetDare) {
    targetDare.alternateRequestDmStatus = result.status;
    targetDare.alternateRequestDmDetail = result.detail;
    targetDare.alternateRequestDmTargetHandle = maPlayer.instagramHandle || '';
    saveRooms(false, latestRoom.code);
    broadcastRoomState(latestRoom);
  }

  if (result.status === 'sent') {
    emitToPlayer(latestRoom.code, maPlayer.id, 'toast', {
      type: 'info',
      message: `${childPlayer.name} requested an alternate dare — IG DM sent to @${maPlayer.instagramHandle}! 🔄`
    });
  } else if (result.status === 'failed') {
    emitToPlayer(latestRoom.code, maPlayer.id, 'toast', {
      type: 'error',
      message: `Alternate dare IG DM failed for @${maPlayer.instagramHandle}: ${result.detail}`
    });
  }

  return result;
}

function requestAlternateDare(
  r,
  task,
  child,
  { viaInstagram = false, igMessageId = '', igMessageTimestamp = '', dispatchMaDm = true } = {}
) {
  if (!r || r.phase !== 'playing' || !task || task.status !== 'pending' || !child) {
    return { ok: false, reason: 'invalid_state' };
  }

  const used = child.alternateDaresUsed || 0;
  if (used >= MAX_ALTERNATE_DARES) {
    return { ok: false, reason: 'limit_reached', used, max: MAX_ALTERNATE_DARES };
  }

  const ma = findPlayer(r, task.maId);
  if (!ma) {
    return { ok: false, reason: 'no_ma' };
  }

  const nowIso = new Date().toISOString();
  child.alternateDaresUsed = used + 1;
  task.status = 'alternate_requested';
  task.alternateRequestedAt = nowIso;
  task.alternateRequestedVia = viaInstagram ? 'instagram_dm' : 'web';
  if (igMessageId) task.alternateRequestIgMessageId = String(igMessageId);
  if (igMessageTimestamp) task.alternateRequestIgAt = igMessageTimestamp;
  task.alternateRequestDmStatus = 'sending';
  task.alternateRequestDmTargetHandle = ma.instagramHandle || '';
  task.alternateRequestDmDetail = '';
  task.updatedAt = nowIso;

  pushFeedItem(r, {
    type: 'alternate_dare_requested',
    icon: '🔄',
    text: `${child.avatar} ${child.name} requested an alternate dare from their Secret Chris Ma (${child.alternateDaresUsed}/${MAX_ALTERNATE_DARES} used).`
  });

  saveRooms(false, r.code);
  broadcastRoomState(r);

  emitToPlayer(r.code, ma.id, 'secret_ping', {
    title: `Alternate Dare Requested by ${child.name} 🔄`,
    body: `They weren't comfortable with "${task.title}". Open "My Chris Child" → Dare Forge to send an alternate dare!`
  });

  if (dispatchMaDm) {
    dispatchAlternateDareRequestMaDM(r, ma, child, task).catch((err) => {
      console.error('[IG ALT DARE MA DM ERROR]:', err.message);
    });
  }

  // If Chris Ma is a demo bot, bot automatically sends an alternate dare after 2.5s!
  if (ma.isBot) {
    setTimeout(() => {
      const cur = rooms.get(r.code);
      if (!cur || cur.phase !== 'playing') return;
      const curTask = (cur.tasks || []).find((x) => x.id === task.id);
      if (!curTask || curTask.status !== 'alternate_requested') return;
      const curChild = findPlayer(cur, curTask.childId);
      if (!curChild) return;

      const options = BOT_DARES.filter((d) => d.title !== curTask.title);
      const dareTemplate = (options.length > 0 ? options : BOT_DARES)[
        Math.floor(Math.random() * (options.length > 0 ? options.length : BOT_DARES.length))
      ];
      const botNowIso = new Date().toISOString();
      const altDare = {
        id: 'task_' + uuidv4().slice(0, 8),
        maId: ma.id,
        childId: curChild.id,
        title: dareTemplate.title,
        dayLabel: curTask.dayLabel || dareTemplate.dayLabel,
        xpReward: dareTemplate.xpReward,
        status: 'pending',
        proofNote: '',
        maFeedback: '',
        isAlternate: true,
        replacedTaskId: curTask.id,
        cooldownBaseAt: curTask.cooldownBaseAt || curTask.createdAt,
        createdAt: botNowIso,
        updatedAt: botNowIso
      };
      curTask.status = 'replaced';
      curTask.replacedAt = botNowIso;
      curTask.replacedByTaskId = altDare.id;
      curTask.updatedAt = botNowIso;
      cur.tasks.push(altDare);

      pushFeedItem(cur, {
        type: 'dare_assigned',
        icon: '🔄',
        text: `Someone's Secret Chris Ma just sent an alternate ${altDare.xpReward} XP dare to ${curChild.name}!`
      });
      saveRooms(false, cur.code);
      broadcastRoomState(cur);
      emitToPlayer(cur.code, curChild.id, 'secret_ping', {
        title: 'Alternate Dare from Your Chris Ma! 🔄',
        body: altDare.title
      });
    }, 2500);
  }

  return { ok: true, used: child.alternateDaresUsed, max: MAX_ALTERNATE_DARES, ma, task };
}

function recordProcessedIgMessageId(room, msgId) {
  if (!room || !msgId) return false;
  if (!Array.isArray(room.processedIgMessageIds)) {
    room.processedIgMessageIds = [];
  }
  const idStr = String(msgId);
  if (room.processedIgMessageIds.includes(idStr)) return false;
  room.processedIgMessageIds.push(idStr);
  if (room.processedIgMessageIds.length > 300) {
    room.processedIgMessageIds = room.processedIgMessageIds.slice(-300);
  }
  return true;
}

function pickBestPendingCandidateForDM(candidates, msg) {
  if (!candidates || candidates.length === 0) return null;
  const msgTextLower = String(msg.text || '').toLowerCase();
  const msgMs = msg.timestamp ? new Date(msg.timestamp).getTime() : 0;

  const eligible = candidates
    .map((c) => {
      const sinceIso = c.task.redoRequestedAt || c.task.createdAt;
      const sinceMs = sinceIso ? new Date(sinceIso).getTime() : 0;
      const validTime =
        !msgMs || !Number.isFinite(msgMs) || !sinceMs || !Number.isFinite(sinceMs) || msgMs >= sinceMs - 5000;
      return { ...c, sinceMs: Number.isFinite(sinceMs) ? sinceMs : 0, validTime };
    })
    .filter((c) => c.task.status === 'pending' && c.validTime);

  if (eligible.length === 0) return null;

  eligible.sort((a, b) => {
    const aRoomMatch = msgTextLower.includes(a.room.code.toLowerCase()) ? 1 : 0;
    const bRoomMatch = msgTextLower.includes(b.room.code.toLowerCase()) ? 1 : 0;
    if (aRoomMatch !== bRoomMatch) return bRoomMatch - aRoomMatch;

    const aDayMatch = a.task.dayLabel && msgTextLower.includes(a.task.dayLabel.toLowerCase()) ? 1 : 0;
    const bDayMatch = b.task.dayLabel && msgTextLower.includes(b.task.dayLabel.toLowerCase()) ? 1 : 0;
    if (aDayMatch !== bDayMatch) return bDayMatch - aDayMatch;

    return b.sinceMs - a.sinceMs;
  });

  return eligible[0];
}

function pickBestAlternateWaitingCandidateForDM(candidates, msg) {
  if (!candidates || candidates.length === 0) return null;
  const msgTextLower = String(msg.text || '').toLowerCase();
  const msgMs = msg.timestamp ? new Date(msg.timestamp).getTime() : 0;

  const eligible = candidates
    .map((c) => {
      const sinceIso = c.task.alternateRequestedAt || c.task.updatedAt || c.task.createdAt;
      const sinceMs = sinceIso ? new Date(sinceIso).getTime() : 0;
      const validTime =
        !msgMs || !Number.isFinite(msgMs) || !sinceMs || !Number.isFinite(sinceMs) || msgMs >= sinceMs - 5000;
      return { ...c, sinceMs: Number.isFinite(sinceMs) ? sinceMs : 0, validTime };
    })
    .filter((c) => c.task.status === 'alternate_requested' && c.validTime);

  if (eligible.length === 0) return null;

  eligible.sort((a, b) => {
    const aRoomMatch = msgTextLower.includes(a.room.code.toLowerCase()) ? 1 : 0;
    const bRoomMatch = msgTextLower.includes(b.room.code.toLowerCase()) ? 1 : 0;
    if (aRoomMatch !== bRoomMatch) return bRoomMatch - aRoomMatch;

    const aDayMatch = a.task.dayLabel && msgTextLower.includes(a.task.dayLabel.toLowerCase()) ? 1 : 0;
    const bDayMatch = b.task.dayLabel && msgTextLower.includes(b.task.dayLabel.toLowerCase()) ? 1 : 0;
    if (aDayMatch !== bDayMatch) return bDayMatch - aDayMatch;

    return b.sinceMs - a.sinceMs;
  });

  return eligible[0];
}

async function runInstagramDareCompletionSync({ targetRoomCode = null } = {}) {
  const targetRooms = targetRoomCode
    ? [rooms.get(targetRoomCode)].filter((r) => r && r.phase === 'playing' && !r.isDemoRoom)
    : Array.from(rooms.values()).filter((r) => r && r.phase === 'playing' && !r.isDemoRoom);

  const candidates = [];
  const altWaitingCandidates = [];
  const seenSet = new Set();

  for (const room of targetRooms) {
    for (const mid of room.processedIgMessageIds || []) {
      if (mid) seenSet.add(String(mid));
    }
    for (const task of room.tasks || []) {
      if (task.submittedIgMessageId) seenSet.add(String(task.submittedIgMessageId));
      if (task.alternateRequestIgMessageId) seenSet.add(String(task.alternateRequestIgMessageId));
      if (task.status !== 'pending' && task.status !== 'alternate_requested') continue;
      const child = findPlayer(room, task.childId);
      if (!child || child.isBot) continue;
      const handle = normalizeInstagramHandle(child.instagramHandle);
      if (!handle || handle.endsWith('.demo') || !isValidInstagramHandle(handle)) continue;
      if (task.status === 'pending') {
        candidates.push({ room, task, child, handle });
      } else {
        altWaitingCandidates.push({ room, task, child, handle });
      }
    }
  }

  if (candidates.length === 0 && altWaitingCandidates.length === 0) {
    return {
      status: 'skipped',
      detail: 'No pending dares waiting for Instagram replies.',
      submittedCount: 0,
      alternateRequestCount: 0,
      threadsChecked: 0
    };
  }

  const handles = Array.from(
    new Set([...candidates, ...altWaitingCandidates].map((c) => c.handle))
  );
  const fetchResult = await fetchIncomingInstagramDMs({
    handles,
    seenMessageIds: Array.from(seenSet)
  });

  if (fetchResult.status !== 'done') {
    return {
      status: fetchResult.status,
      detail: fetchResult.detail,
      submittedCount: 0,
      alternateRequestCount: 0,
      threadsChecked: fetchResult.threadsChecked || 0
    };
  }

  let submittedCount = 0;
  let alternateRequestCount = 0;
  const dirtyRooms = new Set();
  const ackQueue = [];
  const altMaDmQueue = [];
  const altChildAckQueue = [];
  const altLimitQueue = [];
  const altAlreadyPendingQueue = [];

  for (const msg of fetchResult.messages || []) {
    const senderHandle = normalizeInstagramHandle(msg.username);
    const matchingPending = candidates.filter((c) => c.handle === senderHandle);
    const matchingWaiting = altWaitingCandidates.filter((c) => c.handle === senderHandle);

    // Record this message ID across rooms watching this participant so it won't be re-processed
    for (const c of [...matchingPending, ...matchingWaiting]) {
      if (recordProcessedIgMessageId(c.room, msg.id)) {
        dirtyRooms.add(c.room.code);
      }
    }

    if (isAlternateDareRequestDMText(msg.text)) {
      const chosen = pickBestPendingCandidateForDM(matchingPending, msg);
      if (chosen) {
        const res = requestAlternateDare(chosen.room, chosen.task, chosen.child, {
          viaInstagram: true,
          igMessageId: msg.id,
          igMessageTimestamp: msg.timestamp || new Date().toISOString(),
          dispatchMaDm: false
        });
        if (res.ok) {
          alternateRequestCount += 1;
          dirtyRooms.add(chosen.room.code);
          altMaDmQueue.push({
            room: chosen.room,
            ma: res.ma,
            child: chosen.child,
            task: chosen.task
          });
          altChildAckQueue.push({
            room: chosen.room,
            child: chosen.child,
            task: chosen.task,
            usedCount: res.used,
            maxCount: res.max
          });
        } else if (res.reason === 'limit_reached') {
          altLimitQueue.push({
            room: chosen.room,
            child: chosen.child,
            maxCount: res.max
          });
        }
      } else {
        const waiting = pickBestAlternateWaitingCandidateForDM(matchingWaiting, msg);
        if (waiting) {
          altAlreadyPendingQueue.push({
            room: waiting.room,
            child: waiting.child,
            task: waiting.task
          });
        }
      }
      continue;
    }

    if (!isDareCompletedDMText(msg.text)) continue;

    const chosen = pickBestPendingCandidateForDM(matchingPending, msg);
    if (!chosen) continue;

    const proofSnippet = msg.text.length > 120 ? `${msg.text.slice(0, 117)}...` : msg.text;
    const submitted = submitDareCompletion(chosen.room, chosen.task, chosen.child, {
      proofNote: `IG DM: "${proofSnippet}"`,
      viaInstagram: true,
      igMessageId: msg.id,
      igMessageTimestamp: msg.timestamp || new Date().toISOString()
    });

    if (submitted) {
      submittedCount += 1;
      dirtyRooms.add(chosen.room.code);
      ackQueue.push({
        room: chosen.room,
        task: chosen.task,
        child: chosen.child
      });
    }
  }

  for (const code of dirtyRooms) {
    saveRooms(false, code);
  }

  for (const item of ackQueue) {
    try {
      await sendDareSubmittedAckDM({
        roomName: item.room.name,
        roomCode: item.room.code,
        childName: item.child.name,
        childHandle: item.child.instagramHandle,
        isBot: !!item.child.isBot,
        dareTitle: item.task.title,
        dayLabel: item.task.dayLabel,
        xpReward: item.task.xpReward
      });
    } catch (err) {
      console.error('[IG ACK DM ERROR]:', err.message);
    }
  }

  for (const item of altMaDmQueue) {
    try {
      await dispatchAlternateDareRequestMaDM(item.room, item.ma, item.child, item.task);
    } catch (err) {
      console.error('[IG ALT DARE MA DM ERROR]:', err.message);
    }
  }

  for (const item of altChildAckQueue) {
    try {
      await sendAlternateDareChildAckDM({
        roomName: item.room.name,
        roomCode: item.room.code,
        childName: item.child.name,
        childHandle: item.child.instagramHandle,
        isBot: !!item.child.isBot,
        dareTitle: item.task.title,
        dayLabel: item.task.dayLabel,
        usedCount: item.usedCount,
        maxCount: item.maxCount
      });
    } catch (err) {
      console.error('[IG ALT DARE CHILD ACK DM ERROR]:', err.message);
    }
  }

  for (const item of altLimitQueue) {
    try {
      await sendAlternateDareLimitReachedDM({
        roomName: item.room.name,
        roomCode: item.room.code,
        childName: item.child.name,
        childHandle: item.child.instagramHandle,
        isBot: !!item.child.isBot,
        maxCount: item.maxCount
      });
    } catch (err) {
      console.error('[IG ALT DARE LIMIT DM ERROR]:', err.message);
    }
  }

  for (const item of altAlreadyPendingQueue) {
    try {
      await sendAlternateDareAlreadyPendingDM({
        roomName: item.room.name,
        roomCode: item.room.code,
        childName: item.child.name,
        childHandle: item.child.instagramHandle,
        isBot: !!item.child.isBot,
        dareTitle: item.task.title,
        dayLabel: item.task.dayLabel
      });
    } catch (err) {
      console.error('[IG ALT DARE WAITING DM ERROR]:', err.message);
    }
  }

  return {
    status: 'done',
    detail: fetchResult.detail,
    submittedCount,
    alternateRequestCount,
    threadsChecked: fetchResult.threadsChecked || 0,
    errors: fetchResult.errors || []
  };
}

function syncIncomingInstagramDareCompletions(options = {}) {
  if (activeIgReplySyncPromise) {
    return activeIgReplySyncPromise;
  }
  activeIgReplySyncPromise = runInstagramDareCompletionSync(options).finally(() => {
    activeIgReplySyncPromise = null;
  });
  return activeIgReplySyncPromise;
}

// Bot simulation helpers for Solo / Demo mode
const BOT_DARES = [
  { title: 'Drop your funniest one-liner or pun in the Public Lounge!', dayLabel: 'Warmup Dare', xpReward: 50 },
  { title: 'Wear something red, green, or sparkly in your next hangout!', dayLabel: 'Festive Fit', xpReward: 50 },
  { title: 'Send a genuinely kind compliment to 2 people in the room!', dayLabel: 'Kindness Quest', xpReward: 50 },
  { title: 'Humming challenge: hum a movie song without lyrics for 10 seconds!', dayLabel: 'Party Dare', xpReward: 100 },
  { title: 'Reveal one weird food combination you actually enjoy!', dayLabel: 'Confession', xpReward: 25 }
];

const BOT_MA_REPLIES = [
  'Hehehe 👀 I am watching closer than you think! Keep guessing!',
  'Nice try detective 🕵️‍♂️ Not confirming or denying anything...',
  'Complete your dare first and maybe I will drop a real clue! 🎁',
  'Clue: We have definitely laughed at the same meme before 😂',
  'Shhh! A good Chris Ma never reveals their secrets early 🤫🎄'
];

const BOT_CHILD_REPLIES = [
  'WAIT WHO ARE YOU 😭 Why is this dare actually so funny',
  'Okayyy I am doing it right now, give me my XP!! ⚡',
  'I already have 2 suspects in mind... watch out 👀',
  'Best Chris Ma ever!! (Unless you give me a weird dare next 😂)'
];

function triggerBotStartupActions(room) {
  const bots = room.players.filter((p) => p.isBot);
  if (bots.length === 0) return;

  // Each bot peeks, and the bot who is Chris Ma to a human sends an opening dare + clue!
  setTimeout(() => {
    const currentRoom = rooms.get(room.code);
    if (!currentRoom || currentRoom.phase !== 'playing') return;

    let changed = false;
    bots.forEach((bot) => {
      if (!bot.hasPeeked) {
        bot.hasPeeked = true;
        changed = true;
      }
      const childId = currentRoom.assignments[bot.id];
      const child = findPlayer(currentRoom, childId);
      if (child && !child.isBot) {
        const dareTemplate = BOT_DARES[Math.floor(Math.random() * BOT_DARES.length)];
        const dare = {
          id: 'task_' + uuidv4().slice(0, 8),
          maId: bot.id,
          childId: child.id,
          title: dareTemplate.title,
          dayLabel: dareTemplate.dayLabel,
          xpReward: dareTemplate.xpReward,
          status: 'pending',
          proofNote: '',
          maFeedback: '',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        currentRoom.tasks.push(dare);
        bot.daresAssigned = (bot.daresAssigned || 0) + 1;

        if (!currentRoom.secretThreads[child.id]) currentRoom.secretThreads[child.id] = [];
        currentRoom.secretThreads[child.id].push({
          id: 'smsg_' + uuidv4().slice(0, 8),
          fromRole: 'ma',
          text: `Ho ho ho ${child.name}! 🎄 I'm your secret Chris Ma! I just sent your first dare — complete it to earn +${dare.xpReward} XP!`,
          timestamp: new Date().toISOString()
        });

        pushFeedItem(currentRoom, {
          type: 'dare_assigned',
          icon: '🎭',
          text: `Someone's Secret Chris Ma just assigned a ${dare.xpReward} XP dare to ${child.name}!`
        });
        changed = true;
      }

      // Bots also lock in a random guess after a moment
      if (!currentRoom.guesses[bot.id]) {
        const suspects = currentRoom.players.filter((p) => p.id !== bot.id);
        if (suspects.length > 0) {
          currentRoom.guesses[bot.id] = suspects[Math.floor(Math.random() * suspects.length)].id;
          changed = true;
        }
      }
    });

    if (changed) {
      saveRooms(false, currentRoom.code);
      broadcastRoomState(currentRoom);
    }
  }, 1500);
}

// ==========================================
// REST API ENDPOINTS
// ==========================================

app.get('/api/instagram/status', (req, res) => {
  res.json(getInstagramStatus());
});

app.post('/api/rooms/create', async (req, res) => {
  const { roomName, roomCode, budget, playerName, avatar, pin, instagramHandle } = req.body || {};

  if (!playerName || !playerName.trim()) {
    return res.status(400).json({ error: 'Your display name is required.' });
  }
  const cleanIg = normalizeInstagramHandle(instagramHandle);
  if (!isValidInstagramHandle(cleanIg)) {
    return res.status(400).json({ error: 'Please enter a valid Instagram username (so your Chris Ma can DM you dares!).' });
  }
  if (!pin || String(pin).trim().length < 4) {
    return res.status(400).json({ error: 'Please choose a 4-digit secret PIN (min 4 chars) to protect your chit.' });
  }

  let code = sanitizeRoomCode(roomCode);
  if (!code) code = generateRoomCode();

  if (rooms.has(code)) {
    return res.status(400).json({ error: `Room code "${code}" already exists. Join it or pick a new code.` });
  }

  const hostPlayer = {
    id: 'plr_' + uuidv4().slice(0, 8),
    name: playerName.trim().slice(0, 24),
    avatar: avatar || '🎅',
    instagramHandle: cleanIg,
    pinHash: bcrypt.hashSync(String(pin).trim(), 8),
    isBot: false,
    xp: 50,
    daresCompleted: 0,
    daresAssigned: 0,
    alternateDaresUsed: 0,
    hasPeeked: false,
    wishlist: {
      favoriteColor: '',
      favoriteSnack: '',
      hobbies: '',
      avoid: ''
    },
    joinedAt: new Date().toISOString()
  };

  const room = {
    code,
    name: (roomName && roomName.trim()) ? roomName.trim().slice(0, 48) : `${hostPlayer.name}'s Chris Ma Party`,
    budget: (budget && budget.trim()) ? budget.trim().slice(0, 40) : '₹200 / Sweet Surprise',
    hostId: hostPlayer.id,
    phase: 'lobby', // 'lobby' | 'playing' | 'revealed'
    roundNumber: 1,
    isDemoRoom: false,
    players: [hostPlayer],
    assignments: {},
    tasks: [],
    secretThreads: {},
    guesses: {},
    publicFeed: [
      {
        id: 'feed_' + uuidv4().slice(0, 8),
        type: 'system',
        icon: '🎄',
        text: `${hostPlayer.avatar} ${hostPlayer.name} opened the Chris Ma — Chris Child room!`,
        timestamp: new Date().toISOString(),
        reactions: {}
      }
    ],
    chatMessages: [],
    awards: [],
    createdAt: new Date().toISOString()
  };

  rooms.set(code, room);
  await saveRooms(true, code);

  const token = createToken(code, hostPlayer);
  res.json({
    token,
    roomCode: code,
    state: buildClientState(room, hostPlayer.id)
  });
});

app.post('/api/rooms/join', async (req, res) => {
  const { roomCode, playerName, avatar, pin, instagramHandle } = req.body || {};
  const code = sanitizeRoomCode(roomCode);

  if (!code) return res.status(400).json({ error: 'Room code is required.' });
  const room = rooms.get(code);
  if (!room) return res.status(404).json({ error: `Room "${code}" not found. Check the code or create a new room.` });

  if (!playerName || !playerName.trim()) {
    return res.status(400).json({ error: 'Your display name is required.' });
  }
  if (!pin || String(pin).trim().length < 4) {
    return res.status(400).json({ error: 'A 4-digit secret PIN (min 4 chars) is required.' });
  }

  const cleanName = playerName.trim().slice(0, 24);
  const cleanIg = normalizeInstagramHandle(instagramHandle);
  const existing = room.players.find((p) => !p.isBot && p.name.toLowerCase() === cleanName.toLowerCase());

  if (existing) {
    const valid = bcrypt.compareSync(String(pin).trim(), existing.pinHash);
    if (!valid) {
      return res.status(401).json({ error: `Name "${existing.name}" is already taken in this room. Enter your matching PIN to sign back in, or pick a different name.` });
    }
    if (avatar) existing.avatar = avatar;
    if (isValidInstagramHandle(cleanIg)) existing.instagramHandle = cleanIg;
    await saveRooms(true, code);
    const token = createToken(code, existing);
    return res.json({
      token,
      roomCode: code,
      state: buildClientState(room, existing.id)
    });
  }

  if (!isValidInstagramHandle(cleanIg)) {
    return res.status(400).json({ error: 'Please enter a valid Instagram username (so your Chris Ma can DM you dares!).' });
  }

  if (room.phase !== 'lobby') {
    return res.status(400).json({ error: 'Chits have already been drawn for this round! Ask the host to reset or wait for the next round.' });
  }

  if (room.players.length >= 40) {
    return res.status(400).json({ error: 'Room is full (max 40 players).' });
  }

  const newPlayer = {
    id: 'plr_' + uuidv4().slice(0, 8),
    name: cleanName,
    avatar: avatar || '🧝',
    instagramHandle: cleanIg,
    pinHash: bcrypt.hashSync(String(pin).trim(), 8),
    isBot: false,
    xp: typeof room.defaultStartingXp === 'number' ? room.defaultStartingXp : 50,
    daresCompleted: 0,
    daresAssigned: 0,
    alternateDaresUsed: 0,
    hasPeeked: false,
    wishlist: {
      favoriteColor: '',
      favoriteSnack: '',
      hobbies: '',
      avoid: ''
    },
    joinedAt: new Date().toISOString()
  };

  room.players.push(newPlayer);
  pushFeedItem(room, {
    type: 'join',
    icon: '✨',
    text: `${newPlayer.avatar} ${newPlayer.name} (@${newPlayer.instagramHandle}) joined the party!`
  });
  await saveRooms(true, code);
  broadcastRoomState(room);

  const token = createToken(code, newPlayer);
  res.json({
    token,
    roomCode: code,
    state: buildClientState(room, newPlayer.id)
  });
});

app.post('/api/rooms/demo', async (req, res) => {
  const { playerName, avatar, instagramHandle } = req.body || {};
  const cleanName = (playerName && playerName.trim()) ? playerName.trim().slice(0, 24) : 'Aadhav';
  const cleanIg = normalizeInstagramHandle(instagramHandle);
  const resolvedIg = isValidInstagramHandle(cleanIg) ? cleanIg : `${cleanName.toLowerCase().replace(/[^a-z0-9._]/g, '') || 'player'}.demo`;
  const code = generateRoomCode();

  const hostPlayer = {
    id: 'plr_' + uuidv4().slice(0, 8),
    name: cleanName,
    avatar: avatar || '🚀',
    instagramHandle: resolvedIg,
    pinHash: bcrypt.hashSync('1234', 8),
    isBot: false,
    xp: 50,
    daresCompleted: 0,
    daresAssigned: 0,
    alternateDaresUsed: 0,
    hasPeeked: false,
    wishlist: {
      favoriteColor: 'Indigo & Neon',
      favoriteSnack: 'Dark Chocolate',
      hobbies: 'Gaming & Coding',
      avoid: 'Nothing!'
    },
    joinedAt: new Date().toISOString()
  };

  const botConfigs = [
    { name: 'Samira', avatar: '🐼', ig: 'samira.demo', color: 'Lavender', snack: 'KitKat', hobbies: 'Music & Sketching' },
    { name: 'Rohan', avatar: '🦊', ig: 'rohan.demo', color: 'Crimson Red', snack: 'Spicy Chips', hobbies: 'Cricket & Memes' },
    { name: 'Maya', avatar: '🦄', ig: 'maya.demo', color: 'Mint Green', snack: 'Ferrero Rocher', hobbies: 'Photography' },
    { name: 'Kabir', avatar: '🦁', ig: 'kabir.demo', color: 'Gold', snack: 'Oreo Shake', hobbies: 'Chess & Movies' }
  ];

  const bots = botConfigs.map((b) => ({
    id: 'bot_' + uuidv4().slice(0, 8),
    name: b.name,
    avatar: b.avatar,
    instagramHandle: b.ig,
    pinHash: '',
    isBot: true,
    xp: 50,
    daresCompleted: 0,
    daresAssigned: 0,
    alternateDaresUsed: 0,
    hasPeeked: false,
    wishlist: {
      favoriteColor: b.color,
      favoriteSnack: b.snack,
      hobbies: b.hobbies,
      avoid: 'Spoilers!'
    },
    joinedAt: new Date().toISOString()
  }));

  const room = {
    code,
    name: 'ClassVerse Festive Demo',
    budget: '₹200 / Fun Surprise',
    hostId: hostPlayer.id,
    phase: 'lobby',
    roundNumber: 1,
    isDemoRoom: true,
    players: [hostPlayer, ...bots],
    assignments: {},
    tasks: [],
    secretThreads: {},
    guesses: {},
    publicFeed: [
      {
        id: 'feed_' + uuidv4().slice(0, 8),
        type: 'system',
        icon: '🎄',
        text: `Demo room created with 4 AI classmates! Click "Draw Chits & Start Game" to test everything!`,
        timestamp: new Date().toISOString(),
        reactions: {}
      }
    ],
    chatMessages: [
      {
        id: 'msg_' + uuidv4().slice(0, 8),
        senderId: bots[0].id,
        senderName: bots[0].name,
        senderAvatar: bots[0].avatar,
        text: 'Hype!! Ready to draw chits for Chris Ma Chris Child 🎄🎁',
        timestamp: new Date().toISOString()
      }
    ],
    awards: [],
    createdAt: new Date().toISOString()
  };

  rooms.set(code, room);
  await saveRooms(true, code);

  const token = createToken(code, hostPlayer);
  res.json({
    token,
    roomCode: code,
    state: buildClientState(room, hostPlayer.id)
  });
});

app.get('/api/rooms/me', (req, res) => {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing token' });
  }
  try {
    const decoded = jwt.verify(auth.split(' ')[1], JWT_SECRET);
    const room = rooms.get(decoded.roomCode);
    if (!room) return res.status(404).json({ error: 'Room no longer exists' });
    const player = findPlayer(room, decoded.playerId);
    if (!player) return res.status(404).json({ error: 'Player no longer in room' });
    res.json({ state: buildClientState(room, player.id) });
  } catch (err) {
    res.status(401).json({ error: 'Session expired' });
  }
});

// Host-only full room backup export
app.get('/api/rooms/backup', (req, res) => {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing token' });
  }
  try {
    const decoded = jwt.verify(auth.split(' ')[1], JWT_SECRET);
    const room = rooms.get(decoded.roomCode);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    if (room.hostId !== decoded.playerId) {
      return res.status(403).json({ error: 'Only the room host can export a room backup.' });
    }
    res.json({ backup: room });
  } catch (err) {
    res.status(401).json({ error: 'Session expired' });
  }
});

// Restore room from a Host backup JSON (requires host PIN verification)
app.post('/api/rooms/restore', async (req, res) => {
  const { backup, hostPin } = req.body || {};
  if (!backup || !backup.code || !Array.isArray(backup.players) || !backup.hostId) {
    return res.status(400).json({ error: 'Invalid room backup file.' });
  }
  const code = sanitizeRoomCode(backup.code);
  const host = backup.players.find((p) => p.id === backup.hostId);
  if (!host || !host.pinHash) {
    return res.status(400).json({ error: 'Backup is missing host credentials.' });
  }
  if (!hostPin || !bcrypt.compareSync(String(hostPin).trim(), host.pinHash)) {
    return res.status(401).json({ error: 'Incorrect Host PIN for this room backup.' });
  }
  if (rooms.has(code)) {
    return res.status(409).json({ error: `Room "${code}" is already active on the server.` });
  }

  backup.code = code;
  rooms.set(code, backup);
  await saveRooms(true, code);

  const token = createToken(code, host);
  res.json({
    token,
    roomCode: code,
    state: buildClientState(backup, host.id)
  });
});

// Optional external cron trigger for daily dare reminders (requires REMINDER_CRON_SECRET)
app.post('/api/reminders/run', async (req, res) => {
  const configuredSecret = (process.env.REMINDER_CRON_SECRET || '').trim();
  if (!configuredSecret) {
    return res.status(403).json({ error: 'External reminder trigger is disabled (set REMINDER_CRON_SECRET to enable).' });
  }
  const authHeader = String(req.headers.authorization || '');
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const providedSecret = String(req.headers['x-cron-secret'] || bearerToken || '').trim();
  if (providedSecret !== configuredSecret) {
    return res.status(401).json({ error: 'Invalid reminder cron secret.' });
  }

  const targetCode = req.body?.roomCode ? sanitizeRoomCode(req.body.roomCode) : null;
  const target = ['both', 'ma', 'child'].includes(req.body?.target) ? req.body.target : 'both';
  const targetRooms = targetCode
    ? [rooms.get(targetCode)].filter((r) => r && r.phase === 'playing')
    : Array.from(rooms.values()).filter((r) => r && r.phase === 'playing' && !r.isDemoRoom);

  const results = [];
  for (const room of targetRooms) {
    const out = await dispatchRoomDareReminders(room, { target, source: 'auto' });
    results.push({ roomCode: room.code, ...out });
  }

  res.json({ ok: true, roomsProcessed: results.length, results });
});

// ==========================================
// SOCKET.IO REAL-TIME ENGINE
// ==========================================

io.use((socket, next) => {
  const token = socket.handshake.auth && socket.handshake.auth.token;
  if (!token) return next(new Error('Unauthorized'));
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const room = rooms.get(decoded.roomCode);
    if (!room) return next(new Error('Room not found'));
    const player = findPlayer(room, decoded.playerId);
    if (!player) return next(new Error('Player not found'));
    socket.roomCode = room.code;
    socket.playerId = player.id;
    next();
  } catch (err) {
    next(new Error('Invalid token'));
  }
});

io.on('connection', (socket) => {
  const room = rooms.get(socket.roomCode);
  if (!room) {
    socket.disconnect();
    return;
  }

  socket.join(room.code);
  socketSessions.set(socket.id, { roomCode: room.code, playerId: socket.playerId });
  getOnlinePlayerSet(room.code).add(socket.playerId);

  broadcastRoomState(room);

  // Update wishlist / gift hints & Instagram handle
  socket.on('update_wishlist', (wishlist) => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    const p = findPlayer(r, socket.playerId);
    if (!p) return;

    if (wishlist && wishlist.instagramHandle !== undefined) {
      const cleanIg = normalizeInstagramHandle(wishlist.instagramHandle);
      if (cleanIg && !isValidInstagramHandle(cleanIg)) {
        return socket.emit('toast', { type: 'error', message: 'Invalid Instagram username format.' });
      }
      if (cleanIg) p.instagramHandle = cleanIg;
    }

    p.wishlist = {
      favoriteColor: String(wishlist?.favoriteColor || '').trim().slice(0, 60),
      favoriteSnack: String(wishlist?.favoriteSnack || '').trim().slice(0, 60),
      hobbies: String(wishlist?.hobbies || '').trim().slice(0, 100),
      avoid: String(wishlist?.avoid || '').trim().slice(0, 80)
    };
    saveRooms(false, r.code);
    broadcastRoomState(r);
    socket.emit('toast', { type: 'success', message: 'Profile & gift hints updated! Your Chris Ma will see them.' });
  });

  // Add a Demo Bot in lobby (Host only)
  socket.on('add_bot', () => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.hostId !== socket.playerId || r.phase !== 'lobby') return;
    if (r.players.length >= 40) return;

    const botPool = [
      { name: 'Samira', avatar: '🐼', ig: 'samira.demo', color: 'Lavender', snack: 'KitKat', hobbies: 'Music' },
      { name: 'Rohan', avatar: '🦊', ig: 'rohan.demo', color: 'Red', snack: 'Spicy Chips', hobbies: 'Cricket' },
      { name: 'Maya', avatar: '🦄', ig: 'maya.demo', color: 'Mint', snack: 'Chocolate', hobbies: 'Art' },
      { name: 'Kabir', avatar: '🦁', ig: 'kabir.demo', color: 'Gold', snack: 'Oreo Shake', hobbies: 'Chess' },
      { name: 'Zoya', avatar: '⛄', ig: 'zoya.demo', color: 'Sky Blue', snack: 'Brownies', hobbies: 'Books' },
      { name: 'Arjun', avatar: '🦌', ig: 'arjun.demo', color: 'Emerald', snack: 'Cold Coffee', hobbies: 'Gaming' }
    ];
    const usedNames = new Set(r.players.map((p) => p.name.toLowerCase()));
    const pick = botPool.find((b) => !usedNames.has(b.name.toLowerCase())) || {
      name: `Elf-${r.players.length + 1}`,
      avatar: '🧝',
      ig: `elf${r.players.length + 1}.demo`,
      color: 'Festive Gold',
      snack: 'Candy Cane',
      hobbies: 'Party Games'
    };

    const bot = {
      id: 'bot_' + uuidv4().slice(0, 8),
      name: pick.name,
      avatar: pick.avatar,
      instagramHandle: pick.ig,
      pinHash: '',
      isBot: true,
      xp: typeof r.defaultStartingXp === 'number' ? r.defaultStartingXp : 50,
      wishlist: {
        favoriteColor: pick.color,
        favoriteSnack: pick.snack,
        hobbies: pick.hobbies,
        avoid: 'Nothing!'
      },
      joinedAt: new Date().toISOString()
    };

    r.players.push(bot);
    pushFeedItem(r, {
      type: 'join',
      icon: '🤖',
      text: `${bot.avatar} ${bot.name} (AI Player) joined the lobby!`
    });
    saveRooms(false, r.code);
    broadcastRoomState(r);
  });

  // Add a real participant directly from Lobby (Host only)
  socket.on('add_participant', async ({ name, instagramHandle, pin, avatar } = {}) => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the room host can add participants!' });
    }
    if (r.phase !== 'lobby') {
      return socket.emit('toast', { type: 'error', message: 'Stop the game first to add participants in the Lobby.' });
    }
    if (r.players.length >= 40) {
      return socket.emit('toast', { type: 'error', message: 'Room is full (max 40 players).' });
    }

    const cleanName = String(name || '').trim().slice(0, 24);
    if (!cleanName) {
      return socket.emit('toast', { type: 'error', message: 'Participant display name is required.' });
    }
    const duplicate = r.players.some((p) => p.name.toLowerCase() === cleanName.toLowerCase());
    if (duplicate) {
      return socket.emit('toast', { type: 'error', message: `A participant named "${cleanName}" is already in this room.` });
    }

    const cleanIg = normalizeInstagramHandle(instagramHandle);
    if (!isValidInstagramHandle(cleanIg)) {
      return socket.emit('toast', { type: 'error', message: 'Please enter a valid Instagram username for the participant.' });
    }

    const cleanPin = String(pin || '').trim();
    if (cleanPin.length < 4) {
      return socket.emit('toast', { type: 'error', message: 'Secret PIN must be at least 4 characters.' });
    }

    const safeAvatar = String(avatar || '🧝').trim().slice(0, 8) || '🧝';
    const newPlayer = {
      id: 'plr_' + uuidv4().slice(0, 8),
      name: cleanName,
      avatar: safeAvatar,
      instagramHandle: cleanIg,
      pinHash: bcrypt.hashSync(cleanPin, 8),
      isBot: false,
      xp: typeof r.defaultStartingXp === 'number' ? r.defaultStartingXp : 50,
      daresCompleted: 0,
      daresAssigned: 0,
      alternateDaresUsed: 0,
      hasPeeked: false,
      wishlist: {
        favoriteColor: '',
        favoriteSnack: '',
        hobbies: '',
        avoid: ''
      },
      joinedAt: new Date().toISOString()
    };

    r.players.push(newPlayer);
    pushFeedItem(r, {
      type: 'join',
      icon: '✨',
      text: `${newPlayer.avatar} ${newPlayer.name} (@${newPlayer.instagramHandle}) was added to the lobby by the host!`
    });

    await saveRooms(true, r.code);
    broadcastRoomState(r);
    socket.emit('participant_added', { id: newPlayer.id, name: newPlayer.name });
    socket.emit('toast', { type: 'success', message: `Added ${newPlayer.name} to the lobby!` });
  });

  // Remove player from lobby (Host only)
  socket.on('remove_player', ({ targetId }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.hostId !== socket.playerId || r.phase !== 'lobby') return;
    if (targetId === r.hostId) return;

    const target = findPlayer(r, targetId);
    if (!target) return;

    r.players = r.players.filter((p) => p.id !== targetId);
    getOnlinePlayerSet(r.code).delete(targetId);

    for (const [sockId, session] of socketSessions.entries()) {
      if (session.roomCode === r.code && session.playerId === targetId) {
        const targetSock = io.sockets.sockets.get(sockId);
        if (targetSock) {
          targetSock.emit('removed_from_room', { roomCode: r.code });
          targetSock.disconnect(true);
        }
        socketSessions.delete(sockId);
      }
    }

    pushFeedItem(r, {
      type: 'system',
      icon: '👋',
      text: `${target.avatar} ${target.name} was removed from the lobby by the host.`
    });

    saveRooms(true, r.code);
    broadcastRoomState(r);
    socket.emit('toast', { type: 'info', message: `Removed ${target.name} from the lobby.` });
  });

  // Draw Chits & Start Game (Host only)
  socket.on('draw_chits', () => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the room host can draw chits!' });
    }
    if (r.phase !== 'lobby') return;
    if (r.players.length < 3) {
      return socket.emit('toast', { type: 'error', message: 'Need at least 3 players to draw chits! Invite friends or add AI players.' });
    }

    // Single Hamiltonian Cycle derangement:
    // Ensures NO ONE gets themselves, NO 2-person mutual loops, and same-starting-letter names aren't paired!
    const { assignments, collisions } = buildShuffledAssignments(r.players);

    r.assignments = assignments;
    r.pickMode = 'random';
    r.seasonStartedAt = new Date().toISOString();
    r.phase = 'playing';
    r.tasks = [];
    r.secretThreads = {};
    r.guesses = {};
    r.awards = [];
    r.lastAutoReminderSlot = null;
    r.lastAutoReminderDate = null;
    r.lastReminderRunAt = null;
    r.lastReminderSummary = null;
    r.players.forEach((p) => {
      p.hasPeeked = false;
      p.alternateDaresUsed = 0;
      p.daresCompleted = 0;
      p.daresAssigned = 0;
    });

    pushFeedItem(r, {
      type: 'draw',
      icon: '✉️',
      text: `Chits drawn & locked until Christmas! Everyone now has their permanent Chris Child for the season!`
    });

    saveRooms(true, r.code);
    broadcastRoomState(r);
    io.to(r.code).emit('chits_drawn_event', { roundNumber: r.roundNumber });
    if (collisions > 0) {
      socket.emit('toast', {
        type: 'info',
        message: `Too many participants share the same starting letter to avoid every match — minimized to ${collisions} same-letter pair(s).`
      });
    }
    notifyChrisMasInApp(r);
    triggerBotStartupActions(r);
    onboardRoomParticipantsOnDraw(r, r.hostId, { sendWelcomeDMs: true });
  });

  // Start Manual Pick Mode (Each player picks their Chris Child ONCE and keeps them till Christmas)
  socket.on('start_manual_pick', () => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the room host can start the season!' });
    }
    if (r.phase !== 'lobby') return;
    if (r.players.length < 3) {
      return socket.emit('toast', { type: 'error', message: 'Need at least 3 players to start! Invite friends or add AI players.' });
    }

    r.assignments = {};
    r.pickMode = 'manual';
    r.seasonStartedAt = new Date().toISOString();
    r.phase = 'playing';
    r.tasks = [];
    r.secretThreads = {};
    r.guesses = {};
    r.awards = [];
    r.lastAutoReminderSlot = null;
    r.lastAutoReminderDate = null;
    r.lastReminderRunAt = null;
    r.lastReminderSummary = null;
    r.players.forEach((p) => {
      p.hasPeeked = false;
      p.alternateDaresUsed = 0;
      p.daresCompleted = 0;
      p.daresAssigned = 0;
    });

    pushFeedItem(r, {
      type: 'draw',
      icon: '🔒',
      text: `Season opened! Everyone can now choose their Chris Child ONCE — locked until Christmas!`
    });

    saveRooms(true, r.code);
    broadcastRoomState(r);
    io.to(r.code).emit('chits_drawn_event', { roundNumber: r.roundNumber, pickMode: 'manual' });
    onboardRoomParticipantsOnDraw(r, r.hostId, { sendWelcomeDMs: false });
  });

  // Host fetches current Chris Ma -> Chris Child pairings for editing
  socket.on('get_host_assignments', () => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the room host can view or change pairings!' });
    }
    if (r.phase !== 'playing') {
      return socket.emit('toast', { type: 'error', message: 'Start the game first before editing pairings.' });
    }
    socket.emit('host_assignments', {
      assignments: { ...(r.assignments || {}) },
      pickMode: r.pickMode || 'random'
    });
  });

  // Host updates Chris Ma <-> Chris Child pairings during an active game
  socket.on('update_assignments', ({ assignments, notifyViaDm = true } = {}) => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the room host can change pairings!' });
    }
    if (r.phase !== 'playing') {
      return socket.emit('toast', { type: 'error', message: 'Pairings can only be changed while a game is in progress.' });
    }
    if (!assignments || typeof assignments !== 'object') {
      return socket.emit('toast', { type: 'error', message: 'Invalid pairings payload.' });
    }

    const playerIds = new Set(r.players.map((p) => p.id));
    const nextAssignments = {};
    const usedChildren = new Set();

    for (const p of r.players) {
      const targetChildId = String(assignments[p.id] || '').trim();
      if (!playerIds.has(targetChildId)) {
        return socket.emit('toast', { type: 'error', message: `Please select a valid Chris Child for ${p.name}.` });
      }
      if (targetChildId === p.id) {
        return socket.emit('toast', { type: 'error', message: `${p.name} cannot be assigned as their own Chris Child.` });
      }
      if (usedChildren.has(targetChildId)) {
        const dupChild = findPlayer(r, targetChildId);
        return socket.emit('toast', {
          type: 'error',
          message: `${dupChild ? dupChild.name : 'A participant'} is assigned more than once. Each player must have exactly one Chris Ma.`
        });
      }
      usedChildren.add(targetChildId);
      nextAssignments[p.id] = targetChildId;
    }

    const prevAssignments = r.assignments || {};
    const prevMaByChild = {};
    for (const [maId, childId] of Object.entries(prevAssignments)) {
      if (childId) prevMaByChild[childId] = maId;
    }
    const nextMaByChild = {};
    for (const [maId, childId] of Object.entries(nextAssignments)) {
      nextMaByChild[childId] = maId;
    }

    const changedMaIds = r.players
      .map((p) => p.id)
      .filter((maId) => prevAssignments[maId] !== nextAssignments[maId]);
    const changedChildIds = r.players
      .map((p) => p.id)
      .filter((childId) => prevMaByChild[childId] !== nextMaByChild[childId]);

    if (changedMaIds.length === 0 && changedChildIds.length === 0) {
      return socket.emit('toast', { type: 'info', message: 'No pairing changes were made.' });
    }

    const changedMaSet = new Set(changedMaIds);
    const changedChildSet = new Set(changedChildIds);

    r.assignments = nextAssignments;
    r.players.forEach((p) => {
      if (changedMaSet.has(p.id)) {
        p.hasPeeked = false;
      }
    });

    if (r.secretThreads) {
      for (const childId of changedChildSet) {
        delete r.secretThreads[childId];
      }
    }
    if (r.guesses) {
      for (const childId of changedChildSet) {
        delete r.guesses[childId];
      }
    }
    r.tasks = (r.tasks || []).filter(
      (t) => !changedMaSet.has(t.maId) && !changedChildSet.has(t.childId)
    );

    pushFeedItem(r, {
      type: 'system',
      icon: '🔀',
      text: `Host updated Chris Ma ↔ Chris Child pairings for ${changedMaIds.length} participant${changedMaIds.length === 1 ? '' : 's'}!`
    });

    saveRooms(true, r.code);
    broadcastRoomState(r);

    socket.emit('assignments_updated', { changedCount: changedMaIds.length });
    socket.emit('toast', {
      type: 'success',
      message: `Updated pairings for ${changedMaIds.length} participant${changedMaIds.length === 1 ? '' : 's'}!`
    });

    const dareRule =
      DARE_COOLDOWN_HOURS > 0
        ? `Send 1 dare every ${DARE_COOLDOWN_HOURS}h`
        : 'Send secret dares anytime';
    for (const maId of changedMaIds) {
      const ma = findPlayer(r, maId);
      const child = findPlayer(r, nextAssignments[maId]);
      if (!ma || !child || ma.isBot) continue;
      const childHandlePart =
        child.instagramHandle && !child.isBot ? ` (@${child.instagramHandle})` : '';
      emitToPlayer(r.code, ma.id, 'secret_ping', {
        title: `Updated Chris Child: ${child.name} 🎭`,
        body: `The host updated pairings. You are now Chris Ma to ${child.name}${childHandlePart}. Rules: Keep it secret until Christmas, ${dareRule}, budget: ${r.budget || 'Fun & Thoughtful'}.`
      });
    }

    if (notifyViaDm && changedMaIds.length > 0) {
      onboardRoomParticipantsOnDraw(r, r.hostId, {
        sendWelcomeDMs: true,
        onlyPlayerIds: changedMaIds
      });
    }
  });

  // Player locks in their ONE-TIME Chris Child choice until Christmas
  socket.on('pick_my_child', ({ childId }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing' || r.pickMode !== 'manual') return;

    const me = findPlayer(r, socket.playerId);
    if (!me) return;

    if (r.assignments[me.id]) {
      return socket.emit('toast', {
        type: 'error',
        message: 'Your Chris Child is already locked until Christmas and cannot be changed!'
      });
    }

    if (!childId || childId === me.id) {
      return socket.emit('toast', { type: 'error', message: 'You cannot pick yourself as your Chris Child!' });
    }

    const child = findPlayer(r, childId);
    if (!child) {
      return socket.emit('toast', { type: 'error', message: 'Selected player not found.' });
    }

    const validTargets = getValidManualTargets(r, me.id);
    if (!validTargets.some((t) => t.id === child.id)) {
      return socket.emit('toast', {
        type: 'error',
        message: `${child.name} cannot be picked right now (either already claimed or reserved so everyone gets a valid Chris Child).`
      });
    }

    r.assignments[me.id] = child.id;
    me.hasPeeked = true;
    me.xp = (me.xp || 0) + 15;

    saveRooms(true, r.code);
    broadcastRoomState(r);
    socket.emit('toast', {
      type: 'success',
      message: `${child.name} is now locked as your Chris Child until Christmas! 🎄`
    });
    const childHandlePart =
      child.instagramHandle && !child.isBot ? ` (@${child.instagramHandle})` : '';
    const dareRule =
      DARE_COOLDOWN_HOURS > 0
        ? `Send 1 dare every ${DARE_COOLDOWN_HOURS}h`
        : 'Send secret dares anytime';
    emitToPlayer(r.code, me.id, 'secret_ping', {
      title: `Your Secret Chris Child: ${child.name} 🎭`,
      body: `Welcome! You are Chris Ma to ${child.name}${childHandlePart}. Rules: Keep it secret until Christmas, ${dareRule}, budget: ${r.budget || 'Fun & Thoughtful'}.`
    });

    dispatchWelcomeInstagramDM(r, me, child, { notifyOnResult: false });
  });

  // Mark chit as peeked
  socket.on('mark_peeked', () => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    const p = findPlayer(r, socket.playerId);
    if (!p) return;
    if (!p.hasPeeked) {
      p.hasPeeked = true;
      p.xp = (p.xp || 0) + 15;
      saveRooms(false, r.code);
      broadcastRoomState(r);
    }
  });

  async function dispatchDareInstagramDM(roomObj, childPlayer, dareObj, notifyMaId) {
    dareObj.igStatus = 'sending';
    dareObj.igTargetHandle = childPlayer.instagramHandle || '';
    dareObj.igDetail = 'Sending Instagram DM from @' + getInstagramStatus().officialHandle + '...';
    saveRooms(false, roomObj.code);
    broadcastRoomState(roomObj);

    const result = await sendDareDM({
      roomName: roomObj.name,
      roomCode: roomObj.code,
      childName: childPlayer.name,
      childHandle: childPlayer.instagramHandle,
      isBot: !!childPlayer.isBot,
      dareTitle: dareObj.title,
      dayLabel: dareObj.dayLabel,
      xpReward: dareObj.xpReward,
      isAlternate: !!dareObj.isAlternate,
      alternateDaresRemaining: Math.max(0, MAX_ALTERNATE_DARES - (childPlayer.alternateDaresUsed || 0))
    });

    const latestRoom = rooms.get(roomObj.code);
    if (!latestRoom) return;
    const targetDare = (latestRoom.tasks || []).find((t) => t.id === dareObj.id);
    if (!targetDare) return;

    targetDare.igStatus = result.status;
    targetDare.igDetail = result.detail;
    targetDare.igTargetHandle = childPlayer.instagramHandle || '';
    saveRooms(false, latestRoom.code);
    broadcastRoomState(latestRoom);

    if (notifyMaId) {
      if (result.status === 'sent') {
        emitToPlayer(latestRoom.code, notifyMaId, 'toast', {
          type: 'success',
          message: `Instagram DM sent from @${getInstagramStatus().officialHandle} to @${childPlayer.instagramHandle}!`
        });
      } else if (result.status === 'failed') {
        emitToPlayer(latestRoom.code, notifyMaId, 'toast', {
          type: 'error',
          message: `IG DM failed for @${childPlayer.instagramHandle}: ${result.detail}`
        });
      }
    }
  }

  const HOST_OUTCOME_DM_CONFIG = {
    completed: {
      statusKey: 'completionIgStatus',
      handleKey: 'completionIgTargetHandle',
      detailKey: 'completionIgDetail',
      sendingDetail: (officialHandle) => `Sending completion Instagram DM from @${officialHandle}...`,
      send: sendDareCompletedDM,
      sentToast: (officialHandle, target) => `Completion DM sent from @${officialHandle} to @${target}! 🎉`,
      failedToast: (target, detail) => `Completion IG DM failed for @${target}: ${detail}`,
      dryRunToast: (target) => `Dare verified! Completion DM previewed for @${target}.`,
      skippedToast: (detail) => `Dare verified! (${detail})`
    },
    redo: {
      statusKey: 'redoIgStatus',
      handleKey: 'redoIgTargetHandle',
      detailKey: 'redoIgDetail',
      sendingDetail: (officialHandle) => `Sending redo Instagram DM from @${officialHandle}...`,
      send: sendDareRedoDM,
      sentToast: (officialHandle, target) => `Redo DM sent from @${officialHandle} to @${target}! 🔄`,
      failedToast: (target, detail) => `Redo IG DM failed for @${target}: ${detail}`,
      dryRunToast: (target) => `Dare sent back for redo! Redo DM previewed for @${target}.`,
      skippedToast: (detail) => `Dare sent back for redo! (${detail})`
    }
  };

  async function dispatchHostDareOutcomeInstagramDM(roomObj, childPlayer, dareObj, notifyHostId, outcome) {
    const cfg = HOST_OUTCOME_DM_CONFIG[outcome];
    if (!cfg) return;

    const officialHandle = getInstagramStatus().officialHandle;
    dareObj[cfg.statusKey] = 'sending';
    dareObj[cfg.handleKey] = childPlayer.instagramHandle || '';
    dareObj[cfg.detailKey] = cfg.sendingDetail(officialHandle);
    saveRooms(false, roomObj.code);
    broadcastRoomState(roomObj);

    const result = await cfg.send({
      roomName: roomObj.name,
      roomCode: roomObj.code,
      childName: childPlayer.name,
      childHandle: childPlayer.instagramHandle,
      isBot: !!childPlayer.isBot,
      dareTitle: dareObj.title,
      dayLabel: dareObj.dayLabel,
      xpReward: dareObj.xpReward,
      hostFeedback: dareObj.maFeedback || ''
    });

    const latestRoom = rooms.get(roomObj.code);
    if (!latestRoom) return;
    const targetDare = (latestRoom.tasks || []).find((t) => t.id === dareObj.id);
    if (!targetDare) return;

    targetDare[cfg.statusKey] = result.status;
    targetDare[cfg.detailKey] = result.detail;
    targetDare[cfg.handleKey] = childPlayer.instagramHandle || '';
    saveRooms(false, latestRoom.code);
    broadcastRoomState(latestRoom);

    if (notifyHostId) {
      const targetLabel = childPlayer.instagramHandle || childPlayer.name;
      if (result.status === 'sent') {
        emitToPlayer(latestRoom.code, notifyHostId, 'toast', {
          type: 'success',
          message: cfg.sentToast(getInstagramStatus().officialHandle, childPlayer.instagramHandle)
        });
      } else if (result.status === 'failed') {
        emitToPlayer(latestRoom.code, notifyHostId, 'toast', {
          type: 'error',
          message: cfg.failedToast(childPlayer.instagramHandle, result.detail)
        });
      } else if (result.status === 'dry_run') {
        emitToPlayer(latestRoom.code, notifyHostId, 'toast', {
          type: 'info',
          message: cfg.dryRunToast(targetLabel)
        });
      } else if (result.status === 'skipped') {
        emitToPlayer(latestRoom.code, notifyHostId, 'toast', {
          type: 'info',
          message: cfg.skippedToast(result.detail)
        });
      }
    }
  }

  function dispatchDareCompletedInstagramDM(roomObj, childPlayer, dareObj, notifyHostId) {
    return dispatchHostDareOutcomeInstagramDM(roomObj, childPlayer, dareObj, notifyHostId, 'completed');
  }

  function dispatchDareRedoInstagramDM(roomObj, childPlayer, dareObj, notifyHostId) {
    return dispatchHostDareOutcomeInstagramDM(roomObj, childPlayer, dareObj, notifyHostId, 'redo');
  }

  // Chris Ma assigns a Secret Dare to their Chris Child (or fulfills an alternate dare request)
  socket.on('assign_dare', ({ title, dayLabel, xpReward }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;

    const ma = findPlayer(r, socket.playerId);
    const childId = r.assignments[socket.playerId];
    const child = findPlayer(r, childId);
    if (!ma || !child) return;

    const pendingAltTask = (r.tasks || []).find(
      (t) => t.maId === ma.id && t.childId === child.id && t.status === 'alternate_requested'
    );

    const cooldown = getDareCooldownInfo(r, ma.id);
    if (cooldown.onCooldown && !pendingAltTask) {
      return socket.emit('toast', {
        type: 'error',
        message: `Daily dare cooldown active! Next dare unlocks in ${formatRemainingDuration(cooldown.remainingMs)}.`
      });
    }

    const cleanTitle = String(title || '').trim().slice(0, 180);
    if (!cleanTitle) {
      return socket.emit('toast', { type: 'error', message: 'Please write a dare or pick one from the roulette!' });
    }

    const nowIso = new Date().toISOString();
    const allowedXP = [25, 50, 100].includes(Number(xpReward)) ? Number(xpReward) : 50;
    const dare = {
      id: 'task_' + uuidv4().slice(0, 8),
      maId: ma.id,
      childId: child.id,
      title: cleanTitle,
      dayLabel:
        String(dayLabel || (pendingAltTask ? pendingAltTask.dayLabel : 'Secret Dare') || 'Secret Dare')
          .trim()
          .slice(0, 24) || 'Secret Dare',
      xpReward: allowedXP,
      status: 'pending',
      proofNote: '',
      maFeedback: '',
      isAlternate: Boolean(pendingAltTask),
      replacedTaskId: pendingAltTask ? pendingAltTask.id : null,
      cooldownBaseAt: pendingAltTask ? pendingAltTask.cooldownBaseAt || pendingAltTask.createdAt : nowIso,
      igStatus: 'sending',
      igTargetHandle: child.instagramHandle || '',
      igDetail: '',
      createdAt: nowIso,
      updatedAt: nowIso
    };

    if (pendingAltTask) {
      pendingAltTask.status = 'replaced';
      pendingAltTask.replacedAt = nowIso;
      pendingAltTask.replacedByTaskId = dare.id;
      pendingAltTask.updatedAt = nowIso;
    } else {
      ma.daresAssigned = (ma.daresAssigned || 0) + 1;
      ma.xp = (ma.xp || 0) + 10;
    }

    r.tasks.push(dare);

    pushFeedItem(r, {
      type: 'dare_assigned',
      icon: pendingAltTask ? '🔄' : '🎭',
      text: pendingAltTask
        ? `Someone's Secret Chris Ma sent an alternate ${allowedXP} XP dare to ${child.name}!`
        : `Someone's Secret Chris Ma just sent a ${allowedXP} XP dare to ${child.name}!`
    });

    saveRooms(false, r.code);
    broadcastRoomState(r);
    emitToPlayer(r.code, child.id, 'secret_ping', {
      title: pendingAltTask ? 'Alternate Dare from Your Chris Ma! 🔄' : 'New Dare from Your Chris Ma! 🎭',
      body: cleanTitle
    });

    // Dispatch Instagram DM from our official Chris Ma Chris Child account
    dispatchDareInstagramDM(r, child, dare, ma.id);

    // If Chris Child is a demo bot, bot completes it after 2.5s!
    if (child.isBot) {
      setTimeout(() => {
        const cur = rooms.get(r.code);
        if (!cur || cur.phase !== 'playing') return;
        const t = cur.tasks.find((x) => x.id === dare.id);
        if (!t || t.status !== 'pending') return;
        t.status = 'submitted';
        t.proofNote = `Done!! ${child.avatar} Check me out, Chris Ma!`;
        t.updatedAt = new Date().toISOString();
        pushFeedItem(cur, {
          type: 'dare_submitted',
          icon: '⚡',
          text: `${child.avatar} ${child.name} completed a dare from their Chris Ma!`
        });
        saveRooms(false, cur.code);
        broadcastRoomState(cur);
      }, 2500);
    }
  });

  // Retry Instagram DM delivery for an assigned dare
  socket.on('retry_ig_dm', ({ taskId }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    const task = r.tasks.find((t) => t.id === taskId && t.maId === socket.playerId);
    if (!task) return;
    const child = findPlayer(r, task.childId);
    if (!child) return;
    dispatchDareInstagramDM(r, child, task, socket.playerId);
  });

  // Host retries completion Instagram DM for a verified dare
  socket.on('retry_completion_ig_dm', ({ taskId }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing' || r.hostId !== socket.playerId) return;
    const task = r.tasks.find((t) => t.id === taskId && t.status === 'approved');
    if (!task) return;
    const child = findPlayer(r, task.childId);
    if (!child) return;
    dispatchDareCompletedInstagramDM(r, child, task, socket.playerId);
  });

  // Host retries redo Instagram DM for a sent-back dare
  socket.on('retry_redo_ig_dm', ({ taskId }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing' || r.hostId !== socket.playerId) return;
    const task = r.tasks.find((t) => t.id === taskId && t.status === 'pending' && t.redoRequestedAt);
    if (!task) return;
    const child = findPlayer(r, task.childId);
    if (!child) return;
    dispatchDareRedoInstagramDM(r, child, task, socket.playerId);
  });

  // Resend Welcome & Chris Child assignment DM to the requesting player
  socket.on('resend_my_welcome_dm', () => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    const me = findPlayer(r, socket.playerId);
    if (!me || me.isBot) return;
    const childId = r.assignments ? r.assignments[me.id] : null;
    const child = childId ? findPlayer(r, childId) : null;
    if (!child) {
      return socket.emit('toast', { type: 'error', message: 'Pick your Chris Child first before resending your welcome DM!' });
    }
    if (!me.instagramHandle) {
      return socket.emit('toast', { type: 'error', message: 'Add your Instagram @username in My Gift Hints first!' });
    }
    const now = Date.now();
    if (me.lastWelcomeResendAt && now - me.lastWelcomeResendAt < 15000) {
      return socket.emit('toast', { type: 'info', message: 'Please wait a few seconds before resending again.' });
    }
    me.lastWelcomeResendAt = now;
    socket.emit('toast', { type: 'info', message: `Sending welcome IG DM to @${me.instagramHandle}...` });
    dispatchWelcomeInstagramDM(r, me, child, { notifyOnResult: true });
  });

  // Host triggers welcome IG DM onboarding again for all assigned participants
  socket.on('resend_all_welcome_dms', () => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.hostId !== socket.playerId || r.phase !== 'playing') return;
    const now = Date.now();
    if (r.lastBulkWelcomeResendAt && now - r.lastBulkWelcomeResendAt < 30000) {
      return socket.emit('toast', { type: 'info', message: 'Please wait 30 seconds before resending to the whole room again.' });
    }
    r.lastBulkWelcomeResendAt = now;
    socket.emit('toast', { type: 'info', message: 'Resending welcome IG DMs & follow requests to participants...' });
    onboardRoomParticipantsOnDraw(r, r.hostId, { sendWelcomeDMs: true });
  });

  // Host triggers dare reminder DMs (to Chris Mas who haven't sent today's dare & Chris Children who haven't completed today's dare)
  socket.on('send_dare_reminders', ({ target } = {}) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.hostId !== socket.playerId || r.phase !== 'playing') return;
    const cleanTarget = ['both', 'ma', 'child'].includes(target) ? target : 'both';
    const { maReminders, childReminders } = getPendingDareReminders(r);
    const pendingCount =
      cleanTarget === 'ma'
        ? maReminders.length
        : cleanTarget === 'child'
          ? childReminders.length
          : maReminders.length + childReminders.length;

    if (pendingCount === 0) {
      const msg =
        cleanTarget === 'ma'
          ? 'All Chris Mas have already sent today\'s dare! 🎉'
          : cleanTarget === 'child'
            ? 'All Chris Children have already completed today\'s dare! 🎉'
            : 'Everyone is caught up! All Chris Mas sent their dare and all Chris Children completed today\'s dare! 🎉';
      return socket.emit('toast', { type: 'success', message: msg });
    }

    const now = Date.now();
    if (!r.lastManualReminderByTarget) r.lastManualReminderByTarget = {};
    const lastSentAt = r.lastManualReminderByTarget[cleanTarget] || 0;
    const cooldownMs = 20 * 1000;
    if (lastSentAt && now - lastSentAt < cooldownMs) {
      const waitSecs = Math.ceil((cooldownMs - (now - lastSentAt)) / 1000);
      return socket.emit('toast', {
        type: 'info',
        message: `Please wait ${waitSecs}s before sending that reminder again.`
      });
    }
    r.lastManualReminderByTarget[cleanTarget] = now;
    socket.emit('toast', { type: 'info', message: 'Sending reminder DMs now...' });
    dispatchRoomDareReminders(r, { target: cleanTarget, source: 'manual', notifyHostId: r.hostId });
  });

  // Host manually syncs incoming Instagram DMs for "dare completed" replies
  socket.on('sync_ig_dare_replies', async () => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the room host can sync Instagram dare replies!' });
    }

    const now = Date.now();
    if (r.lastManualIgReplySyncAt && now - r.lastManualIgReplySyncAt < MANUAL_IG_REPLY_SYNC_COOLDOWN_MS) {
      const waitSecs = Math.ceil(
        (MANUAL_IG_REPLY_SYNC_COOLDOWN_MS - (now - r.lastManualIgReplySyncAt)) / 1000
      );
      return socket.emit('toast', {
        type: 'info',
        message: `Please wait ${waitSecs}s before checking IG replies again.`
      });
    }
    r.lastManualIgReplySyncAt = now;
    socket.emit('toast', { type: 'info', message: 'Checking Instagram DMs for "dare completed" & "alternate dare" replies...' });

    try {
      const result = await syncIncomingInstagramDareCompletions({ targetRoomCode: r.code });
      if (result.status === 'done') {
        const subCount = result.submittedCount || 0;
        const altCount = result.alternateRequestCount || 0;
        const parts = [];
        if (subCount > 0) parts.push(`${subCount} dare completion(s)`);
        if (altCount > 0) parts.push(`${altCount} alternate dare request(s)`);
        socket.emit('toast', {
          type: parts.length > 0 ? 'success' : 'info',
          message:
            parts.length > 0
              ? `Synced ${parts.join(' and ')} from Instagram DMs! 🔍`
              : 'Checked Instagram DMs — no new "dare completed" or "alternate dare" replies found.'
        });
      } else if (result.status === 'failed') {
        socket.emit('toast', { type: 'error', message: `Failed to check IG replies: ${result.detail}` });
      } else {
        socket.emit('toast', { type: 'info', message: result.detail });
      }
    } catch (err) {
      socket.emit('toast', { type: 'error', message: `Failed to check IG replies: ${err.message}` });
    }
  });

  // Chris Child submits dare completion (waits for Host verification)
  socket.on('submit_dare', ({ taskId, proofNote }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    const task = r.tasks.find((t) => t.id === taskId && t.childId === socket.playerId);
    if (!task || task.status !== 'pending') return;

    const child = findPlayer(r, socket.playerId);
    if (!child) return;

    const ok = submitDareCompletion(r, task, child, { proofNote, viaInstagram: false });
    if (ok) {
      socket.emit('toast', {
        type: 'info',
        message: 'Submitted! Waiting for the Host to verify your dare completion. 🔍'
      });
    }
  });

  // Chris Child requests an alternate dare (up to 3 times total)
  socket.on('request_alternate_dare', ({ taskId }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    const task = r.tasks.find((t) => t.id === taskId && t.childId === socket.playerId);
    if (!task) return;

    if (task.status === 'alternate_requested') {
      return socket.emit('toast', {
        type: 'info',
        message: 'Alternate dare already requested! Waiting for your Secret Chris Ma to send a new one.'
      });
    }
    if (task.status !== 'pending') return;

    const child = findPlayer(r, socket.playerId);
    if (!child) return;

    const res = requestAlternateDare(r, task, child, { viaInstagram: false });
    if (!res.ok) {
      if (res.reason === 'limit_reached') {
        return socket.emit('toast', {
          type: 'error',
          message: `You have already used all ${res.max}/${res.max} alternate dare requests!`
        });
      }
      return socket.emit('toast', {
        type: 'error',
        message: 'Could not request an alternate dare right now.'
      });
    }

    const remaining = Math.max(0, res.max - res.used);
    socket.emit('toast', {
      type: 'success',
      message: `Alternate dare requested! Your Chris Ma has been notified via DM (${remaining}/${res.max} requests left). 🔄`
    });
  });

  function applyTaskApproval(r, task, child, ma, feedback, nowIso) {
    task.status = 'approved';
    task.verifiedByHost = true;
    task.verifiedAt = nowIso;
    task.redoRequestedAt = null;
    task.redoIgStatus = '';
    task.redoIgTargetHandle = '';
    task.redoIgDetail = '';
    task.maFeedback = String(feedback || 'Verified by Host! Dare completed successfully! 🎉')
      .trim()
      .slice(0, 140);
    task.updatedAt = nowIso;
    child.daresCompleted = (child.daresCompleted || 0) + 1;
    child.xp = (child.xp || 0) + (Number(task.xpReward) || 0);
    if (ma) {
      ma.xp = (ma.xp || 0) + 15;
    }

    pushFeedItem(r, {
      type: 'dare_approved',
      taskId: task.id,
      icon: '🏆',
      text: `${child.avatar} ${child.name}'s dare was verified by the Host (+${task.xpReward} XP)!`
    });

    emitToPlayer(r.code, child.id, 'secret_ping', {
      title: `Dare Verified & Completed! +${task.xpReward} XP 🏆`,
      body: task.maFeedback
    });
  }

  function revertTaskApproval(r, task, child, ma) {
    child.daresCompleted = Math.max(0, (child.daresCompleted || 0) - 1);
    child.xp = Math.max(0, (child.xp || 0) - (Number(task.xpReward) || 0));
    if (ma) {
      ma.xp = Math.max(0, (ma.xp || 0) - 15);
    }
    if (Array.isArray(r.publicFeed)) {
      r.publicFeed = r.publicFeed.filter((f) => !(f.type === 'dare_approved' && f.taskId === task.id));
    }
    task.verifiedByHost = false;
    task.verifiedAt = null;
    task.completionIgStatus = '';
    task.completionIgTargetHandle = '';
    task.completionIgDetail = '';
  }

  function applyTaskRedo(r, task, child, feedback, nowIso, { isEdit = false } = {}) {
    const defaultNote = isEdit
      ? 'Host updated verification: needs another try! 😄'
      : 'Host needs clearer proof — try again! 😄';
    task.status = 'pending';
    task.redoRequestedAt = nowIso;
    task.maFeedback = String(feedback || defaultNote)
      .trim()
      .slice(0, 140);
    task.updatedAt = nowIso;

    emitToPlayer(r.code, child.id, 'secret_ping', {
      title: isEdit
        ? 'Host updated dare status: Redo needed 😄'
        : 'Host sent your dare back for another try 😄',
      body: task.maFeedback
    });
  }

  function processHostDareVerification(r, { taskId, decision, feedback }) {
    const task = r.tasks.find((t) => t.id === taskId);
    if (!task) return;

    const child = findPlayer(r, task.childId);
    const ma = findPlayer(r, task.maId);
    if (!child) return;
    const nowIso = new Date().toISOString();

    if (decision === 'approve') {
      if (task.status !== 'submitted') return;
      applyTaskApproval(r, task, child, ma, feedback, nowIso);
      saveRooms(false, r.code);
      broadcastRoomState(r);
      dispatchDareCompletedInstagramDM(r, child, task, r.hostId);
    } else if (decision === 'retry') {
      if (task.status !== 'submitted') return;
      applyTaskRedo(r, task, child, feedback, nowIso);
      saveRooms(false, r.code);
      broadcastRoomState(r);
      dispatchDareRedoInstagramDM(r, child, task, r.hostId);
    }
  }

  function processHostDareVerificationEdit(r, actorSocket, { taskId, decision, feedback }) {
    if (!['approve', 'retry', 'pending_review'].includes(decision)) return;
    const task = r.tasks.find((t) => t.id === taskId);
    if (!task) return;

    const wasApproved = task.status === 'approved' && Boolean(task.verifiedByHost);
    const wasRedo = task.status === 'pending' && Boolean(task.redoRequestedAt);
    if (!wasApproved && !wasRedo) {
      return actorSocket.emit('toast', {
        type: 'error',
        message: 'Only previously verified or redo dares can be edited here.'
      });
    }

    const child = findPlayer(r, task.childId);
    const ma = findPlayer(r, task.maId);
    if (!child) return;

    const nowIso = new Date().toISOString();
    const xpValue = Number(task.xpReward) || 0;

    if (decision === 'retry') {
      if (wasApproved) {
        revertTaskApproval(r, task, child, ma);
      }
      applyTaskRedo(r, task, child, feedback, nowIso, { isEdit: wasApproved });
      saveRooms(false, r.code);
      broadcastRoomState(r);
      actorSocket.emit('toast', {
        type: 'info',
        message: wasApproved
          ? `Changed ${child.name}'s dare to Needs Redo & reverted +${xpValue} XP.`
          : `Updated redo note for ${child.name}.`
      });
      dispatchDareRedoInstagramDM(r, child, task, r.hostId);
    } else if (decision === 'approve') {
      if (wasApproved) {
        task.maFeedback = String(feedback || 'Verified by Host! Dare completed successfully! 🎉')
          .trim()
          .slice(0, 140);
        task.updatedAt = nowIso;
        saveRooms(false, r.code);
        broadcastRoomState(r);
        actorSocket.emit('toast', {
          type: 'success',
          message: `Updated verification note for ${child.name}.`
        });
      } else {
        applyTaskApproval(r, task, child, ma, feedback, nowIso);
        saveRooms(false, r.code);
        broadcastRoomState(r);
        actorSocket.emit('toast', {
          type: 'success',
          message: `Changed ${child.name}'s dare to Verified & awarded +${xpValue} XP!`
        });
        dispatchDareCompletedInstagramDM(r, child, task, r.hostId);
      }
    } else if (decision === 'pending_review') {
      if (wasApproved) {
        revertTaskApproval(r, task, child, ma);
      } else {
        task.redoRequestedAt = null;
        task.redoIgStatus = '';
        task.redoIgTargetHandle = '';
        task.redoIgDetail = '';
      }
      task.status = 'submitted';
      task.maFeedback = '';
      task.updatedAt = nowIso;
      saveRooms(false, r.code);
      broadcastRoomState(r);
      actorSocket.emit('toast', {
        type: 'info',
        message: wasApproved
          ? `Moved ${child.name}'s dare back to Waiting Verification & reverted +${xpValue} XP.`
          : `Moved ${child.name}'s dare back to Waiting Verification.`
      });
    }
  }

  // Host verifies or sends back a submitted dare (and triggers completion DM on approval)
  socket.on('host_verify_dare', ({ taskId, decision, feedback }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the room host can verify dare completions!' });
    }
    processHostDareVerification(r, { taskId, decision, feedback });
  });

  // Host edits a previous dare verification decision (e.g. accidentally approved -> Needs Redo)
  socket.on('host_edit_dare_verification', ({ taskId, decision, feedback }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the room host can edit dare verifications!' });
    }
    processHostDareVerificationEdit(r, socket, { taskId, decision, feedback });
  });

  // Legacy review_dare routed through Host-only verification
  socket.on('review_dare', ({ taskId, decision, feedback }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the room host can verify dare completions!' });
    }
    processHostDareVerification(r, { taskId, decision, feedback });
  });

  // Anonymous 2-way Secret Messaging (Ma <-> Child)
  socket.on('send_secret_msg', ({ channel, text }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase === 'lobby') return;
    const cleanText = String(text || '').trim().slice(0, 350);
    if (!cleanText) return;

    const sender = findPlayer(r, socket.playerId);
    if (!sender) return;

    if (channel === 'to_child') {
      const childId = r.assignments[socket.playerId];
      const child = findPlayer(r, childId);
      if (!child) return;

      if (!r.secretThreads[childId]) r.secretThreads[childId] = [];
      r.secretThreads[childId].push({
        id: 'smsg_' + uuidv4().slice(0, 8),
        fromRole: 'ma',
        text: cleanText,
        timestamp: new Date().toISOString()
      });

      saveRooms(false, r.code);
      broadcastRoomState(r);
      emitToPlayer(r.code, childId, 'secret_ping', {
        title: 'Whisper from Your Secret Chris Ma 🎭',
        body: cleanText
      });

      if (child.isBot) {
        setTimeout(() => {
          const cur = rooms.get(r.code);
          if (!cur || cur.phase === 'lobby' || !cur.secretThreads || !cur.secretThreads[childId]) return;
          cur.secretThreads[childId].push({
            id: 'smsg_' + uuidv4().slice(0, 8),
            fromRole: 'child',
            text: BOT_CHILD_REPLIES[Math.floor(Math.random() * BOT_CHILD_REPLIES.length)],
            timestamp: new Date().toISOString()
          });
          saveRooms(false, cur.code);
          broadcastRoomState(cur);
        }, 1400);
      }
    } else if (channel === 'to_ma') {
      const maId = getMaOf(r, socket.playerId);
      const ma = findPlayer(r, maId);
      if (!ma) return;

      if (!r.secretThreads[socket.playerId]) r.secretThreads[socket.playerId] = [];
      r.secretThreads[socket.playerId].push({
        id: 'smsg_' + uuidv4().slice(0, 8),
        fromRole: 'child',
        text: cleanText,
        timestamp: new Date().toISOString()
      });

      saveRooms(false, r.code);
      broadcastRoomState(r);
      emitToPlayer(r.code, maId, 'secret_ping', {
        title: `Message from Your Chris Child (${sender.name}) 🎁`,
        body: cleanText
      });

      if (ma.isBot) {
        setTimeout(() => {
          const cur = rooms.get(r.code);
          if (!cur || cur.phase === 'lobby' || !cur.secretThreads || !cur.secretThreads[socket.playerId]) return;
          cur.secretThreads[socket.playerId].push({
            id: 'smsg_' + uuidv4().slice(0, 8),
            fromRole: 'ma',
            text: BOT_MA_REPLIES[Math.floor(Math.random() * BOT_MA_REPLIES.length)],
            timestamp: new Date().toISOString()
          });
          saveRooms(false, cur.code);
          broadcastRoomState(cur);
        }, 1400);
      }
    }
  });

  // Lock in Chris Ma Suspect Guess
  socket.on('lock_guess', ({ suspectId }) => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    if (suspectId === socket.playerId) return;
    const suspect = findPlayer(r, suspectId);
    if (!suspect) return;

    r.guesses[socket.playerId] = suspectId;
    saveRooms(false, r.code);
    broadcastRoomState(r);
    socket.emit('toast', { type: 'success', message: `Locked guess: You think ${suspect.name} is your Chris Ma! 🕵️` });
  });

  // Public Lounge Chat
  socket.on('send_chat', ({ text }) => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    const sender = findPlayer(r, socket.playerId);
    if (!sender) return;

    const clean = String(text || '').trim().slice(0, 400);
    if (!clean) return;

    const msg = {
      id: 'msg_' + uuidv4().slice(0, 8),
      senderId: sender.id,
      senderName: sender.name,
      senderAvatar: sender.avatar,
      text: clean,
      timestamp: new Date().toISOString()
    };

    r.chatMessages.push(msg);
    if (r.chatMessages.length > 100) r.chatMessages = r.chatMessages.slice(-100);
    saveRooms(false, r.code);
    io.to(r.code).emit('chat_message', msg);
  });

  socket.on('typing', ({ isTyping }) => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    const sender = findPlayer(r, socket.playerId);
    if (!sender) return;
    socket.to(r.code).emit('user_typing', {
      playerId: sender.id,
      name: sender.name,
      isTyping: !!isTyping
    });
  });

  // React to Public Feed Item
  socket.on('react_feed', ({ feedId, emoji }) => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    const allowed = ['🔥', '😂', '👏', '❤️'];
    if (!allowed.includes(emoji)) return;

    const item = (r.publicFeed || []).find((f) => f.id === feedId);
    if (!item) return;
    if (!item.reactions) item.reactions = {};
    if (!Array.isArray(item.reactions[emoji])) item.reactions[emoji] = [];

    const idx = item.reactions[emoji].indexOf(socket.playerId);
    if (idx === -1) item.reactions[emoji].push(socket.playerId);
    else item.reactions[emoji].splice(idx, 1);

    saveRooms(false, r.code);
    broadcastRoomState(r);
  });

  // Host triggers Grand Reveal!
  socket.on('trigger_reveal', () => {
    const r = rooms.get(socket.roomCode);
    if (!r || r.phase !== 'playing') return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the host can trigger the Grand Reveal!' });
    }

    // Award +100 XP for correct Chris Ma guesses
    const detectives = [];
    r.players.forEach((p) => {
      const actualMaId = getMaOf(r, p.id);
      if (r.guesses && r.guesses[p.id] === actualMaId) {
        p.xp = (p.xp || 0) + 100;
        detectives.push(p);
      }
    });

    // Compute awards
    const sortedByXP = [...r.players].sort((a, b) => (b.xp || 0) - (a.xp || 0));
    const topChild = [...r.players].sort((a, b) => (b.daresCompleted || 0) - (a.daresCompleted || 0))[0];
    const topMa = [...r.players].sort((a, b) => (b.daresAssigned || 0) - (a.daresAssigned || 0))[0];

    const awards = [];
    if (sortedByXP[0]) {
      awards.push({
        badge: '👑 MVP Champion',
        winner: `${sortedByXP[0].avatar} ${sortedByXP[0].name}`,
        detail: `${sortedByXP[0].xp} Total XP`
      });
    }
    if (topChild && topChild.daresCompleted > 0) {
      awards.push({
        badge: '🌟 Best Chris Child',
        winner: `${topChild.avatar} ${topChild.name}`,
        detail: `${topChild.daresCompleted} Dares Completed`
      });
    }
    if (topMa && topMa.daresAssigned > 0) {
      awards.push({
        badge: '🎭 Most Mischievous Chris Ma',
        winner: `${topMa.avatar} ${topMa.name}`,
        detail: `${topMa.daresAssigned} Dares Assigned`
      });
    }
    if (detectives.length > 0) {
      awards.push({
        badge: '🕵️ Master Detective',
        winner: detectives.map((d) => `${d.avatar} ${d.name}`).join(', '),
        detail: 'Guessed their Chris Ma! (+100 XP)'
      });
    }

    r.awards = awards;
    r.phase = 'revealed';
    r.revealedAt = new Date().toISOString();

    pushFeedItem(r, {
      type: 'reveal',
      icon: '🎉',
      text: `THE GRAND REVEAL IS LIVE! All Secret Chris Ma & Chris Child pairs are now unmasked!`
    });

    saveRooms(true, r.code);
    broadcastRoomState(r);
    io.to(r.code).emit('grand_reveal_event', { roundNumber: r.roundNumber });
  });

  // Host stops a running/revealed game and returns everyone to the Lobby
  socket.on('stop_game', ({ resetXp = false } = {}) => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: 'Only the host can stop the game!' });
    }
    if (r.phase === 'lobby') return;

    const shouldResetXp = Boolean(resetXp);
    r.phase = 'lobby';
    r.pickMode = 'random';
    r.seasonStartedAt = null;
    r.revealedAt = null;
    r.assignments = {};
    r.tasks = [];
    r.secretThreads = {};
    r.guesses = {};
    r.awards = [];
    r.lastAutoReminderSlot = null;
    r.lastAutoReminderDate = null;
    r.lastReminderRunAt = null;
    r.lastReminderSummary = null;
    if (shouldResetXp) {
      r.defaultStartingXp = 0;
    }

    r.players.forEach((p) => {
      p.hasPeeked = false;
      p.alternateDaresUsed = 0;
      p.daresCompleted = 0;
      p.daresAssigned = 0;
      if (shouldResetXp) {
        p.xp = 0;
      }
    });

    pushFeedItem(r, {
      type: 'system',
      icon: '🛑',
      text: shouldResetXp
        ? "Host stopped the game, set everyone's XP to 0, and returned to the Lobby."
        : 'Host stopped the game and returned everyone to the Lobby.'
    });

    saveRooms(true, r.code);
    broadcastRoomState(r);
    io.to(r.code).emit('game_stopped_event', { resetXp: shouldResetXp });
  });

  // Host resets every participant's XP to 0 in the Lobby
  socket.on('reset_all_xp', () => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    if (r.hostId !== socket.playerId) {
      return socket.emit('toast', { type: 'error', message: "Only the host can reset everyone's XP!" });
    }
    if (r.phase !== 'lobby') {
      return socket.emit('toast', { type: 'error', message: 'Stop the game first before resetting XP in the Lobby.' });
    }

    r.defaultStartingXp = 0;
    r.players.forEach((p) => {
      p.xp = 0;
      p.daresCompleted = 0;
      p.daresAssigned = 0;
    });

    pushFeedItem(r, {
      type: 'system',
      icon: '💯',
      text: "Host set everyone's XP to 0 for a fresh start!"
    });

    saveRooms(true, r.code);
    broadcastRoomState(r);
    io.to(r.code).emit('toast', { type: 'info', message: "Everyone's XP has been set to 0!" });
  });

  // Host starts next round keeping same room & XP
  socket.on('next_round', () => {
    const r = rooms.get(socket.roomCode);
    if (!r) return;
    if (r.hostId !== socket.playerId) return;

    r.phase = 'lobby';
    r.roundNumber = (r.roundNumber || 1) + 1;
    r.pickMode = 'random';
    r.seasonStartedAt = null;
    r.assignments = {};
    r.tasks = [];
    r.secretThreads = {};
    r.guesses = {};
    r.awards = [];
    r.lastAutoReminderSlot = null;
    r.lastAutoReminderDate = null;
    r.lastReminderRunAt = null;
    r.lastReminderSummary = null;
    r.players.forEach((p) => {
      p.hasPeeked = false;
      p.alternateDaresUsed = 0;
    });

    pushFeedItem(r, {
      type: 'system',
      icon: '🔄',
      text: `Christmas Season #${r.roundNumber} Lobby opened! Waiting for the host to lock in chits.`
    });

    saveRooms(true, r.code);
    broadcastRoomState(r);
  });

  socket.on('disconnect', () => {
    const session = socketSessions.get(socket.id);
    socketSessions.delete(socket.id);
    if (!session) return;

    // Check if player still has another open tab in the same room
    let stillOnline = false;
    for (const s of socketSessions.values()) {
      if (s.roomCode === session.roomCode && s.playerId === session.playerId) {
        stillOnline = true;
        break;
      }
    }

    if (!stillOnline) {
      getOnlinePlayerSet(session.roomCode).delete(session.playerId);
      const r = rooms.get(session.roomCode);
      if (r) broadcastRoomState(r);
    }
  });
});

initStorage().then(() => {
  server.listen(PORT, () => {
    console.log(`🎄 ChrisMaVerse (Chris Ma Chris Child) running on http://localhost:${PORT}`);
    if (AUTO_DARE_REMINDERS_ENABLED) {
      console.log(`⏰ Daily dare reminders scheduled at ${formatReminderTimeLabel()}`);
      runScheduledDailyReminders().catch((err) =>
        console.error('[AUTO REMINDER STARTUP ERROR]:', err.message)
      );
      reminderSchedulerTimer = setInterval(() => {
        runScheduledDailyReminders().catch((err) =>
          console.error('[AUTO REMINDER TICK ERROR]:', err.message)
        );
      }, REMINDER_CHECK_INTERVAL_MS);
    }

    const igStatus = getInstagramStatus();
    if (AUTO_IG_DM_POLL_ENABLED && igStatus.mode === 'instagrapi' && igStatus.configured) {
      console.log(
        `📥 Auto-checking Instagram DM "dare completed" replies every ${Math.round(IG_DM_POLL_INTERVAL_MS / 1000)}s`
      );
      igReplyPollTimer = setInterval(() => {
        syncIncomingInstagramDareCompletions().catch((err) =>
          console.error('[IG REPLY POLL ERROR]:', err.message)
        );
      }, IG_DM_POLL_INTERVAL_MS);
    }
  });
});

async function gracefulShutdown(signal) {
  console.log(`Received ${signal}, flushing room data before exit...`);
  if (reminderSchedulerTimer) {
    clearInterval(reminderSchedulerTimer);
    reminderSchedulerTimer = null;
  }
  if (igReplyPollTimer) {
    clearInterval(igReplyPollTimer);
    igReplyPollTimer = null;
  }
  try {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await enqueuePersist();
    } else {
      await saveQueue;
    }
  } catch (err) {
    console.error('Error flushing saves during shutdown:', err.message);
  }
  try {
    await new Promise((resolve) => server.close(resolve));
  } catch {}
  if (pgPool) {
    try {
      await pgPool.end();
    } catch {}
  }
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
