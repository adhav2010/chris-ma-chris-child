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
    configured = Boolean(
      (process.env.IG_USERNAME && process.env.IG_PASSWORD) ||
        process.env.IG_SESSION_B64 ||
        process.env.IG_SESSION_JSON ||
        process.env.IG_SESSION_ID
    );
  }

  return {
    mode,
    configured,
    officialHandle: officialHandle || 'chrismachrischild'
  };
}

function formatDareDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  dareTitle,
  dayLabel,
  xpReward,
  isAlternate = false,
  alternateDaresRemaining = 3
}) {
  const header = isAlternate
    ? '🎄🔄 CHRIS MA — ALTERNATE SECRET DARE! 🔄🎄'
    : '🎄✨ CHRIS MA — CHRIS CHILD SECRET DARE! ✨🎄';
  const intro = isAlternate
    ? `Your Secret Chris Ma 🎭 sent an alternate dare for you in "${roomName}" (${roomCode}):`
    : `Your Secret Chris Ma 🎭 dropped a new mission for you in "${roomName}" (${roomCode}):`;
  const lines = [
    header,
    '',
    `Hey @${childHandle} (${childName})!`,
    intro,
    '',
    `🔥 DARE (${dayLabel} · +${xpReward} XP):`,
    `"${dareTitle}"`,
    '',
    '👉 Complete it and reply "dare completed" right here (or submit in ChrisMaVerse) for Host verification!'
  ];
  if (alternateDaresRemaining > 0) {
    lines.push(
      `🔄 Not comfortable with this dare? Reply "alternate dare" to ask your Chris Ma for another one (${alternateDaresRemaining}/3 left total).`
    );
  }
  lines.push('🤫 Do not ask me who your Chris Ma is... my lips are sealed!');
  return lines.join('\n');
}

function formatDareOutcomeDM({
  header,
  introLine,
  sectionLabel,
  footerLine,
  childName,
  childHandle,
  dareTitle,
  dayLabel,
  xpReward,
  hostFeedback
}) {
  const lines = [
    header,
    '',
    `Hey @${childHandle} (${childName})!`,
    introLine,
    '',
    `${sectionLabel} (${dayLabel} · +${xpReward} XP):`,
    `"${dareTitle}"`
  ];
  if (hostFeedback) {
    lines.push('', `💬 Host Note: "${hostFeedback}"`);
  }
  lines.push('', footerLine);
  return lines.join('\n');
}

function formatDareCompletedDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  dareTitle,
  dayLabel,
  xpReward,
  hostFeedback
}) {
  return formatDareOutcomeDM({
    header: '🎄🏆 DARE COMPLETED SUCCESSFULLY! 🏆🎄',
    introLine: `Awesome job! The Host has verified your dare in "${roomName}" (${roomCode}) — your dare is completed successfully!`,
    sectionLabel: '✅ VERIFIED DARE',
    footerLine: `🎁 You earned +${xpReward} XP! Keep playing until the Christmas Grand Reveal!`,
    childName,
    childHandle,
    dareTitle,
    dayLabel,
    xpReward,
    hostFeedback
  });
}

function formatDareRedoDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  dareTitle,
  dayLabel,
  xpReward,
  hostFeedback
}) {
  return formatDareOutcomeDM({
    header: '🎄🔄 DARE NEEDS A REDO! 🔄🎄',
    introLine: `The Host reviewed your dare submission in "${roomName}" (${roomCode}) and asked for another try!`,
    sectionLabel: '🔄 REDO REQUESTED',
    footerLine: '👉 Please redo the dare and reply "dare completed" here (or submit in ChrisMaVerse) to claim your XP!',
    childName,
    childHandle,
    dareTitle,
    dayLabel,
    xpReward,
    hostFeedback
  });
}

