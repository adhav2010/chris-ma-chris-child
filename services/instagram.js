const { spawn } = require('child_process');
const path = require('path');

function normalizeInstagramHandle(raw) {
  let clean = String(raw || '').trim();
  // Support pasted profile URLs like https://instagram.com/john.doe/
  clean = clean.replace(/^https?:\/\/(www\.)?instagram\.com\//i, '');
  clean = clean.split(/[/?#]/)[0];
  clean = clean.replace(/^@+/, '').trim().toLowerCase();
  return clean;
}

function isValidInstagramHandle(handle) {
  if (!handle) return false;
  // Instagram usernames: 1-30 chars, letters, numbers, periods, underscores
  return /^[a-z0-9._]{1,30}$/i.test(handle);
}

function getInstagramStatus() {
  const mode = (process.env.IG_MODE || 'dry_run').trim().toLowerCase();
  const officialHandle = normalizeInstagramHandle(process.env.IG_OFFICIAL_HANDLE || process.env.IG_USERNAME || 'chrismachrischild');

  let configured = false;
  if (mode === 'graph_api') {
    configured = Boolean(process.env.IG_GRAPH_ACCESS_TOKEN && process.env.IG_GRAPH_PAGE_ID);
  } else if (mode === 'instagrapi') {
    configured = Boolean(process.env.IG_USERNAME && process.env.IG_PASSWORD);
  }

  return {
    mode,
    configured,
    officialHandle: officialHandle || 'chrismachrischild'
  };
}

function formatDareDM({ roomName, roomCode, childName, childHandle, dareTitle, dayLabel, xpReward }) {
  return [
    '🎄✨ CHRIS MA — CHRIS CHILD SECRET DARE! ✨🎄',
    '',
    `Hey @${childHandle} (${childName})!`,
    `Your Secret Chris Ma 🎭 dropped a new mission for you in "${roomName}" (${roomCode}):`,
    '',
    `🔥 DARE (${dayLabel} · +${xpReward} XP):`,
    `"${dareTitle}"`,
    '',
    '👉 Complete it and submit your proof in ChrisMaVerse to claim your XP!',
    '🤫 Do not ask me who your Chris Ma is... my lips are sealed!'
  ].join('\n');
}

async function sendViaGraphApi(targetHandle, messageText) {
  const token = process.env.IG_GRAPH_ACCESS_TOKEN;
  const pageId = process.env.IG_GRAPH_PAGE_ID;
  const version = process.env.IG_GRAPH_API_VERSION || 'v21.0';

  if (!token || !pageId) {
    throw new Error('Missing IG_GRAPH_ACCESS_TOKEN or IG_GRAPH_PAGE_ID');
  }

  let igsidMap = {};
  try {
    if (process.env.IG_IGSID_MAP) {
      igsidMap = JSON.parse(process.env.IG_IGSID_MAP);
    }
  } catch {
    igsidMap = {};
  }

  let recipientId = igsidMap[targetHandle];

  // Attempt to look up recent conversation IGSID by username via Graph API
  if (!recipientId) {
    const convUrl = `https://graph.facebook.com/${version}/${encodeURIComponent(pageId)}/conversations?platform=instagram&fields=participants&access_token=${encodeURIComponent(token)}`;
    const convRes = await fetch(convUrl);
    if (convRes.ok) {
      const convJson = await convRes.json();
      for (const conv of convJson.data || []) {
        const match = (conv.participants?.data || []).find(
          (p) => p.username && p.username.toLowerCase() === targetHandle
        );
        if (match && match.id) {
          recipientId = match.id;
          break;
        }
      }
    }
  }

  if (!recipientId) {
    throw new Error(
      `@${targetHandle} must message @${getInstagramStatus().officialHandle} first so Meta Graph API provides a 24h recipient IGSID.`
    );
  }

  const sendUrl = `https://graph.facebook.com/${version}/${encodeURIComponent(pageId)}/messages?access_token=${encodeURIComponent(token)}`;
  const res = await fetch(sendUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      recipient: { id: recipientId },
      message: { text: messageText }
    })
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Graph API HTTP ${res.status}`);
  }
  return { ok: true, detail: `Sent via Meta Graph API to @${targetHandle}` };
}

function sendViaInstagrapi(targetHandle, messageText) {
  return new Promise((resolve, reject) => {
    const pyBin = process.env.IG_PYTHON_BIN || 'python3';
    const scriptPath = path.join(__dirname, '..', 'scripts', 'send_ig_dm.py');

    const child = spawn(pyBin, [scriptPath, '--to', targetHandle, '--message', messageText], {
      cwd: path.join(__dirname, '..'),
      env: process.env
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ ok: true, detail: stdout.trim() || `Sent via @${getInstagramStatus().officialHandle} to @${targetHandle}` });
      } else {
        reject(new Error(stderr.trim() || `instagrapi exited with code ${code}`));
      }
    });
  });
}

async function sendDareDM({ roomName, roomCode, childName, childHandle, isBot, dareTitle, dayLabel, xpReward }) {
  const cleanHandle = normalizeInstagramHandle(childHandle);
  if (!cleanHandle) {
    return { status: 'skipped', detail: 'Chris Child has not added an Instagram handle.' };
  }

  const messageText = formatDareDM({
    roomName,
    roomCode,
    childName,
    childHandle: cleanHandle,
    dareTitle,
    dayLabel,
    xpReward
  });

  if (isBot || cleanHandle.endsWith('.demo')) {
    return {
      status: 'dry_run',
      detail: `Simulated IG DM from @${getInstagramStatus().officialHandle} to @${cleanHandle}`,
      preview: messageText
    };
  }

  const { mode, configured, officialHandle } = getInstagramStatus();

  if (mode === 'dry_run' || !configured) {
    console.log(`[IG DRY-RUN] Would DM @${cleanHandle} from @${officialHandle}:\n${messageText}\n`);
    return {
      status: 'dry_run',
      detail: `Queued in Dry-Run mode for @${cleanHandle} (set IG_MODE & credentials in .env for live DMs)`,
      preview: messageText
    };
  }

  try {
    if (mode === 'graph_api') {
      const result = await sendViaGraphApi(cleanHandle, messageText);
      return { status: 'sent', detail: result.detail, preview: messageText };
    }
    if (mode === 'instagrapi') {
      const result = await sendViaInstagrapi(cleanHandle, messageText);
      return { status: 'sent', detail: result.detail, preview: messageText };
    }
    return { status: 'dry_run', detail: `Unknown IG_MODE "${mode}"`, preview: messageText };
  } catch (err) {
    console.error(`[IG DM ERROR] @${cleanHandle}:`, err.message);
    return { status: 'failed', detail: err.message, preview: messageText };
  }
}

module.exports = {
  normalizeInstagramHandle,
  isValidInstagramHandle,
  getInstagramStatus,
  sendDareDM
};