function formatAlternateDareRequestMaDM({
  roomName,
  roomCode,
  maName,
  maHandle,
  childName,
  childHandle,
  childIsBot,
  dareTitle,
  dayLabel,
  xpReward,
  usedCount,
  maxCount
}) {
  const cleanChildHandle = normalizeInstagramHandle(childHandle);
  const childLine =
    cleanChildHandle && !childIsBot && !cleanChildHandle.endsWith('.demo')
      ? `${childName} (@${cleanChildHandle})`
      : childName;
  const remaining = Math.max(0, Number(maxCount || 3) - Number(usedCount || 0));

  return [
    '🎄🔄 ALTERNATE DARE REQUESTED! 🔄🎄',
    '',
    `Hey @${maHandle} (${maName})!`,
    `Your Chris Child ${childLine} in "${roomName}" (${roomCode}) isn't comfortable with the dare you gave them and requested an alternate dare:`,
    '',
    `❌ PREVIOUS DARE (${dayLabel} · +${xpReward} XP):`,
    `"${dareTitle}"`,
    '',
    `📊 Alternate Dares Used by ${childName}: ${usedCount}/${maxCount} (${remaining} remaining after this)`,
    '👉 Please open ChrisMaVerse → "My Chris Child" → Dare Forge to provide an alternate dare to your Chris Child!',
    '🤫 Keep your identity 100% secret until the Christmas Grand Reveal!'
  ].join('\n');
}

function formatAlternateDareChildAckDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  dareTitle,
  dayLabel,
  usedCount,
  maxCount
}) {
  const remaining = Math.max(0, Number(maxCount || 3) - Number(usedCount || 0));
  return [
    '🎄🔄 ALTERNATE DARE REQUEST RECEIVED! 🔄🎄',
    '',
    `Hey @${childHandle} (${childName})!`,
    `Got your request in "${roomName}" (${roomCode})! I've sent a DM to your Secret Chris Ma asking them to provide an alternate dare instead of:`,
    `"${dareTitle}" (${dayLabel})`,
    '',
    `📊 Alternate Dare Quota: ${usedCount}/${maxCount} used (${remaining} remaining).`,
    '⏳ Hang tight — I will DM you as soon as your Chris Ma sends your new dare!'
  ].join('\n');
}

function formatAlternateDareLimitReachedDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  maxCount
}) {
  return [
    '🎄⚠️ ALTERNATE DARE LIMIT REACHED ⚠️🎄',
    '',
    `Hey @${childHandle} (${childName})!`,
    `You've already used all ${maxCount}/${maxCount} alternate dare requests in "${roomName}" (${roomCode}).`,
    '',
    '👉 Please complete your current dare and reply "dare completed" right here (or submit in ChrisMaVerse)!'
  ].join('\n');
}

function formatAlternateDareAlreadyPendingDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  dareTitle,
  dayLabel
}) {
  return [
    '🎄⏳ ALTERNATE DARE ALREADY REQUESTED ⏳🎄',
    '',
    `Hey @${childHandle} (${childName})!`,
    `Your alternate dare request in "${roomName}" (${roomCode}) for "${dareTitle}" (${dayLabel}) is already with your Secret Chris Ma!`,
    '',
    '⏳ Hang tight — I will DM you as soon as they provide your alternate dare!'
  ].join('\n');
}

function formatDareSubmittedAckDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  dareTitle,
  dayLabel,
  xpReward
}) {
  return [
    '🎄🔍 DARE RECEIVED FOR VERIFICATION! 🔍🎄',
    '',
    `Hey @${childHandle} (${childName})!`,
    `Got your DM! Your dare in "${roomName}" (${roomCode}) has been sent to the Host for verification:`,
    '',
    `⚡ SUBMITTED DARE (${dayLabel} · +${xpReward} XP):`,
    `"${dareTitle}"`,
    '',
    '⏳ Hang tight — I will DM you as soon as the Host verifies it!'
  ].join('\n');
}

function formatWelcomeAndRulesDM({
  roomName,
  roomCode,
  budget,
  maName,
  maHandle,
  childName,
  childHandle,
  childIsBot,
  cooldownHours
}) {
  const { officialHandle } = getInstagramStatus();
  const cleanChildHandle = normalizeInstagramHandle(childHandle);
  const childLine =
    cleanChildHandle && !childIsBot && !cleanChildHandle.endsWith('.demo')
      ? `👉 ${childName} (@${cleanChildHandle})`
      : `👉 ${childName}`;
  const dareRule =
    cooldownHours > 0
      ? `1. Assign 1 secret dare per ${cooldownHours}h in ChrisMaVerse — I'll DM it to your Chris Child anonymously!`
      : `1. Assign secret dares in ChrisMaVerse — I'll DM them to your Chris Child anonymously!`;

  return [
    '🎄✨ WELCOME TO CHRISMAVERSE! ✨🎄',
    '',
    `Hey @${maHandle} (${maName})! Chits are drawn in "${roomName}" (${roomCode})!`,
    '',
    '🎭 YOUR SECRET CHRIS CHILD:',
    childLine,
    '🤫 Keep this 100% SECRET until the Christmas Grand Reveal!',
    '',
    '📜 CHRIS MA & CHRIS CHILD RULES:',
    dareRule,
    '2. Drop clues in the Secret Chat ("My Chris Child") without revealing yourself.',
    '3. Complete dares sent by YOUR Secret Chris Ma & submit proof in the app to earn XP.',
    `4. Gift Budget / Rule: ${budget || 'Fun & Thoughtful'}`,
    `5. Accept @${officialHandle}'s follow request & keep DMs open so dare DMs arrive directly!`,
    '',
    '🎁 Have a magical Christmas season!'
  ].join('\n');
}

function formatMaDareReminderDM({
  roomName,
  roomCode,
  maName,
  maHandle,
  childName,
  childHandle,
  childIsBot,
  cooldownHours
}) {
  const cleanChildHandle = normalizeInstagramHandle(childHandle);
  const childLine =
    cleanChildHandle && !childIsBot && !cleanChildHandle.endsWith('.demo')
      ? `${childName} (@${cleanChildHandle})`
      : childName;
  const cadenceNote =
    cooldownHours > 0
      ? `You can drop 1 secret dare every ${cooldownHours}h, and your slot is open right now!`
      : `Your Chris Child is waiting for a fun daily dare from you today!`;

  return [
    '🎄⏰ CHRIS MA DARE REMINDER! ⏰🎄',
    '',
    `Hey @${maHandle} (${maName})!`,
    `Friendly nudge from "${roomName}" (${roomCode}): you haven't sent today's secret dare to your Chris Child (${childLine}) yet!`,
    '',
    `🎭 ${cadenceNote}`,
    '👉 Open ChrisMaVerse → "My Chris Child" tab → Dare Forge to send a dare & earn +10 XP!',
    '🤫 Keep your identity 100% secret until the Christmas Grand Reveal!'
  ].join('\n');
}

function formatChildDareReminderDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  pendingDares
}) {
  const dares = Array.isArray(pendingDares) ? pendingDares : [];
  const primary = dares[0] || { dayLabel: 'Daily Dare', xpReward: 50, title: 'Check your ChrisMaVerse dare!' };
  const extraCount = Math.max(0, dares.length - 1);
  const lines = [
    '🎄⚡ CHRIS CHILD DAILY DARE REMINDER! ⚡🎄',
    '',
    `Hey @${childHandle} (${childName})!`,
    `You haven't completed today's daily dare in "${roomName}" (${roomCode}) yet!`,
    '',
    `🔥 PENDING DARE (${primary.dayLabel || 'Daily Dare'} · +${primary.xpReward || 50} XP):`,
    `"${primary.title}"`
  ];
  if (extraCount > 0) {
    lines.push(`(+ ${extraCount} more pending dare${extraCount > 1 ? 's' : ''} waiting for you today!)`);
  }
  lines.push(
    '',
    '👉 Complete it and reply "dare completed" right here (or tap "I Did It! ✅" in ChrisMaVerse) to claim your XP!',
    '🤫 Your Secret Chris Ma is waiting to review it!'
  );
  return lines.join('\n');
}

function getReminderGroupConfig() {
  const rawName = process.env.IG_REMINDER_GROUP_NAME;
  const trimmed = rawName === undefined ? 'Chrismachris' : String(rawName).trim();
  const lower = trimmed.toLowerCase();
  const disabled = ['off', 'none', 'false', '0', 'disabled'].includes(lower);
  const groupName = disabled ? '' : trimmed || 'Chrismachris';
  const threadId = String(process.env.IG_REMINDER_GROUP_THREAD_ID || '').trim();
  return {
    enabled: Boolean(groupName || threadId),
    groupName,
    threadId
  };
}

function formatParticipantTag(player) {
  if (!player) return 'Player';
  const cleanHandle = normalizeInstagramHandle(player.instagramHandle);
  if (cleanHandle && !player.isBot && !cleanHandle.endsWith('.demo')) {
    return `${player.name} (@${cleanHandle})`;
  }
  return player.name;
}

function formatGroupDareReminderAnnouncement({
  roomName,
  roomCode,
  maReminders = [],
  childReminders = [],
  target = 'both'
}) {
  const includeMa = target === 'both' || target === 'ma';
  const includeChild = target === 'both' || target === 'child';

  const lines = [
    '🎄⏰ CHRISMAVERSE DAILY DARE REMINDER ⏰🎄',
    `Room: "${roomName}" (${roomCode})`,
    ''
  ];

  if (includeMa) {
    lines.push("🎭 HAVEN'T GIVEN TODAY'S DARE YET (Chris Mas):");
    if (maReminders.length === 0) {
      lines.push("✅ Everyone has sent today's dare!");
    } else {
      for (const item of maReminders) {
        lines.push(`• ${formatParticipantTag(item.ma)}`);
      }
    }
    lines.push('');
  }

  if (includeChild) {
    lines.push("⚡ HAVEN'T COMPLETED TODAY'S DARE YET (Chris Children):");
    if (childReminders.length === 0) {
      lines.push("✅ Everyone has completed today's dare!");
    } else {
      for (const item of childReminders) {
        const dares = Array.isArray(item.pendingDares) ? item.pendingDares : [];
        const dayHint =
          dares.length > 1
            ? `${dares.length} pending dares`
            : dares[0]?.dayLabel
              ? `${dares[0].dayLabel}`
              : '1 pending dare';
        lines.push(`• ${formatParticipantTag(item.child)} — ${dayHint}`);
      }
    }
    lines.push('');
  }

  lines.push('👉 Open ChrisMaVerse to send/submit your dare, or reply "dare completed" to my DM! 🎁');
  return lines.join('\n');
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

let instagrapiQueue = Promise.resolve();

function runInstagrapiScript(scriptName, args, stdinPayload = null) {
  const execTask = () =>
    new Promise((resolve, reject) => {
      const pyBin = process.env.IG_PYTHON_BIN || 'python3';
      const scriptPath = path.join(__dirname, '..', 'scripts', scriptName);

      const child = spawn(pyBin, [scriptPath, ...args], {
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
          resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
        } else {
          reject(new Error(stderr.trim() || `instagrapi exited with code ${code}`));
        }
      });

      if (stdinPayload !== null && stdinPayload !== undefined) {
        child.stdin.write(stdinPayload);
        child.stdin.end();
      }
    });

  // Serialize instagrapi runs so session file and IG login are never raced
  const queued = instagrapiQueue.then(execTask, execTask);
  instagrapiQueue = queued.catch(() => {});
  return queued;
}

async function sendViaInstagrapi(targetHandle, messageText) {
  const { stdout } = await runInstagrapiScript('send_ig_dm.py', [
    '--to',
    targetHandle,
    '--message',
    messageText
  ]);
  return {
    ok: true,
    detail: stdout || `Sent via @${getInstagramStatus().officialHandle} to @${targetHandle}`
  };
}

async function onboardParticipantsOnDraw(participants) {
  const tasks = [];
  const seen = new Set();

  for (const p of participants || []) {
    if (p.isBot) continue;
    const cleanHandle = normalizeInstagramHandle(p.maHandle);
    if (!cleanHandle || cleanHandle.endsWith('.demo') || !isValidInstagramHandle(cleanHandle)) continue;
    if (seen.has(cleanHandle)) continue;
    seen.add(cleanHandle);

    const message = p.childName
      ? formatWelcomeAndRulesDM({
          roomName: p.roomName,
          roomCode: p.roomCode,
          budget: p.budget,
          maName: p.maName,
          maHandle: cleanHandle,
          childName: p.childName,
          childHandle: p.childHandle,
          childIsBot: !!p.childIsBot,
          cooldownHours: p.cooldownHours
        })
      : '';

    tasks.push({ username: cleanHandle, message });
  }

  if (tasks.length === 0) {
    return {
      status: 'skipped',
      detail: 'No live participant Instagram handles to onboard.',
      summary: { followedOrRequested: 0, alreadyConnected: 0, followFailed: 0, failed: 0, dmsSent: 0, dmsFailed: 0 },
      results: []
    };
  }

  const { mode, configured, officialHandle } = getInstagramStatus();

  if (mode === 'dry_run' || !configured) {
    const withDmCount = tasks.filter((t) => t.message).length;
    console.log(
      `[IG DRY-RUN] Would auto-follow ${tasks.length} participant(s) (and send ${withDmCount} welcome DM(s)) from @${officialHandle}: ${tasks.map((t) => '@' + t.username).join(', ')}`
    );
    return {
      status: 'dry_run',
      detail: `Dry-Run: would follow ${tasks.length} participant(s) and send ${withDmCount} welcome DM(s) from @${officialHandle}.`,
      summary: { followedOrRequested: tasks.length, alreadyConnected: 0, followFailed: 0, failed: 0, dmsSent: withDmCount, dmsFailed: 0 },
      results: tasks.map((t) => ({ username: t.username, status: 'dry_run', dmStatus: t.message ? 'dry_run' : undefined }))
    };
  }

  if (mode === 'graph_api') {
    return {
      status: 'unsupported',
      detail: 'Meta Graph API does not support auto-following accounts or cold-DMing participants.',
      summary: { followedOrRequested: 0, alreadyConnected: 0, followFailed: 0, failed: 0, dmsSent: 0, dmsFailed: 0 },
      results: []
    };
  }

  if (mode !== 'instagrapi') {
    return {
      status: 'dry_run',
      detail: `Unknown IG_MODE "${mode}"`,
      summary: { followedOrRequested: 0, alreadyConnected: 0, followFailed: 0, failed: 0, dmsSent: 0, dmsFailed: 0 },
      results: []
    };
  }

  try {
    const { stdout } = await runInstagrapiScript('follow_ig_users.py', ['--tasks-stdin'], JSON.stringify(tasks));
    let parsed = {
      results: [],
      summary: { followedOrRequested: 0, alreadyConnected: 0, followFailed: 0, failed: 0, dmsSent: 0, dmsFailed: 0 }
    };
    if (stdout) {
      try {
        parsed = JSON.parse(stdout);
      } catch {
        const lastLine = stdout.split(/\r?\n/).filter(Boolean).pop();
        if (lastLine) {
          try {
            parsed = JSON.parse(lastLine);
          } catch {
            // Keep default parsed object if stdout wasn't valid JSON
          }
        }
      }
    }
    const s = parsed.summary || {};
    const dmPart = tasks.some((t) => t.message)
      ? ` | Welcome DMs: ${s.dmsSent || 0} sent, ${s.dmsFailed || 0} failed`
      : '';
    return {
      status: 'done',
      summary: s,
      results: parsed.results || [],
      detail: `@${officialHandle} follow check: ${s.followedOrRequested || 0} requested, ${s.alreadyConnected || 0} already connected, ${s.followFailed || 0} failed${dmPart}.`
    };
  } catch (err) {
    console.error('[IG ONBOARD ERROR]:', err.message);
    return {
      status: 'failed',
      detail: err.message,
      summary: { followedOrRequested: 0, alreadyConnected: 0, followFailed: tasks.length, failed: tasks.length, dmsSent: 0, dmsFailed: 0 },
      results: []
    };
  }
}

async function autoFollowParticipants(handles) {
  return onboardParticipantsOnDraw((handles || []).map((maHandle) => ({ maHandle })));
}

async function sendMessageDM({ targetHandle, isBot, messageText }) {
  const cleanHandle = normalizeInstagramHandle(targetHandle);
  if (!cleanHandle) {
    return { status: 'skipped', detail: 'Player has not added an Instagram handle.' };
  }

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

async function sendChildFormattedDM({ childHandle, isBot, formatter, payload }) {
  const cleanHandle = normalizeInstagramHandle(childHandle);
  if (!cleanHandle) {
    return { status: 'skipped', detail: 'Chris Child has not added an Instagram handle.' };
  }
  const messageText = formatter({ ...payload, childHandle: cleanHandle });
  return sendMessageDM({ targetHandle: cleanHandle, isBot, messageText });
}

async function sendDareDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  isBot,
  dareTitle,
  dayLabel,
  xpReward,
  isAlternate = false,
  alternateDaresRemaining = 3
}) {
  return sendChildFormattedDM({
    childHandle,
    isBot,
    formatter: formatDareDM,
    payload: {
      roomName,
      roomCode,
      childName,
      dareTitle,
      dayLabel,
      xpReward,
      isAlternate,
      alternateDaresRemaining
    }
  });
}

async function sendDareCompletedDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  isBot,
  dareTitle,
  dayLabel,
  xpReward,
  hostFeedback
}) {
  return sendChildFormattedDM({
    childHandle,
    isBot,
    formatter: formatDareCompletedDM,
    payload: { roomName, roomCode, childName, dareTitle, dayLabel, xpReward, hostFeedback }
  });
}

async function sendDareRedoDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  isBot,
  dareTitle,
  dayLabel,
  xpReward,
  hostFeedback
}) {
  return sendChildFormattedDM({
    childHandle,
    isBot,
    formatter: formatDareRedoDM,
    payload: { roomName, roomCode, childName, dareTitle, dayLabel, xpReward, hostFeedback }
  });
}

async function sendAlternateDareRequestMaDM({
  roomName,
  roomCode,
  maName,
  maHandle,
  isBot,
  childName,
  childHandle,
  childIsBot,
  dareTitle,
  dayLabel,
  xpReward,
  usedCount,
  maxCount
}) {
  const cleanHandle = normalizeInstagramHandle(maHandle);
  if (!cleanHandle) {
    return { status: 'skipped', detail: 'Chris Ma has not added an Instagram handle.' };
  }
  const messageText = formatAlternateDareRequestMaDM({
    roomName,
    roomCode,
    maName,
    maHandle: cleanHandle,
    childName,
    childHandle,
    childIsBot,
    dareTitle,
    dayLabel,
    xpReward,
    usedCount,
    maxCount
  });
  return sendMessageDM({ targetHandle: cleanHandle, isBot, messageText });
}

async function sendAlternateDareChildAckDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  isBot,
  dareTitle,
  dayLabel,
  usedCount,
  maxCount
}) {
  return sendChildFormattedDM({
    childHandle,
    isBot,
    formatter: formatAlternateDareChildAckDM,
    payload: { roomName, roomCode, childName, dareTitle, dayLabel, usedCount, maxCount }
  });
}

async function sendAlternateDareLimitReachedDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  isBot,
  maxCount
}) {
  return sendChildFormattedDM({
    childHandle,
    isBot,
    formatter: formatAlternateDareLimitReachedDM,
    payload: { roomName, roomCode, childName, maxCount }
  });
}

async function sendAlternateDareAlreadyPendingDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  isBot,
  dareTitle,
  dayLabel
}) {
  return sendChildFormattedDM({
    childHandle,
    isBot,
    formatter: formatAlternateDareAlreadyPendingDM,
    payload: { roomName, roomCode, childName, dareTitle, dayLabel }
  });
}

async function sendDareSubmittedAckDM({
  roomName,
  roomCode,
  childName,
  childHandle,
  isBot,
  dareTitle,
  dayLabel,
  xpReward
}) {
  return sendChildFormattedDM({
    childHandle,
    isBot,
    formatter: formatDareSubmittedAckDM,
    payload: { roomName, roomCode, childName, dareTitle, dayLabel, xpReward }
  });
}

async function sendWelcomeAndRulesDM({
  roomName,
  roomCode,
  budget,
  maName,
  maHandle,
  isBot,
  childName,
  childHandle,
  childIsBot,
  cooldownHours
}) {
  const cleanHandle = normalizeInstagramHandle(maHandle);
  if (!cleanHandle) {
    return { status: 'skipped', detail: 'Chris Ma has not added an Instagram handle.' };
  }
  const messageText = formatWelcomeAndRulesDM({
    roomName,
    roomCode,
    budget,
    maName,
    maHandle: cleanHandle,
    childName,
    childHandle,
    childIsBot,
    cooldownHours
  });
  return sendMessageDM({ targetHandle: cleanHandle, isBot, messageText });
}

function parseJsonFromStdout(stdout, fallback) {
  if (!stdout) return fallback;
  try {
    return JSON.parse(stdout);
  } catch {
    const lastLine = stdout.split(/\r?\n/).filter(Boolean).pop();
    if (lastLine) {
      try {
        return JSON.parse(lastLine);
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

async function sendBulkReminderDMs(rawTasks, { groupAnnouncements = [] } = {}) {
  const tasks = [];
  const seen = new Set();

  for (const item of rawTasks || []) {
    if (!item || item.isBot) continue;
    const cleanHandle = normalizeInstagramHandle(item.username || item.handle);
    if (!cleanHandle || cleanHandle.endsWith('.demo') || !isValidInstagramHandle(cleanHandle)) continue;
    const kind = String(item.kind || 'reminder').trim().toLowerCase();
    const message = String(item.message || '').trim();
    if (!message) continue;
    const dedupeKey = `${cleanHandle}::${kind}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    tasks.push({ username: cleanHandle, kind, message });
  }

  const cleanGroups = [];
  const seenGroups = new Set();
  for (const g of groupAnnouncements || []) {
    if (!g) continue;
    const groupTitle = String(g.groupTitle || '').trim();
    const threadId = String(g.threadId || '').trim();
    const message = String(g.message || '').trim();
    if ((!groupTitle && !threadId) || !message) continue;
    const key = `${threadId || groupTitle.toLowerCase()}::${message}`;
    if (seenGroups.has(key)) continue;
    seenGroups.add(key);
    cleanGroups.push({ groupTitle, threadId, message });
  }

  if (tasks.length === 0 && cleanGroups.length === 0) {
    return {
      status: 'skipped',
      detail: 'No live participant Instagram handles or groups to remind.',
      summary: { total: 0, dmsSent: 0, dmsFailed: 0 },
      results: [],
      groupSummary: { total: 0, sent: 0, failed: 0 },
      groupResults: []
    };
  }

  const { mode, configured, officialHandle } = getInstagramStatus();

  if (mode === 'dry_run' || !configured) {
    const groupLabel = cleanGroups.map((g) => `"${g.groupTitle || g.threadId}"`).join(', ');
    console.log(
      `[IG DRY-RUN] Would send ${tasks.length} dare reminder DM(s)${cleanGroups.length > 0 ? ` + ${cleanGroups.length} group announcement(s) to ${groupLabel}` : ''} from @${officialHandle}`
    );
    return {
      status: 'dry_run',
      detail: `Dry-Run: would send ${tasks.length} dare reminder DM(s)${cleanGroups.length > 0 ? ` and announce to ${groupLabel}` : ''} from @${officialHandle}.`,
      summary: { total: tasks.length, dmsSent: tasks.length, dmsFailed: 0 },
      results: tasks.map((t) => ({ username: t.username, kind: t.kind, dmStatus: 'dry_run' })),
      groupSummary: { total: cleanGroups.length, sent: cleanGroups.length, failed: 0 },
      groupResults: cleanGroups.map((g) => ({
        groupTitle: g.groupTitle,
        threadId: g.threadId,
        status: 'dry_run'
      }))
    };
  }

  if (mode === 'graph_api') {
    const results = [];
    let dmsSent = 0;
    let dmsFailed = 0;
    for (const task of tasks) {
      try {
        await sendViaGraphApi(task.username, task.message);
        dmsSent += 1;
        results.push({ username: task.username, kind: task.kind, dmStatus: 'sent' });
      } catch (err) {
        dmsFailed += 1;
        results.push({ username: task.username, kind: task.kind, dmStatus: 'failed', dmError: err.message });
      }
    }
    const groupResults = cleanGroups.map((g) => ({
      groupTitle: g.groupTitle,
      threadId: g.threadId,
      status: 'failed',
      error: 'Instagram Graph API does not support sending to user-created group chats (use IG_MODE=instagrapi).'
    }));
    return {
      status: 'done',
      detail: `Graph API reminders: ${dmsSent} sent, ${dmsFailed} failed.`,
      summary: { total: tasks.length, dmsSent, dmsFailed },
      results,
      groupSummary: { total: cleanGroups.length, sent: 0, failed: cleanGroups.length },
      groupResults
    };
  }

  if (mode !== 'instagrapi') {
    return {
      status: 'dry_run',
      detail: `Unknown IG_MODE "${mode}"`,
      summary: { total: 0, dmsSent: 0, dmsFailed: 0 },
      results: [],
      groupSummary: { total: 0, sent: 0, failed: 0 },
      groupResults: []
    };
  }

  try {
    const { stdout } = await runInstagrapiScript(
      'send_ig_bulk_dms.py',
      ['--tasks-stdin'],
      JSON.stringify({ tasks, groupAnnouncements: cleanGroups })
    );
    const parsed = parseJsonFromStdout(stdout, {
      results: [],
      summary: { total: tasks.length, dmsSent: 0, dmsFailed: 0 },
      groupResults: [],
      groupSummary: { total: cleanGroups.length, sent: 0, failed: 0 }
    });
    const s = parsed.summary || {};
    const gs = parsed.groupSummary || {};
    const groupPart =
      cleanGroups.length > 0
        ? ` | Group: ${gs.sent || 0} sent, ${gs.failed || 0} failed`
        : '';
    return {
      status: 'done',
      summary: {
        total: s.total ?? tasks.length,
        dmsSent: s.dmsSent || 0,
        dmsFailed: s.dmsFailed || 0
      },
      results: parsed.results || [],
      groupSummary: {
        total: gs.total ?? cleanGroups.length,
        sent: gs.sent || 0,
        failed: gs.failed || 0
      },
      groupResults: parsed.groupResults || [],
      detail: `@${officialHandle} reminder DMs: ${s.dmsSent || 0} sent, ${s.dmsFailed || 0} failed${groupPart}.`
    };
  } catch (err) {
    console.error('[IG REMINDER DM ERROR]:', err.message);
    return {
      status: 'failed',
      detail: err.message,
      summary: { total: tasks.length, dmsSent: 0, dmsFailed: tasks.length },
      results: [],
      groupSummary: { total: cleanGroups.length, sent: 0, failed: cleanGroups.length },
      groupResults: cleanGroups.map((g) => ({
        groupTitle: g.groupTitle,
        threadId: g.threadId,
        status: 'failed',
        error: err.message
      }))
    };
  }
}

function isAlternateDareRequestDMText(rawText) {
  const normalized = String(rawText || '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return false;
  if (!/\balternat(?:e|ive)\s+dare\b/.test(normalized)) {
    return false;
  }
  if (
    /\b(?:no|not|don't|dont|didn't|didnt|never|without)\s+(?:(?:want|need|like|require)\s+)?(?:an?\s+|any\s+)?alternat(?:e|ive)\s+dare\b/.test(
      normalized
    )
  ) {
    return false;
  }
  if (/\balternat(?:e|ive)\s+dare\s+(?:is\s+)?not\s+(?:needed|required|necessary)\b/.test(normalized)) {
    return false;
  }
  return true;
}

function isDareCompletedDMText(rawText) {
  const normalized = String(rawText || '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return false;
  if (/\b(not|didn't|didnt|haven't|havent|cannot|can't|cant|never|yet)\b/.test(normalized)) {
    return false;
  }
  return (
    /\bdare\s+(?:is\s+)?(?:complet(?:e|ed)|done|finished)\b/.test(normalized) ||
    /\b(?:complet(?:e|ed)|done|finished)\s+(?:with\s+)?(?:the\s+|my\s+)?dare\b/.test(normalized)
  );
}

async function fetchIncomingInstagramDMs({ handles = [], seenMessageIds = [], threadLimit = 25 } = {}) {
  const cleanHandles = Array.from(
    new Set(
      (handles || [])
        .map(normalizeInstagramHandle)
        .filter((h) => h && !h.endsWith('.demo') && isValidInstagramHandle(h))
    )
  );

  if (cleanHandles.length === 0) {
    return {
      status: 'skipped',
      detail: 'No active participant Instagram handles with pending dares.',
      messages: [],
      threadsChecked: 0,
      errors: []
    };
  }

  const { mode, configured, officialHandle } = getInstagramStatus();

  if (mode === 'dry_run' || !configured) {
    return {
      status: 'dry_run',
      detail: `Dry-Run mode: reading participant replies requires IG_MODE=instagrapi with credentials.`,
      messages: [],
      threadsChecked: 0,
      errors: []
    };
  }

  if (mode !== 'instagrapi') {
    return {
      status: 'unsupported',
      detail: `Reading DM replies automatically is only supported in IG_MODE=instagrapi (current mode: ${mode}).`,
      messages: [],
      threadsChecked: 0,
      errors: []
    };
  }

  try {
    const { stdout } = await runInstagrapiScript(
      'read_ig_dare_completions.py',
      ['--payload-stdin'],
      JSON.stringify({
        handles: cleanHandles,
        seenMessageIds: Array.from(new Set((seenMessageIds || []).map(String))),
        threadLimit
      })
    );
    const parsed = parseJsonFromStdout(stdout, { messages: [], threadsChecked: 0, errors: [] });
    return {
      status: 'done',
      detail: `@${officialHandle}: checked ${parsed.threadsChecked || 0} thread(s), found ${(parsed.messages || []).length} unread/new message(s).`,
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      threadsChecked: parsed.threadsChecked || 0,
      errors: Array.isArray(parsed.errors) ? parsed.errors : []
    };
  } catch (err) {
    console.error('[IG READ DM ERROR]:', err.message);
    return {
      status: 'failed',
      detail: err.message,
      messages: [],
      threadsChecked: 0,
      errors: [err.message]
    };
  }
}

module.exports = {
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
  formatGroupDareReminderAnnouncement,
  getReminderGroupConfig,
  formatDareCompletedDM,
  formatDareRedoDM,
  formatDareSubmittedAckDM,
  formatAlternateDareRequestMaDM,
  formatAlternateDareChildAckDM,
  formatAlternateDareLimitReachedDM,
  formatAlternateDareAlreadyPendingDM,
  isAlternateDareRequestDMText,
  isDareCompletedDMText,
  fetchIncomingInstagramDMs,
  sendBulkReminderDMs,
  onboardParticipantsOnDraw,
  autoFollowParticipants
};
