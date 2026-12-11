// ChrisMaVerse Client Engine (ClassVerse-inspired real-time Chris Ma & Chris Child)
(function () {
  const TOKEN_KEY = 'chrismaverse_token';
  const SOUND_KEY = 'chrismaverse_sound';
  const PROFILES_KEY = 'chrismaverse_saved_profiles_v1';

  let authToken = localStorage.getItem(TOKEN_KEY) || null;
  let socket = null;
  let roomState = null;
  let currentTab = 'chit';
  let currentLoungeSide = 'feed';
  let chitFlipped = false;
  let secretBlurred = false;
  let unreadLounge = 0;
  let typingTimeout = null;
  let soundEnabled = localStorage.getItem(SOUND_KEY) !== 'off';
  let editingVerifyTaskId = null;
  let editingVerifyNotes = {};
  let hostOriginalAssignments = null;
  let hostDraftAssignments = null;

  const DARE_ROULETTE = [
    'Wear something red, green, or sparkly in your next hangout!',
    'Speak only in dramatic movie dialogues for 5 minutes!',
    'Give 3 genuine compliments to people in this room today!',
    'Hum a famous song without lyrics until someone guesses it!',
    'Post your weirdest food combo confession in the Public Lounge!',
    'Talk in a funny accent for the next 3 voice/in-person sentences!',
    'Send a surprise treat, chocolate, or handwritten note anonymously!',
    'Do a 10-second victory dance when nobody expects it!',
    'Change your vibe: use ONLY emojis for your next 3 messages in the Lounge!',
    'Draw a 30-second doodle of your favorite classmate/coworker!',
    'Tell a terrible dad joke in the Public Lounge and own it proudly!',
    'Balance a pen or bottle on your hand for 15 seconds!',
    'Share one wholesome memory from this year in the Lounge!',
    'Write a 2-line poem dedicated to your mysterious Chris Ma!',
    'High-five 3 people and say "Ho Ho Ho" with full confidence!',
    'Do an impression of a strict teacher or news anchor for 15 seconds!'
  ];

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTime(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  // ==========================================
  // WEB AUDIO SYNTHESIZER (ClassVerse Signature)
  // ==========================================
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let audioCtx = null;

  function playSound(type) {
    if (!soundEnabled || !AudioCtx) return;
    try {
      if (!audioCtx) audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;

      if (type === 'click') {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(520, now);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.08);
      } else if (type === 'message') {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(587.33, now);
        osc.frequency.exponentialRampToValueAtTime(880, now + 0.12);
        gain.gain.setValueAtTime(0.1, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.16);
      } else if (type === 'win' || type === 'reveal') {
        const notes = type === 'reveal'
          ? [523.25, 659.25, 783.99, 1046.5, 1318.5]
          : [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((freq, idx) => {
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(freq, now + idx * 0.1);
          gain.gain.setValueAtTime(0.13, now + idx * 0.1);
          gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.1 + 0.28);
          osc.connect(gain);
          gain.connect(audioCtx.destination);
          osc.start(now + idx * 0.1);
          osc.stop(now + idx * 0.1 + 0.28);
        });
      }
    } catch (e) {}
  }

  window.toggleSound = function () {
    soundEnabled = !soundEnabled;
    localStorage.setItem(SOUND_KEY, soundEnabled ? 'on' : 'off');
    updateSoundIcon();
    if (soundEnabled) playSound('click');
  };

  function updateSoundIcon() {
    const icon = document.getElementById('sound-toggle-icon');
    if (!icon) return;
    icon.className = soundEnabled
      ? 'fa-solid fa-volume-high text-xs text-indigo-400'
      : 'fa-solid fa-volume-xmark text-xs text-slate-500';
  }

  // ==========================================
  // TOAST NOTIFICATIONS
  // ==========================================
  function showToast(message, type = 'info', title = '') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const palette = {
      success: 'border-emerald-500/50 bg-emerald-950/90 text-emerald-200',
      error: 'border-rose-500/50 bg-rose-950/90 text-rose-200',
      festive: 'border-amber-500/50 bg-slate-900/95 text-amber-200',
      info: 'border-indigo-500/50 bg-slate-900/95 text-indigo-200'
    };
    const icons = {
      success: 'fa-circle-check text-emerald-400',
      error: 'fa-triangle-exclamation text-rose-400',
      festive: 'fa-gift text-amber-400',
      info: 'fa-sparkles text-indigo-400'
    };

    const el = document.createElement('div');
    el.className = `toast-item pointer-events-auto glass-panel rounded-2xl p-3.5 border shadow-2xl flex items-start gap-3 ${palette[type] || palette.info}`;
    el.innerHTML = `
      <i class="fa-solid ${icons[type] || icons.info} mt-0.5 text-sm shrink-0"></i>
      <div class="text-xs leading-relaxed min-w-0">
        ${title ? `<div class="font-black text-white mb-0.5">${escapeHtml(title)}</div>` : ''}
        <div class="break-words">${escapeHtml(message)}</div>
      </div>
    `;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(10px)';
      el.style.transition = 'all 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 4200);
  }

  function fireConfetti(big = false) {
    if (typeof confetti !== 'function') return;
    if (big) {
      confetti({ particleCount: 110, spread: 90, origin: { y: 0.6 } });
      setTimeout(() => confetti({ particleCount: 80, angle: 60, spread: 70, origin: { x: 0 } }), 250);
      setTimeout(() => confetti({ particleCount: 80, angle: 120, spread: 70, origin: { x: 1 } }), 400);
    } else {
      confetti({ particleCount: 65, spread: 70, origin: { y: 0.65 } });
    }
  }

  // ==========================================
  // BACKGROUND CANVAS (Snow + Neon Particles)
  // ==========================================
  function initBackgroundCanvas() {
    const canvas = document.getElementById('bg-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const colors = ['rgba(129, 140, 248, 0.45)', 'rgba(244, 114, 182, 0.4)', 'rgba(52, 211, 153, 0.4)', 'rgba(255, 255, 255, 0.35)'];
    const particles = Array.from({ length: 58 }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: Math.random() * 2.4 + 0.8,
      vx: (Math.random() - 0.5) * 0.35,
      vy: Math.random() * 0.5 + 0.18,
      color: colors[Math.floor(Math.random() * colors.length)]
    }));

    window.addEventListener('resize', () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    });

    function tick() {
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.y > height + 10) { p.y = -10; p.x = Math.random() * width; }
        if (p.x > width + 10) p.x = -10;
        if (p.x < -10) p.x = width + 10;

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = p.color;
        ctx.fill();
      }
      requestAnimationFrame(tick);
    }
    tick();
  }

  // ==========================================
  // ENTRY / AUTH SCREEN
  // ==========================================
  window.switchEntryMode = function (mode) {
    const joinTab = document.getElementById('entry-tab-join');
    const createTab = document.getElementById('entry-tab-create');
    const joinForm = document.getElementById('join-form');
    const createForm = document.getElementById('create-form');

    if (mode === 'join') {
      joinTab.className = 'flex-1 py-2.5 text-xs font-black rounded-xl transition text-white bg-indigo-600 shadow-md shadow-indigo-600/30 flex items-center justify-center gap-1.5';
      createTab.className = 'flex-1 py-2.5 text-xs font-black rounded-xl transition text-slate-400 hover:text-white flex items-center justify-center gap-1.5';
      joinForm.classList.remove('hidden');
      createForm.classList.add('hidden');
    } else {
      createTab.className = 'flex-1 py-2.5 text-xs font-black rounded-xl transition text-white bg-emerald-600 shadow-md shadow-emerald-600/30 flex items-center justify-center gap-1.5';
      joinTab.className = 'flex-1 py-2.5 text-xs font-black rounded-xl transition text-slate-400 hover:text-white flex items-center justify-center gap-1.5';
      createForm.classList.remove('hidden');
      joinForm.classList.add('hidden');
    }
  };

  window.selectEntryAvatar = function (emoji, btn) {
    document.getElementById('entry-avatar').value = emoji;
    document.querySelectorAll('.entry-avatar-btn').forEach((b) => {
      b.className = 'entry-avatar-btn h-9 rounded-xl text-lg flex items-center justify-center hover:bg-slate-800 border border-transparent transition';
    });
    btn.className = 'entry-avatar-btn h-9 rounded-xl text-lg flex items-center justify-center bg-indigo-600/40 border border-indigo-400 transition transform scale-105';
    playSound('click');
  };

  function getSavedProfiles() {
    try {
      const raw = localStorage.getItem(PROFILES_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function saveProfileLocally(state) {
    try {
      if (!state || !state.code || !state.me) return;
      const list = getSavedProfiles().filter(
        (x) => !(x.roomCode === state.code && x.playerName.toLowerCase() === state.me.name.toLowerCase())
      );
      list.unshift({
        roomCode: state.code,
        roomName: state.name || state.code,
        playerName: state.me.name,
        instagramHandle: state.me.instagramHandle || '',
        avatar: state.me.avatar || '🎅',
        updatedAt: Date.now()
      });
      localStorage.setItem(PROFILES_KEY, JSON.stringify(list.slice(0, 6)));
    } catch {}
  }

  function renderSavedProfiles() {
    const box = document.getElementById('saved-profiles-box');
    const listEl = document.getElementById('saved-profiles-list');
    if (!box || !listEl) return;
    const list = getSavedProfiles();
    if (list.length === 0) {
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    listEl.innerHTML = list.map((p, idx) => `
      <button type="button" onclick="applySavedProfile(${idx})"
        class="px-3 py-1.5 rounded-xl bg-slate-950/90 hover:bg-indigo-950/60 border border-slate-700 hover:border-indigo-400 text-xs text-slate-200 flex items-center gap-2 transition">
        <span>${escapeHtml(p.avatar)}</span>
        <span class="font-bold">${escapeHtml(p.playerName)}</span>
        <span class="text-[10px] font-mono text-indigo-300">${escapeHtml(p.roomCode)}</span>
      </button>
    `).join('');
  }

  window.applySavedProfile = function (idx) {
    const list = getSavedProfiles();
    const p = list[idx];
    if (!p) return;
    switchEntryMode('join');
    document.getElementById('join-room-code').value = p.roomCode || '';
    document.getElementById('join-player-name').value = p.playerName || '';
    document.getElementById('join-instagram').value = p.instagramHandle ? '@' + p.instagramHandle : '';
    if (p.avatar) document.getElementById('entry-avatar').value = p.avatar;
    document.getElementById('join-pin').focus();
    playSound('click');
  };

  window.clearSavedProfiles = function () {
    localStorage.removeItem(PROFILES_KEY);
    renderSavedProfiles();
    playSound('click');
  };

  function updateChristmasTimers() {
    const now = new Date();
    let target = new Date(now.getFullYear(), 11, 25, 0, 0, 0);
    if (now > target) {
      // If between Dec 25 and Dec 31, show 00s if it's Dec 25, otherwise next year
      if (now.getMonth() === 11 && now.getDate() === 25) {
        target = now;
      } else {
        target = new Date(now.getFullYear() + 1, 11, 25, 0, 0, 0);
      }
    }

    const diffMs = Math.max(0, target.getTime() - now.getTime());
    const totalSecs = Math.floor(diffMs / 1000);
    const days = Math.floor(totalSecs / 86400);
    const hours = Math.floor((totalSecs % 86400) / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;

    const pad = (n) => String(n).padStart(2, '0');
    const entryEl = document.getElementById('entry-xmas-timer');
    if (entryEl) {
      entryEl.textContent = diffMs === 0
        ? 'IT IS CHRISTMAS DAY! 🎄'
        : `${pad(days)}d : ${pad(hours)}h : ${pad(mins)}m : ${pad(secs)}s`;
    }
    const dEl = document.getElementById('xmas-cd-days');
    const hEl = document.getElementById('xmas-cd-hours');
    const mEl = document.getElementById('xmas-cd-mins');
    const sEl = document.getElementById('xmas-cd-secs');
    if (dEl) dEl.textContent = pad(days);
    if (hEl) hEl.textContent = pad(hours);
    if (mEl) mEl.textContent = pad(mins);
    if (sEl) sEl.textContent = pad(secs);
  }

  function getDareCooldownRemainingMs() {
    const cd = roomState && roomState.dareCooldown;
    if (!cd || !cd.nextDareAt) return 0;
    const nextMs = new Date(cd.nextDareAt).getTime();
    if (!Number.isFinite(nextMs)) return 0;
    return Math.max(0, nextMs - Date.now());
  }

  function getPendingAlternateTaskForMyChild() {
    const tasks = (roomState && roomState.tasksForMyChild) || [];
    return tasks.find((t) => t.status === 'alternate_requested') || null;
  }

  function updateDareCooldownUI() {
    const altBanner = document.getElementById('alternate-dare-request-banner');
    const altSubtext = document.getElementById('alternate-dare-request-subtext');
    const altQuota = document.getElementById('alternate-dare-child-quota');
    const banner = document.getElementById('dare-cooldown-banner');
    const timerEl = document.getElementById('dare-cooldown-timer');
    const subtextEl = document.getElementById('dare-cooldown-subtext');
    const titleInput = document.getElementById('dare-title-input');
    const dayInput = document.getElementById('dare-day-input');
    const xpSelect = document.getElementById('dare-xp-select');
    const rouletteBtn = document.getElementById('btn-dare-roulette');
    const submitBtn = document.getElementById('btn-assign-dare-submit');
    if (!banner || !submitBtn) return;

    const pendingAlt = getPendingAlternateTaskForMyChild();
    const remainingMs = getDareCooldownRemainingMs();
    const locked = remainingMs > 0 && !pendingAlt;

    if (altBanner) {
      altBanner.classList.toggle('hidden', !pendingAlt);
      if (pendingAlt) {
        const used = roomState?.myChrisChild?.alternateDaresUsed ?? 0;
        const max = roomState?.myChrisChild?.maxAlternateDares ?? 3;
        if (altQuota) altQuota.textContent = `${used}/${max} used`;
        if (altSubtext) {
          altSubtext.innerHTML = `Your Chris Child wasn't comfortable with <strong>"${escapeHtml(pendingAlt.title)}"</strong>. Send an alternate dare below (bypasses daily cooldown).`;
        }
      }
    }

    banner.classList.toggle('hidden', !locked);

    if (titleInput) titleInput.disabled = locked;
    if (dayInput) dayInput.disabled = locked;
    if (xpSelect) xpSelect.disabled = locked;
    if (rouletteBtn) {
      rouletteBtn.disabled = locked;
      rouletteBtn.classList.toggle('opacity-50', locked);
      rouletteBtn.classList.toggle('cursor-not-allowed', locked);
    }

    submitBtn.disabled = locked;
    submitBtn.classList.toggle('opacity-50', locked);
    submitBtn.classList.toggle('cursor-not-allowed', locked);

    if (pendingAlt) {
      submitBtn.dataset.cooldownLocked = '0';
      submitBtn.textContent = 'Send Alternate Dare Anonymously 🔄';
    } else if (locked) {
      const totalSecs = Math.ceil(remainingMs / 1000);
      const hrs = Math.floor(totalSecs / 3600);
      const mins = Math.floor((totalSecs % 3600) / 60);
      const secs = totalSecs % 60;
      const pad = (n) => String(n).padStart(2, '0');
      const formatted = `${pad(hrs)}h : ${pad(mins)}m : ${pad(secs)}s`;
      if (timerEl) timerEl.textContent = formatted;
      if (subtextEl && roomState?.dareCooldown?.nextDareAt) {
        const unlockDate = new Date(roomState.dareCooldown.nextDareAt);
        const timeStr = unlockDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        const sameDay = unlockDate.toDateString() === new Date().toDateString();
        subtextEl.textContent = `1 dare per day · Unlocks ${sameDay ? 'today' : 'tomorrow'} at ${timeStr}`;
      }
      submitBtn.dataset.cooldownLocked = '1';
      submitBtn.textContent = `⏳ Next Dare Unlocks in ${pad(hrs)}h ${pad(mins)}m ${pad(secs)}s`;
    } else {
      submitBtn.dataset.cooldownLocked = '0';
      submitBtn.textContent = 'Send Secret Dare Anonymously 🎭';
      if (dayInput && document.activeElement !== dayInput && roomState?.seasonStartedAt) {
        const daysElapsed = Math.max(1, Math.floor((Date.now() - new Date(roomState.seasonStartedAt).getTime()) / (1000 * 60 * 60 * 24)) + 1);
        if (/^Day \d+ Dare$/i.test(dayInput.value.trim()) || !dayInput.value.trim()) {
          dayInput.value = `Day ${daysElapsed} Dare`;
        }
      }
    }
  }

  function showAuthScreen() {
    document.documentElement.classList.remove('is-authenticated');
    document.getElementById('login-screen').classList.remove('hidden');
    document.getElementById('main-app').classList.add('hidden');
    renderSavedProfiles();
  }

  function enterMainApp(token, initialState) {
    authToken = token;
    localStorage.setItem(TOKEN_KEY, token);
    roomState = initialState;
    saveProfileLocally(initialState);
    chitFlipped = !!(initialState && initialState.me && initialState.me.hasPeeked);
    secretBlurred = false;

    document.documentElement.classList.add('is-authenticated');
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('main-app').classList.remove('hidden');
    document.getElementById('main-app').classList.add('flex');

    // Sync URL quietly with room code for easy sharing
    if (initialState && initialState.code) {
      const url = new URL(window.location.href);
      url.searchParams.set('room', initialState.code);
      window.history.replaceState({}, '', url.toString());
    }

    connectSocket();
    renderAll();
  }

  window.leaveRoom = function () {
    if (socket) {
      socket.disconnect();
      socket = null;
    }
    localStorage.removeItem(TOKEN_KEY);
    authToken = null;
    roomState = null;
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
    showAuthScreen();
  };

  window.launchDemoRoom = async function () {
    const avatar = document.getElementById('entry-avatar').value || '🚀';
    const typedName =
      document.getElementById('join-player-name').value.trim() ||
      document.getElementById('create-player-name').value.trim() ||
      'Aadhav';
    const typedIg =
      document.getElementById('join-instagram').value.trim() ||
      document.getElementById('create-instagram').value.trim() ||
      '';

    try {
      const res = await fetch('/api/rooms/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerName: typedName, avatar, instagramHandle: typedIg })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not launch demo room');
      playSound('win');
      enterMainApp(data.token, data.state);
      showToast('Demo room ready! Click "Draw Chits & Start!" to play.', 'festive', 'Demo Mode');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // ==========================================
  // SOCKET.IO CONNECTION
  // ==========================================
  function connectSocket() {
    if (socket) socket.disconnect();
    socket = io({ auth: { token: authToken } });

    socket.on('room_state', (state) => {
      if (!state || !state.me) {
        return;
      }
      const prevPhase = roomState ? roomState.phase : null;
      roomState = state;
      if (prevPhase !== state.phase) {
        if (state.phase === 'playing' || state.phase === 'lobby') {
          chitFlipped = false;
        }
        if (state.phase === 'lobby') {
          secretBlurred = false;
          editingVerifyTaskId = null;
          editingVerifyNotes = {};
          const content = document.getElementById('chit-secret-content');
          const blurBtn = document.getElementById('btn-privacy-blur');
          if (content) content.classList.remove('secret-blurred');
          if (blurBtn) {
            blurBtn.innerHTML = '<i class="fa-solid fa-eye-slash"></i><span>Hide / Blur</span>';
          }
        }
      }
      if (state.phase !== 'lobby' || !state.me.isHost) {
        closeAddParticipantModal();
      }
      if (state.phase !== 'playing' || !state.me.isHost) {
        closeEditPairingsModal();
      }
      renderAll();
    });

    socket.on('game_stopped_event', ({ resetXp } = {}) => {
      chitFlipped = false;
      secretBlurred = false;
      editingVerifyTaskId = null;
      editingVerifyNotes = {};
      switchTab('chit');
      playSound('click');
      showToast(
        resetXp
          ? "Game stopped and everyone's XP was reset to 0. Edit participants in the Lobby and start from the beginning!"
          : 'Game stopped! Add or remove participants, reset XP to 0 if needed, and start from the beginning.',
        'info',
        'Returned to Lobby 🛑'
      );
    });

    socket.on('participant_added', () => {
      closeAddParticipantModal();
      const form = document.getElementById('add-participant-form');
      if (form) form.reset();
      const pinInput = document.getElementById('add-player-pin');
      if (pinInput) pinInput.value = '1234';
    });

    socket.on('removed_from_room', () => {
      localStorage.removeItem(TOKEN_KEY);
      authToken = null;
      roomState = null;
      if (socket) {
        socket.disconnect();
        socket = null;
      }
      showAuthScreen();
      showToast('You were removed from the lobby by the room host.', 'error', 'Removed from Room');
    });

    socket.on('host_assignments', ({ assignments } = {}) => {
      if (!roomState || !roomState.me?.isHost || roomState.phase !== 'playing') return;
      hostOriginalAssignments = { ...(assignments || {}) };
      hostDraftAssignments = { ...(assignments || {}) };
      renderEditPairingsModal();
      const modal = document.getElementById('edit-pairings-modal');
      if (modal) modal.classList.remove('hidden');
    });

    socket.on('assignments_updated', () => {
      closeEditPairingsModal();
      chitFlipped = false;
    });

    socket.on('chits_drawn_event', (payload) => {
      playSound('win');
      fireConfetti(false);
      if (payload && payload.pickMode === 'manual') {
        showToast('Choose your Chris Child once — they will stay locked until Christmas!', 'festive', 'Season Started! 🔒');
      } else {
        showToast('Chits drawn & locked until Christmas! Tap your sealed envelope to see your Chris Child.', 'festive', 'Locked Till Christmas! ✉️');
      }
      switchTab('chit');
    });

    socket.on('grand_reveal_event', () => {
      runGrandRevealCeremony();
    });

    socket.on('secret_ping', ({ title, body }) => {
      playSound('message');
      showToast(body, 'festive', title);
    });

    socket.on('chat_message', (msg) => {
      if (!roomState) return;
      if (!roomState.chatMessages) roomState.chatMessages = [];
      if (!roomState.chatMessages.some((m) => m.id === msg.id)) {
        roomState.chatMessages.push(msg);
      }
      renderPublicChat();
      if (currentTab !== 'lounge') {
        unreadLounge++;
        updateTabBadges();
        playSound('message');
      } else if (roomState.me && msg.senderId !== roomState.me.id) {
        playSound('message');
      }
    });

    socket.on('user_typing', ({ name, isTyping }) => {
      const bar = document.getElementById('chat-typing-bar');
      const txt = document.getElementById('chat-typing-text');
      if (!bar || !txt) return;
      if (isTyping) {
        txt.textContent = `${name} is typing...`;
        bar.classList.remove('opacity-0');
      } else {
        bar.classList.add('opacity-0');
      }
    });

    socket.on('toast', ({ type, message }) => {
      showToast(message, type || 'info');
    });

    socket.on('connect_error', () => {
      // Token may no longer be valid after server reset
    });
  }

  // ==========================================
  // NAVIGATION TABS
  // ==========================================
  window.switchTab = function (tab) {
    currentTab = tab;
    const tabs = ['chit', 'child', 'ma', 'lounge', 'verify', 'reveal'];
    const showVerifyTab = Boolean(roomState && roomState.me?.isHost && roomState.phase === 'playing');
    const showRevealTab = Boolean(roomState && roomState.phase === 'revealed');
    tabs.forEach((t) => {
      const panel = document.getElementById(`tab-content-${t}`);
      const dBtn = document.getElementById(`tab-btn-${t}`);
      const mBtn = document.getElementById(`mobile-tab-btn-${t}`);
      const active = t === tab;

      if (panel) panel.classList.toggle('hidden', !active);
      if (dBtn) {
        const shouldHide = (t === 'reveal' && !showRevealTab) || (t === 'verify' && !showVerifyTab);
        if (active) {
          dBtn.className = `tab-btn ${shouldHide ? 'hidden' : ''} px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all bg-indigo-600 text-white shadow-md shadow-indigo-600/30`;
        } else {
          const tint = t === 'reveal'
            ? 'text-amber-300 hover:text-white hover:bg-amber-500/20'
            : t === 'verify'
              ? 'text-emerald-300 hover:text-white hover:bg-emerald-500/20'
              : 'text-slate-400 hover:text-white hover:bg-slate-800/80';
          dBtn.className = `tab-btn ${shouldHide ? 'hidden' : ''} px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all ${tint}`;
        }
      }
      if (mBtn) {
        const shouldHide = (t === 'reveal' && !showRevealTab) || (t === 'verify' && !showVerifyTab);
        mBtn.className = active
          ? 'px-2.5 py-1.5 rounded-lg font-bold text-indigo-400 bg-indigo-500/10 whitespace-nowrap'
          : `px-2.5 py-1.5 rounded-lg font-bold ${t === 'verify' ? 'text-emerald-300' : t === 'reveal' ? 'text-amber-300' : 'text-slate-400'} whitespace-nowrap`;
        if (shouldHide) {
          mBtn.classList.add('hidden');
        }
      }
    });

    if (tab === 'lounge') {
      unreadLounge = 0;
      updateTabBadges();
      const box = document.getElementById('chat-messages');
      if (box) box.scrollTop = box.scrollHeight;
    }
  };

  window.switchLoungeSide = function (side) {
    currentLoungeSide = side;
    const feedBtn = document.getElementById('lounge-side-feed-btn');
    const lbBtn = document.getElementById('lounge-side-lb-btn');
    const feedList = document.getElementById('public-feed-list');
    const lbList = document.getElementById('leaderboard-list');

    if (side === 'feed') {
      feedBtn.className = 'flex-1 py-3 text-xs font-black text-white border-b-2 border-indigo-500 bg-slate-900/50';
      lbBtn.className = 'flex-1 py-3 text-xs font-black text-slate-400 hover:text-white';
      feedList.classList.remove('hidden');
      lbList.classList.add('hidden');
    } else {
      lbBtn.className = 'flex-1 py-3 text-xs font-black text-white border-b-2 border-amber-500 bg-slate-900/50';
      feedBtn.className = 'flex-1 py-3 text-xs font-black text-slate-400 hover:text-white';
      lbList.classList.remove('hidden');
      feedList.classList.add('hidden');
    }
  };

  // ==========================================
  // GAME ACTIONS
  // ==========================================
  window.exportRoomBackup = async function () {
    if (!authToken || !roomState) return;
    try {
      const res = await fetch('/api/rooms/backup', {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not export backup');
      const blob = new Blob([JSON.stringify(data.backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `chrismaverse-${roomState.code}-backup.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Room backup downloaded! Keep it safe to restore anytime.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  window.triggerBackupRestore = function () {
    const input = document.getElementById('restore-backup-file');
    if (input) input.click();
  };

  window.copyInviteLink = function () {
    if (!roomState) return;
    const url = `${window.location.origin}/?room=${encodeURIComponent(roomState.code)}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(() => {
        showToast(`Copied invite link for room ${roomState.code}!`, 'success');
      });
    } else {
      showToast(`Share room code: ${roomState.code}`, 'info');
    }
    playSound('click');
  };

  window.openAddParticipantModal = function () {
    if (!roomState || !roomState.me?.isHost || roomState.phase !== 'lobby') return;
    const modal = document.getElementById('add-participant-modal');
    const errBox = document.getElementById('add-player-error');
    if (errBox) errBox.classList.add('hidden');
    if (modal) {
      modal.classList.remove('hidden');
      const nameInput = document.getElementById('add-player-name');
      if (nameInput) nameInput.focus();
    }
    playSound('click');
  };

  window.closeAddParticipantModal = function () {
    const modal = document.getElementById('add-participant-modal');
    if (modal) modal.classList.add('hidden');
  };

  window.selectAddPlayerAvatar = function (emoji, btn) {
    const input = document.getElementById('add-player-avatar');
    if (input) input.value = emoji;
    document.querySelectorAll('.add-avatar-btn').forEach((b) => {
      b.className = 'add-avatar-btn h-8 rounded-xl text-base flex items-center justify-center hover:bg-slate-800 border border-transparent transition';
    });
    if (btn) {
      btn.className = 'add-avatar-btn h-8 rounded-xl text-base flex items-center justify-center bg-emerald-600/40 border border-emerald-400 transition';
    }
    playSound('click');
  };

  window.addBotPlayer = function () {
    if (!socket) return;
    socket.emit('add_bot');
    playSound('click');
  };

  window.removePlayer = function (targetId, targetName = 'this participant') {
    if (!socket) return;
    if (!confirm(`Remove ${targetName} from the lobby?`)) return;
    socket.emit('remove_player', { targetId });
    playSound('click');
  };

  window.confirmStopGame = function () {
    if (!socket || !roomState || !roomState.me?.isHost || roomState.phase === 'lobby') return;
    if (
      confirm(
        'Stop the current game and return everyone to the Lobby?\n\nCurrent chits, dares, and secret chats will be cleared so you can add/remove participants, reset everyone\'s XP to 0, and start from the beginning.'
      )
    ) {
      socket.emit('stop_game', { resetXp: false });
      playSound('click');
    }
  };

  window.openEditPairingsModal = function () {
    if (!socket || !roomState || !roomState.me?.isHost || roomState.phase !== 'playing') return;
    socket.emit('get_host_assignments');
    playSound('click');
  };

  window.closeEditPairingsModal = function () {
    const modal = document.getElementById('edit-pairings-modal');
    if (modal) modal.classList.add('hidden');
    hostOriginalAssignments = null;
    hostDraftAssignments = null;
  };

  window.onDraftPairingChange = function (maId, newChildId) {
    if (!hostDraftAssignments || !maId || !newChildId || maId === newChildId) return;
    const oldChildId = hostDraftAssignments[maId] || '';
    if (oldChildId === newChildId) return;

    // Auto-swap with whoever currently has newChildId when it doesn't cause a self-pairing
    const otherMaId = Object.keys(hostDraftAssignments).find(
      (id) => id !== maId && hostDraftAssignments[id] === newChildId
    );
    hostDraftAssignments[maId] = newChildId;
    if (otherMaId && oldChildId && otherMaId !== oldChildId) {
      hostDraftAssignments[otherMaId] = oldChildId;
    }
    renderEditPairingsModal();
    playSound('click');
  };

  function validateDraftPairings() {
    const players = roomState?.players || [];
    const draft = hostDraftAssignments || {};
    const orig = hostOriginalAssignments || {};
    const childCount = new Map();
    const selfErrors = [];
    const missingErrors = [];
    let changedCount = 0;

    for (const p of players) {
      const cid = draft[p.id] || '';
      if ((orig[p.id] || '') !== cid) changedCount += 1;
      if (!cid) {
        missingErrors.push(p.name);
        continue;
      }
      if (cid === p.id) {
        selfErrors.push(p.name);
      }
      childCount.set(cid, (childCount.get(cid) || 0) + 1);
    }

    const duplicates = [];
    const unassignedChildren = [];
    for (const p of players) {
      const cnt = childCount.get(p.id) || 0;
      if (cnt > 1) duplicates.push(p.name);
      if (cnt === 0) unassignedChildren.push(p.name);
    }

    const valid =
      players.length >= 3 &&
      missingErrors.length === 0 &&
      selfErrors.length === 0 &&
      duplicates.length === 0 &&
      unassignedChildren.length === 0;

    return { valid, changedCount, childCount, duplicates, unassignedChildren, missingErrors, selfErrors };
  }

  function renderEditPairingsModal() {
    if (!roomState || !hostDraftAssignments) return;
    const listEl = document.getElementById('edit-pairings-list');
    const statusEl = document.getElementById('edit-pairings-status');
    const saveBtn = document.getElementById('btn-save-pairings');
    if (!listEl || !statusEl || !saveBtn) return;

    const players = roomState.players || [];
    const draft = hostDraftAssignments;
    const orig = hostOriginalAssignments || {};
    const check = validateDraftPairings();

    listEl.innerHTML = players
      .map((ma) => {
        const selectedChildId = draft[ma.id] || '';
        const isChanged = (orig[ma.id] || '') !== selectedChildId;
        const isDup = selectedChildId && (check.childCount.get(selectedChildId) || 0) > 1;
        const isMissing = !selectedChildId;

        const optionsHtml = [
          `<option value="">-- Choose Chris Child --</option>`,
          ...players
            .filter((c) => c.id !== ma.id)
            .map((c) => {
              const ig = c.instagramHandle ? ` (@${c.instagramHandle})` : '';
              return `<option value="${c.id}" ${selectedChildId === c.id ? 'selected' : ''}>${escapeHtml(c.avatar)} ${escapeHtml(c.name)}${escapeHtml(ig)}</option>`;
            })
        ].join('');

        return `
          <div class="p-3 rounded-2xl bg-slate-900/80 border ${
            isDup || isMissing
              ? 'border-rose-500/60'
              : isChanged
                ? 'border-amber-500/50'
                : 'border-slate-800'
          } flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="text-xl shrink-0">${escapeHtml(ma.avatar)}</span>
              <div class="min-w-0">
                <div class="text-xs font-bold text-white truncate">
                  ${escapeHtml(ma.name)}
                  ${ma.id === roomState.me.id ? '<span class="text-[10px] text-indigo-300 font-mono">(You)</span>' : ''}
                </div>
                <div class="text-[10px] text-slate-400 font-mono">Chris Ma</div>
              </div>
              ${isChanged ? '<span class="px-2 py-0.5 rounded-full text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 shrink-0">Changed</span>' : ''}
              ${isDup ? '<span class="px-2 py-0.5 rounded-full text-[9px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40 shrink-0">Duplicate</span>' : ''}
            </div>
            <div class="flex items-center gap-2 sm:w-72 shrink-0">
              <span class="text-pink-400 text-xs font-black hidden sm:inline">➔</span>
              <select onchange="onDraftPairingChange('${ma.id}', this.value)"
                class="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:ring-2 focus:ring-indigo-500">
                ${optionsHtml}
              </select>
            </div>
          </div>
        `;
      })
      .join('');

    if (check.valid) {
      statusEl.className = 'text-xs px-3.5 py-2.5 rounded-xl border border-emerald-500/40 bg-emerald-950/30 text-emerald-200 shrink-0';
      statusEl.textContent =
        check.changedCount > 0
          ? `✅ Valid 1-to-1 pairings (${players.length}/${players.length}) · ${check.changedCount} Chris Ma assignment(s) changed.`
          : `✅ Valid 1-to-1 pairings (${players.length}/${players.length}). Change any dropdown above to reassign.`;
    } else {
      const issues = [];
      if (check.missingErrors.length > 0) issues.push(`Needs Chris Child: ${check.missingErrors.join(', ')}`);
      if (check.duplicates.length > 0) issues.push(`Assigned multiple times: ${check.duplicates.join(', ')}`);
      if (check.unassignedChildren.length > 0) issues.push(`Missing a Chris Ma: ${check.unassignedChildren.join(', ')}`);
      statusEl.className = 'text-xs px-3.5 py-2.5 rounded-xl border border-rose-500/50 bg-rose-950/40 text-rose-200 shrink-0';
      statusEl.textContent = `⚠️ ${issues.join(' · ')}`;
    }

    saveBtn.disabled = !check.valid || check.changedCount === 0;
  }

  window.saveHostPairings = function () {
    if (!socket || !roomState || !roomState.me?.isHost || !hostDraftAssignments) return;
    const check = validateDraftPairings();
    if (!check.valid || check.changedCount === 0) return;

    const notifyViaDm = Boolean(document.getElementById('edit-pairings-send-dm')?.checked);
    if (
      !confirm(
        `Save updated pairings for ${check.changedCount} Chris Ma(s)?\n\nSecret chats and dares for changed pairs will be cleared so identities stay secret.`
      )
    ) {
      return;
    }
    socket.emit('update_assignments', {
      assignments: hostDraftAssignments,
      notifyViaDm
    });
    playSound('win');
  };

  window.resetAllXp = function () {
    if (!socket || !roomState || !roomState.me?.isHost) return;
    if (roomState.phase !== 'lobby') {
      showToast('Stop the game first to reset XP in the Lobby.', 'error');
      return;
    }
    if (confirm("Set everyone's XP (and dare counts) to 0 for a fresh start?")) {
      socket.emit('reset_all_xp');
      playSound('click');
    }
  };

  window.drawChits = function () {
    if (!socket) return;
    socket.emit('draw_chits');
  };

  window.startManualPick = function () {
    if (!socket) return;
    socket.emit('start_manual_pick');
  };

  window.pickMyChild = function (childId, childName) {
    if (!socket) return;
    if (confirm(`Lock in ${childName} as your permanent Chris Child until Christmas? This cannot be changed!`)) {
      socket.emit('pick_my_child', { childId });
      chitFlipped = true;
      playSound('win');
      fireConfetti(false);
    }
  };

  window.flipSecretChit = function () {
    if (!roomState || roomState.phase === 'lobby') return;
    chitFlipped = !chitFlipped;
    const inner = document.getElementById('chit-card-inner');
    if (inner) inner.classList.toggle('is-flipped', chitFlipped);

    if (chitFlipped) {
      playSound('win');
      if (roomState.me && !roomState.me.hasPeeked && socket) {
        socket.emit('mark_peeked');
        fireConfetti(false);
      }
    } else {
      playSound('click');
    }
  };

  window.togglePrivacyBlur = function () {
    secretBlurred = !secretBlurred;
    const content = document.getElementById('chit-secret-content');
    const btn = document.getElementById('btn-privacy-blur');
    if (content) content.classList.toggle('secret-blurred', secretBlurred);
    if (btn) {
      btn.innerHTML = secretBlurred
        ? '<i class="fa-solid fa-eye"></i><span>Show Secret</span>'
        : '<i class="fa-solid fa-eye-slash"></i><span>Hide / Blur</span>';
    }
    playSound('click');
  };

  window.rollRandomDare = function () {
    if (getDareCooldownRemainingMs() > 0) return;
    const input = document.getElementById('dare-title-input');
    if (!input) return;
    const pick = DARE_ROULETTE[Math.floor(Math.random() * DARE_ROULETTE.length)];
    input.value = pick;
    playSound('click');
  };

  window.submitDareCompletion = function (taskId) {
    if (!socket) return;
    const noteEl = document.getElementById(`proof-note-${taskId}`);
    const proofNote = noteEl ? noteEl.value.trim() : 'Completed! 🎉';
    socket.emit('submit_dare', { taskId, proofNote: proofNote || 'Completed! 🎉' });
    playSound('win');
  };

  window.requestAlternateDare = function (taskId) {
    if (!socket || !roomState || !roomState.me) return;
    const remaining = roomState.me.alternateDaresRemaining ?? 0;
    const max = roomState.me.maxAlternateDares ?? 3;
    if (remaining <= 0) {
      showToast(`You have already used all ${max}/${max} alternate dare requests!`, 'error');
      return;
    }
    if (!confirm(`Not comfortable with this dare? Request an alternate dare from your Secret Chris Ma? (${remaining}/${max} requests remaining)`)) {
      return;
    }
    socket.emit('request_alternate_dare', { taskId });
    playSound('click');
  };

  window.hostVerifyDare = function (taskId, decision) {
    if (!socket || !roomState || !roomState.me?.isHost) return;
    const fbEl = document.getElementById(`host-verify-note-${taskId}`);
    const feedback = fbEl ? fbEl.value.trim() : '';
    socket.emit('host_verify_dare', { taskId, decision, feedback });
    playSound(decision === 'approve' ? 'win' : 'click');
  };

  window.toggleHostVerifyEdit = function (taskId) {
    if (!roomState || !roomState.me?.isHost) return;
    if (!taskId || editingVerifyTaskId === taskId) {
      editingVerifyTaskId = null;
    } else {
      editingVerifyTaskId = taskId;
      if (editingVerifyNotes[taskId] === undefined) {
        const q = roomState.hostVerificationQueue || {};
        const allReviewed = [...(q.recentlyVerified || []), ...(q.recentlyRedo || [])];
        const item = allReviewed.find((t) => t.id === taskId);
        editingVerifyNotes[taskId] = item ? (item.maFeedback || '') : '';
      }
    }
    renderHostVerificationSection();
    playSound('click');
  };

  window.updateHostVerifyEditNote = function (taskId, value) {
    editingVerifyNotes[taskId] = value;
  };

  window.hostEditDareVerification = function (taskId, decision) {
    if (!socket || !roomState || !roomState.me?.isHost) return;
    const fbEl = document.getElementById(`host-edit-verify-note-${taskId}`);
    const feedback = fbEl ? fbEl.value.trim() : String(editingVerifyNotes[taskId] || '').trim();
    delete editingVerifyNotes[taskId];
    editingVerifyTaskId = null;
    socket.emit('host_edit_dare_verification', { taskId, decision, feedback });
    playSound(decision === 'approve' ? 'win' : 'click');
  };

  window.retryCompletionInstagramDM = function (taskId) {
    if (!socket || !roomState || !roomState.me?.isHost) return;
    socket.emit('retry_completion_ig_dm', { taskId });
    playSound('click');
  };

  window.retryRedoInstagramDM = function (taskId) {
    if (!socket || !roomState || !roomState.me?.isHost) return;
    socket.emit('retry_redo_ig_dm', { taskId });
    playSound('click');
  };

  window.syncIgDareReplies = function () {
    if (!socket || !roomState || !roomState.me?.isHost) return;
    socket.emit('sync_ig_dare_replies');
    playSound('click');
  };

  window.reviewDare = function (taskId, decision) {
    if (!socket) return;
    const fbEl = document.getElementById(`feedback-note-${taskId}`);
    const feedback = fbEl ? fbEl.value.trim() : '';
    socket.emit('host_verify_dare', { taskId, decision, feedback });
    playSound(decision === 'approve' ? 'win' : 'click');
  };

  window.retryInstagramDM = function (taskId) {
    if (!socket) return;
    socket.emit('retry_ig_dm', { taskId });
    playSound('click');
  };

  window.resendMyWelcomeDM = function () {
    if (!socket || !roomState || roomState.phase !== 'playing') return;
    socket.emit('resend_my_welcome_dm');
    playSound('click');
  };

  window.resendAllWelcomeDMs = function () {
    if (!socket || !roomState || roomState.phase !== 'playing') return;
    if (confirm('Resend Instagram welcome DMs & follow requests to all assigned participants?')) {
      socket.emit('resend_all_welcome_dms');
      playSound('click');
    }
  };

  window.sendDareRemindersNow = function (target = 'both') {
    if (!socket || !roomState || roomState.phase !== 'playing') return;
    const cleanTarget = ['both', 'ma', 'child'].includes(target) ? target : 'both';
    socket.emit('send_dare_reminders', { target: cleanTarget });
    playSound('click');
  };

  window.sendDareReminders = window.sendDareRemindersNow;

  window.lockGuess = function (suspectId) {
    if (!socket || !roomState || roomState.phase !== 'playing') return;
    socket.emit('lock_guess', { suspectId });
    playSound('click');
  };

  window.reactFeed = function (feedId, emoji) {
    if (!socket) return;
    socket.emit('react_feed', { feedId, emoji });
    playSound('click');
  };

  window.confirmGrandReveal = function () {
    if (!socket || !roomState) return;
    if (confirm('Ready for the Grand Reveal? Every secret Chris Ma & Chris Child pair will be unmasked to the whole room!')) {
      socket.emit('trigger_reveal');
    }
  };

  window.startNextRound = function () {
    if (!socket) return;
    socket.emit('next_round');
    switchTab('chit');
  };

  window.insertChatEmoji = function (emoji) {
    const input = document.getElementById('chat-input');
    if (!input) return;
    input.value += emoji;
    input.focus();
  };

  function runGrandRevealCeremony() {
    const modal = document.getElementById('reveal-countdown-modal');
    const numEl = document.getElementById('reveal-countdown-number');
    if (!modal || !numEl) {
      switchTab('reveal');
      fireConfetti(true);
      return;
    }

    let count = 3;
    numEl.textContent = String(count);
    modal.classList.remove('hidden');
    playSound('click');

    const timer = setInterval(() => {
      count--;
      if (count > 0) {
        numEl.textContent = String(count);
        playSound('click');
      } else {
        clearInterval(timer);
        modal.classList.add('hidden');
        switchTab('reveal');
        playSound('reveal');
        fireConfetti(true);
        showToast('Every Secret Chris Ma has been unmasked!', 'festive', 'Grand Reveal 🎉');
      }
    }, 800);
  }

  // ==========================================
  // RENDERING
  // ==========================================
  function renderAll() {
    if (!roomState || !roomState.me) return;
    renderHeader();
    updateTabBadges();
    renderLobbyAndChit();
    renderMyChrisChildTab();
    renderMyChrisMaTab();
    renderPublicChat();
    renderPublicFeedAndLeaderboard();
    renderRevealTab();
  }

  function renderHeader() {
    const me = roomState.me;
    document.getElementById('header-room-name').textContent = roomState.name;
    document.getElementById('header-room-code').textContent = roomState.code;
    document.getElementById('header-round-badge').textContent = `R${roomState.roundNumber || 1}`;

    const onlineCount = roomState.players.filter((p) => p.online).length;
    document.getElementById('header-online-count').textContent = `${onlineCount}/${roomState.players.length} Online`;

    document.getElementById('nav-user-avatar').textContent = me.avatar;
    document.getElementById('nav-user-name').textContent = me.name;
    document.getElementById('nav-user-xp').textContent = me.xp || 0;
    document.getElementById('nav-host-badge').classList.toggle('hidden', !me.isHost);

    const verifyDesktop = document.getElementById('tab-btn-verify');
    const verifyMobile = document.getElementById('mobile-tab-btn-verify');
    const showVerifyTab = Boolean(me.isHost && roomState.phase === 'playing');
    if (verifyDesktop) verifyDesktop.classList.toggle('hidden', !showVerifyTab);
    if (verifyMobile) verifyMobile.classList.toggle('hidden', !showVerifyTab);
    if (!showVerifyTab && currentTab === 'verify') {
      switchTab('chit');
    }

    const revealDesktop = document.getElementById('tab-btn-reveal');
    const revealMobile = document.getElementById('mobile-tab-btn-reveal');
    const isRevealed = roomState.phase === 'revealed';
    if (revealDesktop) revealDesktop.classList.toggle('hidden', !isRevealed);
    if (revealMobile) revealMobile.classList.toggle('hidden', !isRevealed);
    if (!isRevealed && currentTab === 'reveal') {
      switchTab('chit');
    }
  }

  function updateTabBadges() {
    if (!roomState) return;
    const hostPendingVerify = roomState.me?.isHost && roomState.hostVerificationQueue
      ? (roomState.hostVerificationQueue.pending || []).length
      : 0;
    const maPending = (roomState.tasksFromMyMa || []).filter((t) => t.status === 'pending').length;

    const bHostVerify = document.getElementById('badge-host-verify');
    if (bHostVerify) {
      bHostVerify.textContent = hostPendingVerify;
      bHostVerify.classList.toggle('hidden', hostPendingVerify === 0);
    }
    const bMobileHostVerify = document.getElementById('mobile-badge-host-verify');
    if (bMobileHostVerify) {
      bMobileHostVerify.textContent = hostPendingVerify;
      bMobileHostVerify.classList.toggle('hidden', hostPendingVerify === 0);
    }

    const bChild = document.getElementById('badge-child-pending');
    if (bChild) {
      bChild.classList.add('hidden');
    }

    const bMa = document.getElementById('badge-ma-pending');
    if (bMa) {
      bMa.textContent = maPending;
      bMa.classList.toggle('hidden', maPending === 0);
    }

    const bChat = document.getElementById('badge-chat-unread');
    if (bChat) {
      bChat.textContent = unreadLounge;
      bChat.classList.toggle('hidden', unreadLounge === 0);
    }
  }

  function renderHostOutcomeIgBadge(t, kind) {
    const isRedo = kind === 'redo';
    const status = isRedo ? t.redoIgStatus : t.completionIgStatus;
    const targetHandle = isRedo ? t.redoIgTargetHandle : t.completionIgTargetHandle;
    const detail = isRedo ? t.redoIgDetail : t.completionIgDetail;
    const label = isRedo ? 'Redo DM' : 'Completion DM';
    const retryHandler = isRedo ? 'retryRedoInstagramDM' : 'retryCompletionInstagramDM';
    const igTarget = targetHandle ? `@${targetHandle}` : (t.childInstagramHandle ? `@${t.childInstagramHandle}` : 'IG');
    if (status === 'sent') {
      return `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-pink-500/15 text-pink-300 border border-pink-500/30">📸 ${label} Sent to ${escapeHtml(igTarget)}</span>`;
    }
    if (status === 'sending') {
      return `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 animate-pulse">⏳ Sending ${label}...</span>`;
    }
    if (status === 'failed') {
      return `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30" title="${escapeHtml(detail || '')}">⚠️ ${label} Failed</span> <button type="button" onclick="${retryHandler}('${t.id}')" class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-pink-600 hover:bg-pink-500 text-white transition">Retry DM</button>`;
    }
    if (status === 'dry_run') {
      return `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-pink-300 border border-pink-500/20" title="${escapeHtml(detail || '')}">📸 ${label} Preview (${escapeHtml(igTarget)})</span>`;
    }
    if (status === 'skipped') {
      return `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700" title="${escapeHtml(detail || '')}">IG Skipped (No handle)</span>`;
    }
    return '';
  }

  function renderReviewedHostDareCard(t, kind) {
    const isApproved = kind === 'approved';
    const isEditing = editingVerifyTaskId === t.id;
    const draftNote = editingVerifyNotes[t.id] !== undefined ? editingVerifyNotes[t.id] : (t.maFeedback || '');
    const statusPill = isApproved
      ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">Verified ✅ (+${t.xpReward} XP)</span>`
      : '<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40">Needs Redo 🔄</span>';
    const igBadge = renderHostOutcomeIgBadge(t, isApproved ? 'completion' : 'redo');
    const borderClass = isEditing ? 'border-amber-400/50 bg-slate-900/90' : 'border-slate-800 bg-slate-900/60';

    const editPanelHtml = isEditing
      ? `
        <div class="mt-2.5 pt-2.5 border-t border-slate-800/80 space-y-2.5">
          <div class="text-xs text-indigo-200 bg-indigo-950/50 border border-indigo-800/50 p-2.5 rounded-xl">
            <strong>Child's Proof:</strong> ${escapeHtml(t.proofNote || 'Completed!')}
          </div>
          <input type="text" id="host-edit-verify-note-${t.id}" value="${escapeHtml(draftNote)}"
            oninput="updateHostVerifyEditNote('${t.id}', this.value)"
            placeholder="${isApproved ? 'Redo reason or updated host note...' : 'Updated verification or redo note...'}"
            class="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white">
          <div class="flex flex-wrap items-center gap-2">
            ${isApproved
              ? `
                <button type="button" onclick="hostEditDareVerification('${t.id}', 'retry')" class="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold transition">Change to Redo &amp; Send DM 🔄</button>
                <button type="button" onclick="hostEditDareVerification('${t.id}', 'pending_review')" class="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition">Move to Waiting Queue ↩️</button>
                <button type="button" onclick="hostEditDareVerification('${t.id}', 'approve')" class="px-3 py-1.5 rounded-xl bg-emerald-700/80 hover:bg-emerald-600 text-white text-xs font-bold transition">Save Note 💾</button>
              `
              : `
                <button type="button" onclick="hostEditDareVerification('${t.id}', 'approve')" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition">Switch to Verified &amp; Send DM ✅</button>
                <button type="button" onclick="hostEditDareVerification('${t.id}', 'retry')" class="px-3 py-1.5 rounded-xl bg-amber-600/80 hover:bg-amber-500 text-white text-xs font-bold transition">Update Redo &amp; Resend DM 🔄</button>
                <button type="button" onclick="hostEditDareVerification('${t.id}', 'pending_review')" class="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition">Move to Waiting Queue ↩️</button>
              `
            }
            <button type="button" onclick="toggleHostVerifyEdit(null)" class="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-400 border border-slate-700 text-xs font-bold transition">Cancel</button>
          </div>
        </div>
      `
      : (t.maFeedback ? `<div class="text-[11px] text-slate-400 mt-1 truncate">Host note: ${escapeHtml(t.maFeedback)}</div>` : '');

    return `
      <div class="px-3.5 py-2.5 rounded-2xl border ${borderClass}">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2 min-w-0 flex-wrap">
            <span>${escapeHtml(t.childAvatar)}</span>
            <span class="text-xs font-bold text-white">${escapeHtml(t.childName)}</span>
            <span class="text-[11px] text-slate-400 truncate max-w-[220px]">"${escapeHtml(t.title)}"</span>
            ${statusPill}
          </div>
          <div class="flex items-center gap-1.5 flex-wrap">
            ${igBadge}
            <button type="button" onclick="toggleHostVerifyEdit('${t.id}')" class="text-[10px] font-bold px-2.5 py-1 rounded-full border ${isEditing ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'} transition">
              ${isEditing ? 'Close ✕' : 'Edit ✏️'}
            </button>
          </div>
        </div>
        ${editPanelHtml}
      </div>
    `;
  }

  function renderHostVerificationSection() {
    if (!roomState || !roomState.me) return;
    const isHost = roomState.me.isHost;
    const phase = roomState.phase;
    const verifySection = document.getElementById('host-verification-section');
    const verifyList = document.getElementById('host-verification-list');
    const verifyCountPill = document.getElementById('host-verify-count-pill');
    const verifyPageCountPill = document.getElementById('host-verify-page-count-pill');
    if (!verifySection || !verifyList) return;

    const showVerify = isHost && phase === 'playing';
    verifySection.classList.toggle('hidden', !showVerify);
    if (!showVerify) return;

    const q = roomState.hostVerificationQueue || { pending: [], recentlyVerified: [], recentlyRedo: [] };
    const pending = q.pending || [];
    const recent = q.recentlyVerified || [];
    const recentRedo = q.recentlyRedo || [];

    [verifyCountPill, verifyPageCountPill].forEach((pillEl) => {
      if (!pillEl) return;
      pillEl.textContent = pending.length === 0 ? '0 Waiting' : `${pending.length} Waiting Verification`;
      pillEl.className = pending.length > 0
        ? 'px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 animate-pulse'
        : 'px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-300 border border-slate-700';
    });

    const activeEditInputId = editingVerifyTaskId ? `host-edit-verify-note-${editingVerifyTaskId}` : null;
    const activeEl = document.activeElement;
    const shouldRestoreFocus = Boolean(activeEditInputId && activeEl && activeEl.id === activeEditInputId);
    const selStart = shouldRestoreFocus ? activeEl.selectionStart : null;
    const selEnd = shouldRestoreFocus ? activeEl.selectionEnd : null;

    if (pending.length === 0 && recent.length === 0 && recentRedo.length === 0) {
      verifyList.innerHTML = '<div class="text-xs text-slate-400 py-2">No submitted dares waiting for verification yet. When a Chris Child taps "I Did It! ✅" or replies "dare completed" on Instagram DM, it will appear right here!</div>';
      return;
    }

    const pendingHtml = pending.map((t) => `
      <div class="p-4 rounded-2xl bg-slate-900/90 border border-amber-500/35 space-y-2.5">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-lg">${escapeHtml(t.childAvatar)}</span>
            <span class="text-xs font-black text-white">${escapeHtml(t.childName)}</span>
            ${t.childInstagramHandle ? `<span class="text-[10px] font-mono text-pink-300">@${escapeHtml(t.childInstagramHandle)}</span>` : ''}
            <span class="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">${escapeHtml(t.dayLabel)} · +${t.xpReward} XP</span>
            ${t.submittedVia === 'instagram_dm' ? '<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-pink-500/15 text-pink-300 border border-pink-500/30">📸 Via IG DM</span>' : ''}
          </div>
          <span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40">Needs Host Verification</span>
        </div>
        <div class="text-sm font-bold text-white">${escapeHtml(t.title)}</div>
        <div class="text-xs text-indigo-200 bg-indigo-950/50 border border-indigo-800/50 p-2.5 rounded-xl"><strong>Child's Proof:</strong> ${escapeHtml(t.proofNote || 'Completed!')}</div>
        <div class="flex flex-col sm:flex-row gap-2 pt-1">
          <input type="text" id="host-verify-note-${t.id}" placeholder="Optional note (e.g. Verified! Awesome job! 🎉)" class="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white">
          <button type="button" onclick="hostVerifyDare('${t.id}', 'approve')" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition shrink-0">Verify &amp; Send DM ✅</button>
          <button type="button" onclick="hostVerifyDare('${t.id}', 'retry')" class="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold transition shrink-0">Needs Redo &amp; Send DM 🔄</button>
        </div>
      </div>
    `).join('');

    const recentHtml = recent.length > 0 ? `
      <div class="pt-2 border-t border-slate-800/80 space-y-2">
        <div class="text-[10px] font-mono uppercase tracking-wider text-slate-400">Recently Verified (Click Edit ✏️ to change to Redo)</div>
        ${recent.map((t) => renderReviewedHostDareCard(t, 'approved')).join('')}
      </div>
    ` : '';

    const recentRedoHtml = recentRedo.length > 0 ? `
      <div class="pt-2 border-t border-slate-800/80 space-y-2">
        <div class="text-[10px] font-mono uppercase tracking-wider text-slate-400">Recently Sent Back for Redo</div>
        ${recentRedo.map((t) => renderReviewedHostDareCard(t, 'redo')).join('')}
      </div>
    ` : '';

    verifyList.innerHTML = pendingHtml + recentHtml + recentRedoHtml;

    if (shouldRestoreFocus) {
      const restored = document.getElementById(activeEditInputId);
      if (restored) {
        restored.focus();
        if (typeof selStart === 'number' && typeof selEnd === 'number') {
          restored.setSelectionRange(selStart, selEnd);
        }
      }
    }
  }

  function renderLobbyAndChit() {
    const me = roomState.me;
    const isHost = me.isHost;
    const phase = roomState.phase;

    document.getElementById('lobby-budget').textContent = roomState.budget || 'Fun Surprise';
    document.getElementById('lobby-player-count').textContent = roomState.players.length;
    updateChristmasTimers();

    const dbPill = document.getElementById('db-status-pill');
    if (dbPill) {
      if (roomState.persistentDb) {
        dbPill.className = 'px-2.5 py-1 rounded-full text-[10px] font-mono font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
        dbPill.textContent = '🗄️ Cloud DB Auto-Saved';
        dbPill.title = 'Room data is automatically persisted to PostgreSQL on every change.';
      } else if (roomState.dbConfigured) {
        dbPill.className = 'px-2.5 py-1 rounded-full text-[10px] font-mono font-bold bg-rose-500/15 text-rose-300 border border-rose-500/40';
        dbPill.textContent = '⚠️ Cloud DB Error (Temp File Fallback)';
        dbPill.title = roomState.dbError || 'PostgreSQL connection failed; check Render DATABASE_URL and logs.';
      } else {
        dbPill.className = 'px-2.5 py-1 rounded-full text-[10px] font-mono font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30';
        dbPill.textContent = '💾 File Storage (Set DATABASE_URL for cloud persistence)';
        dbPill.title = 'Local JSON file storage only; resets on ephemeral hosts.';
      }
    }

    const pill = document.getElementById('phase-pill');
    const headline = document.getElementById('lobby-headline');
    const subtext = document.getElementById('lobby-subtext');

    if (phase === 'lobby') {
      pill.className = 'px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-wider bg-indigo-500/20 text-indigo-300 border border-indigo-500/40';
      pill.textContent = `Christmas Season #${roomState.roundNumber} · Lobby`;
      headline.textContent = 'Gathering Friends for Christmas Pairing 🎄';
      subtext.textContent = 'Once at least 3 players join, draw chits (or pick once) to lock everyone\'s Chris Child until Christmas!';
    } else if (phase === 'playing') {
      pill.className = 'px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 animate-pulse';
      pill.textContent = `Season #${roomState.roundNumber} · Locked Till Christmas`;
      headline.textContent = roomState.myChrisChild
        ? `${roomState.myChrisChild.name} is Your Chris Child Till Christmas! 🔒`
        : 'Pick Your Chris Child Once (Locked Till Christmas) 🔒';
      subtext.textContent = 'Your Chris Child never changes! Keep sending new dares & clues every day until the Christmas Grand Reveal.';
    } else {
      pill.className = 'px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-wider bg-amber-500/20 text-amber-300 border border-amber-500/40';
      pill.textContent = `Season #${roomState.roundNumber} · Revealed`;
      headline.textContent = 'Christmas Grand Reveal Complete! 🎉';
      subtext.textContent = 'Check the Grand Reveal tab to see the full Chris Ma — Chris Child chain & award winners!';
    }

    const exportBtn = document.getElementById('btn-export-backup');
    if (exportBtn) {
      exportBtn.classList.toggle('hidden', !isHost);
      const labelSpan = exportBtn.querySelector('span');
      if (labelSpan) {
        labelSpan.textContent = roomState.persistentDb ? 'Export Backup (Optional)' : 'Save Room Backup';
      }
      exportBtn.title = roomState.persistentDb
        ? 'Your room auto-saves to Cloud DB. Optional manual JSON export.'
        : 'Download room backup JSON';
    }
    const addParticipantBtn = document.getElementById('btn-add-participant');
    if (addParticipantBtn) {
      addParticipantBtn.classList.toggle('hidden', !(isHost && phase === 'lobby'));
    }
    document.getElementById('btn-add-bot').classList.toggle('hidden', !(isHost && phase === 'lobby'));
    const resetXpBtn = document.getElementById('btn-reset-xp');
    if (resetXpBtn) {
      resetXpBtn.classList.toggle('hidden', !(isHost && phase === 'lobby'));
    }
    document.getElementById('btn-manual-pick').classList.toggle('hidden', !(isHost && phase === 'lobby'));
    document.getElementById('btn-draw-chits').classList.toggle('hidden', !(isHost && phase === 'lobby'));
    const editPairingsBtn = document.getElementById('btn-edit-pairings');
    if (editPairingsBtn) {
      editPairingsBtn.classList.toggle('hidden', !(isHost && phase === 'playing'));
    }
    const stopGameBtn = document.getElementById('btn-stop-game');
    if (stopGameBtn) {
      stopGameBtn.classList.toggle('hidden', !(isHost && phase !== 'lobby'));
    }
    const resendAllBtn = document.getElementById('btn-resend-all-welcome');
    if (resendAllBtn) {
      resendAllBtn.classList.toggle('hidden', !(isHost && phase === 'playing'));
    }
    const reminderBtn = document.getElementById('btn-send-dare-reminders');
    const reminderBadge = document.getElementById('reminder-pending-badge');
    if (reminderBtn) {
      const showReminderBtn = isHost && phase === 'playing';
      reminderBtn.classList.toggle('hidden', !showReminderBtn);
      if (showReminderBtn && roomState.reminderSummary) {
        const rs = roomState.reminderSummary;
        const maCount = rs.pendingMaCount || 0;
        const childCount = rs.pendingChildCount || 0;
        const totalPending = maCount + childCount;
        if (reminderBadge) {
          reminderBadge.textContent = String(totalPending);
          reminderBadge.classList.toggle('hidden', totalPending === 0);
        }
        const autoInfo = rs.autoReminderEnabled
          ? `Auto-runs daily at ${rs.reminderTimeLabel}.`
          : 'Auto-reminders disabled.';
        reminderBtn.title = `Click to send immediately · ${maCount} Chris Ma(s) haven't sent today's dare · ${childCount} Chris Child(ren) haven't completed today's dare. ${autoInfo}`;
      }
    }
    document.getElementById('btn-trigger-reveal').classList.toggle('hidden', !(isHost && phase === 'playing'));

    renderHostVerificationSection();

    // One-Time Manual Pick Section
    const manualSection = document.getElementById('manual-pick-section');
    const manualGrid = document.getElementById('manual-pick-grid');
    const needsManualPick = phase === 'playing' && roomState.pickMode === 'manual' && !roomState.myChrisChild;
    if (manualSection && manualGrid) {
      manualSection.classList.toggle('hidden', !needsManualPick);
      if (needsManualPick) {
        const candidates = roomState.unclaimedChildren || [];
        if (candidates.length === 0) {
          manualGrid.innerHTML = '<div class="col-span-full text-xs text-slate-400">Waiting for players...</div>';
        } else {
          manualGrid.innerHTML = candidates.map((c) => `
            <button type="button" onclick="pickMyChild('${c.id}', '${escapeHtml(c.name).replace(/'/g, "\\'")}')"
              class="glass-card rounded-2xl p-4 text-left flex items-center justify-between gap-3 hover:border-emerald-400">
              <div class="flex items-center gap-3 min-w-0">
                <span class="text-3xl">${escapeHtml(c.avatar)}</span>
                <div class="min-w-0">
                  <div class="text-sm font-black text-white truncate">${escapeHtml(c.name)}</div>
                  ${c.instagramHandle ? `<div class="text-[11px] font-mono text-pink-300 truncate">@${escapeHtml(c.instagramHandle)}</div>` : ''}
                </div>
              </div>
              <span class="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-bold shrink-0">Choose 🔒</span>
            </button>
          `).join('');
        }
      }
    }

    // Chit Card Section (shown once player has an assigned Chris Child or in random mode / revealed)
    const chitSection = document.getElementById('chit-reveal-section');
    if ((phase === 'playing' && !needsManualPick) || phase === 'revealed') {
      chitSection.classList.remove('hidden');
      const cardInner = document.getElementById('chit-card-inner');
      cardInner.classList.toggle('is-flipped', chitFlipped || phase === 'revealed');

      if (roomState.myChrisChild) {
        const c = roomState.myChrisChild;
        document.getElementById('chit-child-avatar').textContent = c.avatar || '🎁';
        document.getElementById('chit-child-name').textContent = c.name;
        const w = c.wishlist || {};
        const hintParts = [];
        if (w.favoriteSnack) hintParts.push(`🍫 Loves: ${escapeHtml(w.favoriteSnack)}`);
        if (w.favoriteColor) hintParts.push(`🎨 Color: ${escapeHtml(w.favoriteColor)}`);
        if (w.hobbies) hintParts.push(`✨ Likes: ${escapeHtml(w.hobbies)}`);
        document.getElementById('chit-child-hints-inline').innerHTML =
          hintParts.length > 0 ? hintParts.join(' · ') : '<span class="text-slate-400 italic">No gift hints added yet</span>';
      }

      const total = roomState.players.length || 1;
      const peeked = roomState.players.filter((p) => p.hasPeeked).length;
      const guessed = roomState.players.filter((p) => p.hasGuessed).length;
      document.getElementById('progress-peeked-label').textContent = `${peeked} / ${total}`;
      document.getElementById('progress-peeked-bar').style.width = `${Math.round((peeked / total) * 100)}%`;
      document.getElementById('progress-guessed-label').textContent = `${guessed} / ${total}`;
      document.getElementById('progress-guessed-bar').style.width = `${Math.round((guessed / total) * 100)}%`;
    } else {
      chitSection.classList.add('hidden');
    }

    // Populate Wishlist & Instagram form only when inputs are NOT focused
    const w = me.wishlist || {};
    const fields = [
      ['wish-instagram', me.instagramHandle ? '@' + me.instagramHandle : ''],
      ['wish-color', w.favoriteColor || ''],
      ['wish-snack', w.favoriteSnack || ''],
      ['wish-hobbies', w.hobbies || ''],
      ['wish-avoid', w.avoid || '']
    ];
    fields.forEach(([id, val]) => {
      const el = document.getElementById(id);
      if (el && document.activeElement !== el) el.value = val;
    });

    // Players Grid
    const grid = document.getElementById('lobby-players-grid');
    grid.innerHTML = '';
    roomState.players.forEach((p) => {
      const isMe = p.id === me.id;
      const card = document.createElement('div');
      card.className = `glass-card rounded-2xl p-3.5 flex items-center justify-between gap-3 ${isMe ? 'border-indigo-500/50 bg-indigo-950/25' : ''}`;

      const badges = [];
      if (p.isHost) badges.push('<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">HOST</span>');
      if (p.isBot) badges.push('<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">AI</span>');
      if (phase === 'playing' && p.hasPeeked) badges.push('<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">✉️ Peeked</span>');
      if (phase === 'playing' && p.hasGuessed) badges.push('<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-pink-500/20 text-pink-300">🕵️ Guessed</span>');

      card.innerHTML = `
        <div class="flex items-center gap-3 min-w-0">
          <div class="relative shrink-0">
            <div class="w-11 h-11 rounded-2xl bg-slate-900/90 border border-slate-700/80 flex items-center justify-center text-2xl">${escapeHtml(p.avatar)}</div>
            <span class="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-slate-950 ${p.online ? 'bg-emerald-400' : 'bg-slate-600'}"></span>
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="text-sm font-bold text-white truncate">${escapeHtml(p.name)}</span>
              ${isMe ? '<span class="text-[10px] text-indigo-300 font-mono">(You)</span>' : ''}
              ${badges.join('')}
            </div>
            <div class="text-[11px] text-amber-400 font-mono mt-0.5 truncate">
              ${p.xp} XP · ${p.daresCompleted} Dares${p.instagramHandle ? ` · <span class="text-pink-300">@${escapeHtml(p.instagramHandle)}</span>` : ''}
            </div>
          </div>
        </div>
        ${isHost && phase === 'lobby' && !isMe
          ? `<button onclick="removePlayer('${p.id}', '${escapeHtml(p.name).replace(/'/g, "\\'")}')" class="w-8 h-8 rounded-xl bg-slate-900/80 hover:bg-rose-950/70 text-slate-400 hover:text-rose-400 border border-slate-800 flex items-center justify-center transition shrink-0" title="Remove participant"><i class="fa-solid fa-xmark text-xs"></i></button>`
          : ''}
      `;
      grid.appendChild(card);
    });
  }

  function renderMyChrisChildTab() {
    const locked = document.getElementById('child-locked-banner');
    const active = document.getElementById('child-active-view');
    if (roomState.phase === 'lobby' || !roomState.myChrisChild) {
      locked.classList.remove('hidden');
      active.classList.add('hidden');
      return;
    }

    locked.classList.add('hidden');
    active.classList.remove('hidden');

    const child = roomState.myChrisChild;
    document.getElementById('my-child-avatar').textContent = child.avatar || '🎁';
    document.getElementById('my-child-name').textContent = child.name;

    // Auto-compute Season Day label if the user hasn't customized it
    const dayInput = document.getElementById('dare-day-input');
    if (dayInput && document.activeElement !== dayInput && roomState.seasonStartedAt) {
      const daysElapsed = Math.max(1, Math.floor((Date.now() - new Date(roomState.seasonStartedAt).getTime()) / (1000 * 60 * 60 * 24)) + 1);
      if (/^Day \d+ Dare$/i.test(dayInput.value.trim()) || !dayInput.value.trim()) {
        dayInput.value = `Day ${daysElapsed} Dare`;
      }
    }

    const childIgBadge = document.getElementById('my-child-ig-badge');
    if (childIgBadge) {
      if (child.instagramHandle) {
        childIgBadge.textContent = `@${child.instagramHandle}`;
        childIgBadge.classList.remove('hidden');
      } else {
        childIgBadge.classList.add('hidden');
      }
    }

    const igInfo = roomState.instagramStatus || { mode: 'dry_run', configured: false, officialHandle: 'chrismachrischild' };
    const bannerTxt = document.getElementById('ig-dispatch-banner-text');
    if (bannerTxt) {
      const targetText = child.instagramHandle ? `@${child.instagramHandle}` : 'their Instagram';
      if (igInfo.configured && igInfo.mode !== 'dry_run') {
        bannerTxt.innerHTML = `Live Instagram DM active: dares are sent to <strong>${escapeHtml(targetText)}</strong> from <strong>@${escapeHtml(igInfo.officialHandle)}</strong> (${escapeHtml(igInfo.mode)}). Private accounts: accept the follow request from <strong>@${escapeHtml(igInfo.officialHandle)}</strong>!`;
      } else {
        bannerTxt.innerHTML = `Instagram DM Preview Mode: dares queue for <strong>${escapeHtml(targetText)}</strong> from <strong>@${escapeHtml(igInfo.officialHandle)}</strong> (add IG credentials in <code>.env</code> to send live DMs).`;
      }
    }

    updateDareCooldownUI();

    const rulesBudgetEl = document.getElementById('chris-ma-rules-budget');
    if (rulesBudgetEl) {
      rulesBudgetEl.textContent = `Budget: ${roomState.budget || 'Fun & Thoughtful'}`;
    }
    const resendMyWelcomeBtn = document.getElementById('btn-resend-my-welcome');
    if (resendMyWelcomeBtn) {
      const canResendMine = Boolean(
        roomState.phase === 'playing' &&
        roomState.me &&
        !roomState.me.isBot &&
        roomState.me.instagramHandle &&
        roomState.myChrisChild
      );
      resendMyWelcomeBtn.classList.toggle('hidden', !canResendMine);
    }
    const rulesSummaryEl = document.getElementById('chris-ma-rules-summary');
    if (rulesSummaryEl) {
      const childHandleLabel = child.instagramHandle && !child.isBot ? ` (@${child.instagramHandle})` : '';
      const cooldownHours = roomState.dareCooldownHours ?? 24;
      const cooldownRule = cooldownHours > 0
        ? `assign 1 secret dare every ${cooldownHours}h`
        : 'assign secret dares';
      rulesSummaryEl.innerHTML = `Welcome, Secret Chris Ma! Your assigned Chris Child is <strong class="text-emerald-300">${escapeHtml(child.name)}${escapeHtml(childHandleLabel)}</strong>. Rules: keep it 100% secret until Christmas, ${cooldownRule} (sent anonymously from <strong>@${escapeHtml(igInfo.officialHandle)}</strong>), drop clues in Secret Chat, and accept <strong>@${escapeHtml(igInfo.officialHandle)}</strong>'s follow request on private Instagram accounts.`;
    }

    const w = child.wishlist || {};
    const badgesEl = document.getElementById('my-child-wishlist-badges');
    const chips = [];
    if (w.favoriteColor) chips.push(`<span class="px-3 py-1 rounded-xl bg-slate-900/90 border border-slate-700 text-xs text-slate-200">🎨 ${escapeHtml(w.favoriteColor)}</span>`);
    if (w.favoriteSnack) chips.push(`<span class="px-3 py-1 rounded-xl bg-slate-900/90 border border-slate-700 text-xs text-slate-200">🍫 ${escapeHtml(w.favoriteSnack)}</span>`);
    if (w.hobbies) chips.push(`<span class="px-3 py-1 rounded-xl bg-slate-900/90 border border-slate-700 text-xs text-slate-200">✨ ${escapeHtml(w.hobbies)}</span>`);
    if (w.avoid) chips.push(`<span class="px-3 py-1 rounded-xl bg-rose-950/60 border border-rose-800/60 text-xs text-rose-300">🚫 Avoid: ${escapeHtml(w.avoid)}</span>`);
    badgesEl.innerHTML = chips.length > 0
      ? chips.join('')
      : '<span class="text-xs text-slate-400 italic">Your Chris Child has not filled out gift hints yet!</span>';

    // Dares Assigned
    const tasksList = document.getElementById('tasks-for-child-list');
    const tasks = [...(roomState.tasksForMyChild || [])].reverse();
    if (tasks.length === 0) {
      tasksList.innerHTML = '<div class="text-center py-6 text-xs text-slate-400">No dares sent yet! Use the Dare Forge above to send your first secret task. 🎭</div>';
    } else {
      tasksList.innerHTML = tasks.map((t) => {
        const statusStyles = {
          pending: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
          alternate_requested: 'bg-orange-500/20 text-orange-300 border-orange-500/40 animate-pulse',
          replaced: 'bg-slate-700/40 text-slate-400 border-slate-600/40',
          submitted: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40 animate-pulse',
          approved: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
        };
        const statusLabels = {
          pending: 'Waiting on Child',
          alternate_requested: 'Alternate Dare Requested 🔄',
          replaced: 'Replaced by Alternate Dare',
          submitted: 'Submitted · Waiting Host Verification',
          approved: `Verified & Completed (+${t.xpReward} XP)`
        };

        const igTarget = t.igTargetHandle ? `@${t.igTargetHandle}` : 'IG';
        let igBadge = '';
        if (t.igStatus === 'sent') {
          igBadge = `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-pink-500/15 text-pink-300 border border-pink-500/30">📸 IG DM Sent to ${escapeHtml(igTarget)}</span>`;
        } else if (t.igStatus === 'sending') {
          igBadge = `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 animate-pulse">⏳ Sending IG DM...</span>`;
        } else if (t.igStatus === 'failed') {
          igBadge = `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30" title="${escapeHtml(t.igDetail || '')}">⚠️ IG DM Failed</span> <button type="button" onclick="retryInstagramDM('${t.id}')" class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-pink-600 hover:bg-pink-500 text-white transition">Retry IG DM</button>`;
        } else if (t.igStatus === 'dry_run') {
          igBadge = `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-pink-300 border border-pink-500/20" title="${escapeHtml(t.igDetail || '')}">📸 IG Preview (${escapeHtml(igTarget)})</span>`;
        }

        const altBadge = t.isAlternate
          ? '<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">🔄 Alternate Dare</span>'
          : '';

        return `
          <div class="p-4 rounded-2xl bg-slate-900/80 border ${t.status === 'alternate_requested' ? 'border-orange-500/50' : 'border-slate-800'} ${t.status === 'replaced' ? 'opacity-65' : ''} space-y-2.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-[10px] font-mono uppercase px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300">${escapeHtml(t.dayLabel)} · ${t.xpReward} XP</span>
                ${altBadge}
                ${igBadge}
              </div>
              <span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${statusStyles[t.status] || statusStyles.pending}">${statusLabels[t.status] || t.status}</span>
            </div>
            <div class="text-sm font-bold text-white ${t.status === 'replaced' ? 'line-through text-slate-400' : ''}">${escapeHtml(t.title)}</div>
            ${t.status === 'alternate_requested' && roomState.phase === 'playing' ? `
              <div class="text-[11px] text-orange-200 bg-orange-950/40 border border-orange-700/40 px-3 py-2 rounded-xl">
                🔄 Your Chris Child requested an alternate dare${t.alternateRequestedVia === 'instagram_dm' ? ' via Instagram DM' : ''}! Use the Dare Forge above to send a replacement dare.
              </div>
            ` : ''}
            ${t.proofNote ? `<div class="text-xs text-indigo-200 bg-indigo-950/50 border border-indigo-800/50 p-2.5 rounded-xl"><strong>Child's Proof:</strong> ${escapeHtml(t.proofNote)}</div>` : ''}
            ${t.status === 'submitted' && roomState.phase === 'playing' ? `
              <div class="text-[11px] text-amber-200 bg-amber-950/40 border border-amber-700/40 px-3 py-2 rounded-xl">
                🔍 Submitted by your Chris Child! Waiting for the Host to verify completion &amp; send their completion DM.
              </div>
            ` : ''}
          </div>
        `;
      }).join('');
    }

    renderSecretThread('ma-to-child-messages', roomState.maToChildThread || [], 'ma');
  }

  function renderMyChrisMaTab() {
    const locked = document.getElementById('ma-locked-banner');
    const active = document.getElementById('ma-active-view');
    if (roomState.phase === 'lobby') {
      locked.classList.remove('hidden');
      active.classList.add('hidden');
      return;
    }

    locked.classList.add('hidden');
    active.classList.remove('hidden');

    const titleEl = document.getElementById('my-ma-identity-title');
    if (roomState.phase === 'revealed' && roomState.myChrisMaRevealed) {
      const ma = roomState.myChrisMaRevealed;
      titleEl.textContent = `${ma.avatar} ${ma.name} (Revealed!)`;
    } else {
      titleEl.textContent = 'Your Secret Chris Ma (Classified)';
    }

    const myGuessId = roomState.me.myGuessId;
    const guessPlayer = myGuessId ? roomState.players.find((p) => p.id === myGuessId) : null;
    document.getElementById('my-current-guess-pill').innerHTML = guessPlayer
      ? `Current Guess: <strong class="text-emerald-300">${escapeHtml(guessPlayer.avatar)} ${escapeHtml(guessPlayer.name)}</strong>`
      : 'Current Guess: <strong class="text-amber-300">Not Locked Yet</strong>';

    // Alternate dare quota banner
    const altRemaining = roomState.me?.alternateDaresRemaining ?? 3;
    const altMax = roomState.me?.maxAlternateDares ?? 3;
    const altQuotaPill = document.getElementById('my-alternate-dare-quota-pill');
    if (altQuotaPill) {
      altQuotaPill.textContent = `Alternate Dares: ${altRemaining} / ${altMax} Left`;
      altQuotaPill.className = altRemaining > 0
        ? 'text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-orange-500/15 text-orange-300 border border-orange-500/30'
        : 'text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700';
    }
    const altHintEl = document.getElementById('my-alternate-dare-hint');
    if (altHintEl) {
      const igHandle = roomState.instagramStatus?.officialHandle || 'chrismachrischild';
      altHintEl.innerHTML = altRemaining > 0
        ? `Not comfortable with a dare? Reply <code class="px-1.5 py-0.5 rounded bg-slate-900 text-pink-300 font-mono">alternate dare</code> to <strong>@${escapeHtml(igHandle)}</strong> on Instagram DM or click Alternate Dare below (${altRemaining}/${altMax} left total).`
        : `You have used all ${altMax}/${altMax} alternate dare requests for this season.`;
    }

    // Tasks from my Chris Ma
    const list = document.getElementById('tasks-from-ma-list');
    const tasks = [...(roomState.tasksFromMyMa || [])].reverse();
    if (tasks.length === 0) {
      list.innerHTML = '<div class="text-center py-6 text-xs text-slate-400">Your Chris Ma hasn\'t sent a dare yet! Poke them in the Secret Chat →</div>';
    } else {
      list.innerHTML = tasks.map((t) => {
        const badge = t.status === 'approved'
          ? `<span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">Verified &amp; Completed (+${t.xpReward} XP) 🏆</span>`
          : t.status === 'submitted'
            ? '<span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">Waiting for Host Verification 🔍</span>'
            : t.status === 'alternate_requested'
              ? '<span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-orange-500/20 text-orange-300 border border-orange-500/40 animate-pulse">Alternate Dare Requested 🔄</span>'
              : t.status === 'replaced'
                ? '<span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-slate-700/40 text-slate-400 border border-slate-600/40">Replaced 🔄</span>'
                : '<span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-pink-500/20 text-pink-300 border border-pink-500/40">Action Needed</span>';

        const altPill = t.isAlternate
          ? '<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">🔄 Alternate Dare</span>'
          : '';

        return `
          <div class="p-4 rounded-2xl bg-slate-900/80 border ${t.status === 'alternate_requested' ? 'border-orange-500/45' : 'border-slate-800'} ${t.status === 'replaced' ? 'opacity-65' : ''} space-y-2.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-[10px] font-mono uppercase px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300">${escapeHtml(t.dayLabel)} · ${t.xpReward} XP</span>
                ${altPill}
              </div>
              ${badge}
            </div>
            <div class="text-sm font-bold text-white ${t.status === 'replaced' ? 'line-through text-slate-400' : ''}">${escapeHtml(t.title)}</div>
            ${t.maFeedback ? `<div class="text-xs text-amber-200 bg-amber-950/40 border border-amber-700/40 p-2.5 rounded-xl"><strong>Chris Ma says:</strong> ${escapeHtml(t.maFeedback)}</div>` : ''}
            ${t.status === 'alternate_requested' ? `
              <div class="text-[11px] text-orange-200 bg-orange-950/40 border border-orange-700/40 px-3 py-2 rounded-xl">
                ⏳ Alternate dare request sent to your Secret Chris Ma! You will be notified as soon as they send a replacement dare.
              </div>
            ` : ''}
            ${t.status === 'pending' && roomState.phase === 'playing' ? `
              <div class="flex flex-col sm:flex-row gap-2 pt-1">
                <input type="text" id="proof-note-${t.id}" placeholder="Add a funny note or proof (e.g. Done in class!)" class="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white">
                <button onclick="submitDareCompletion('${t.id}')" class="px-4 py-2 rounded-xl btn-glow-primary text-white text-xs font-bold transition shrink-0">I Did It! ✅</button>
                ${altRemaining > 0
                  ? `<button type="button" onclick="requestAlternateDare('${t.id}')" class="px-3.5 py-2 rounded-xl bg-orange-600/20 hover:bg-orange-600/35 border border-orange-500/40 text-orange-200 text-xs font-bold transition shrink-0">Alternate Dare 🔄 (${altRemaining} left)</button>`
                  : `<span class="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-500 text-[11px] font-mono shrink-0 text-center">0/${altMax} Alternates Left</span>`}
              </div>
            ` : ''}
          </div>
        `;
      }).join('');
    }

    // Suspect Guess Grid
    const guessGrid = document.getElementById('suspect-guess-grid');
    const suspects = roomState.players.filter((p) => p.id !== roomState.me.id);
    guessGrid.innerHTML = suspects.map((p) => {
      const selected = myGuessId === p.id;
      return `
        <button type="button" onclick="lockGuess('${p.id}')" ${roomState.phase !== 'playing' ? 'disabled' : ''}
          class="p-3 rounded-2xl border text-left transition flex items-center gap-2.5 ${
            selected
              ? 'bg-pink-600/25 border-pink-400 shadow-lg shadow-pink-500/20'
              : 'bg-slate-900/80 border-slate-800 hover:border-indigo-500/60 hover:bg-slate-800/80'
          }">
          <span class="text-2xl">${escapeHtml(p.avatar)}</span>
          <div class="min-w-0">
            <div class="text-xs font-bold text-white truncate">${escapeHtml(p.name)}</div>
            <div class="text-[10px] font-mono ${selected ? 'text-pink-300' : 'text-slate-400'}">${selected ? '🎯 My Suspect' : 'Tap to guess'}</div>
          </div>
        </button>
      `;
    }).join('');

    renderSecretThread('child-to-ma-messages', roomState.childToMaThread || [], 'child');
  }

  function renderSecretThread(containerId, messages, viewerRole) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!messages || messages.length === 0) {
      el.innerHTML = `<div class="text-center text-xs text-slate-500 py-10">No secret whispers yet. Start the anonymous banter below! 🎭</div>`;
      return;
    }

    const wasNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    el.innerHTML = messages.map((m) => {
      const isMine = m.fromRole === viewerRole;
      return `
        <div class="flex flex-col ${isMine ? 'items-end' : 'items-start'}">
          <div class="text-[10px] text-slate-400 mb-1 px-1">${escapeHtml(m.senderLabel)} · ${formatTime(m.timestamp)}</div>
          <div class="max-w-[85%] px-3.5 py-2.5 rounded-2xl text-xs leading-relaxed ${
            isMine
              ? 'bg-indigo-600/80 text-white rounded-br-sm border border-indigo-400/30'
              : 'bg-slate-800/90 text-slate-100 rounded-bl-sm border border-slate-700/70'
          }">
            ${escapeHtml(m.text)}
          </div>
        </div>
      `;
    }).join('');

    if (wasNearBottom) el.scrollTop = el.scrollHeight;
  }

  function renderPublicChat() {
    const box = document.getElementById('chat-messages');
    if (!box || !roomState) return;

    const msgs = roomState.chatMessages || [];
    if (msgs.length === 0) {
      box.innerHTML = '<div class="text-center text-xs text-slate-500 py-12">Say hi to the party! Share theories on who your Chris Ma is 🕵️🎄</div>';
      return;
    }

    const wasNearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.innerHTML = msgs.map((m) => {
      const isMine = roomState.me && m.senderId === roomState.me.id;
      return `
        <div class="flex items-start gap-2.5 ${isMine ? 'flex-row-reverse' : ''}">
          <div class="w-9 h-9 rounded-xl bg-slate-900 border border-slate-700 flex items-center justify-center text-lg shrink-0">${escapeHtml(m.senderAvatar || '🎄')}</div>
          <div class="flex flex-col ${isMine ? 'items-end' : 'items-start'} max-w-[78%]">
            <div class="text-[10px] text-slate-400 mb-1 px-1">
              <strong class="text-slate-200">${escapeHtml(m.senderName)}</strong> · ${formatTime(m.timestamp)}
            </div>
            <div class="px-4 py-2.5 rounded-2xl text-sm leading-relaxed ${
              isMine
                ? 'bg-gradient-to-r from-indigo-600 to-purple-600 text-white rounded-tr-sm shadow-md'
                : 'bg-slate-900/90 border border-slate-800 text-slate-100 rounded-tl-sm'
            }">
              ${escapeHtml(m.text)}
            </div>
          </div>
        </div>
      `;
    }).join('');

    if (wasNearBottom) box.scrollTop = box.scrollHeight;
  }

  function renderPublicFeedAndLeaderboard() {
    const feedEl = document.getElementById('public-feed-list');
    const lbEl = document.getElementById('leaderboard-list');
    if (!feedEl || !lbEl || !roomState) return;

    const feed = [...(roomState.publicFeed || [])].reverse();
    const emojis = ['🔥', '😂', '👏', '❤️'];

    feedEl.innerHTML = feed.map((item) => {
      const reactionsHtml = emojis.map((em) => {
        const users = (item.reactions && item.reactions[em]) || [];
        const reacted = roomState.me && users.includes(roomState.me.id);
        return `
          <button type="button" onclick="reactFeed('${item.id}', '${em}')"
            class="px-2 py-0.5 rounded-lg text-[11px] border transition ${
              reacted ? 'bg-indigo-600/40 border-indigo-400 text-white' : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white'
            }">
            ${em} ${users.length > 0 ? users.length : ''}
          </button>
        `;
      }).join('');

      return `
        <div class="p-3 rounded-2xl bg-slate-950/60 border border-slate-800/90 space-y-2">
          <div class="flex items-start gap-2.5">
            <span class="text-lg shrink-0">${escapeHtml(item.icon || '✨')}</span>
            <div class="text-xs text-slate-200 leading-relaxed min-w-0">
              ${escapeHtml(item.text)}
              <div class="text-[10px] text-slate-500 font-mono mt-0.5">${formatTime(item.timestamp)}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 flex-wrap pl-7">${reactionsHtml}</div>
        </div>
      `;
    }).join('');

    const sorted = [...roomState.players].sort((a, b) => (b.xp || 0) - (a.xp || 0));
    lbEl.innerHTML = sorted.map((p, idx) => {
      const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`;
      return `
        <div class="p-3 rounded-2xl bg-slate-950/60 border border-slate-800 flex items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-6 text-center text-sm font-black">${medal}</span>
            <span class="text-xl">${escapeHtml(p.avatar)}</span>
            <div class="min-w-0">
              <div class="text-xs font-bold text-white truncate">${escapeHtml(p.name)}</div>
              <div class="text-[10px] text-slate-400 font-mono">${p.daresCompleted} Dares Done</div>
            </div>
          </div>
          <span class="px-2.5 py-1 rounded-xl bg-amber-500/20 text-amber-300 border border-amber-500/30 text-xs font-mono font-bold shrink-0">${p.xp} XP</span>
        </div>
      `;
    }).join('');
  }

  function renderRevealTab() {
    if (!roomState || roomState.phase !== 'revealed' || !roomState.revealData) return;
    const { chain, awards } = roomState.revealData;

    document.getElementById('btn-next-round').classList.toggle('hidden', !roomState.me.isHost);
    const stopRevealBtn = document.getElementById('btn-stop-game-reveal');
    if (stopRevealBtn) stopRevealBtn.classList.toggle('hidden', !roomState.me.isHost);

    const awardsGrid = document.getElementById('reveal-awards-grid');
    awardsGrid.innerHTML = (awards || []).map((a) => `
      <div class="glass-card rounded-2xl p-4 border border-amber-500/30 text-center">
        <div class="text-xs font-mono uppercase tracking-wider text-amber-300 mb-1">${escapeHtml(a.badge)}</div>
        <div class="text-lg font-black text-white font-heading">${escapeHtml(a.winner)}</div>
        <div class="text-xs text-slate-400 mt-0.5">${escapeHtml(a.detail)}</div>
      </div>
    `).join('');

    const chainGrid = document.getElementById('reveal-chain-grid');
    chainGrid.innerHTML = (chain || []).map((link) => {
      const guessBadge = link.guessedRight
        ? '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">🎯 Guessed Right! (+100 XP)</span>'
        : link.childGuess
          ? `<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">🤡 Guessed ${escapeHtml(link.childGuess.name)}</span>`
          : '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-800 text-slate-400">No Guess</span>';

      return `
        <div class="p-4 rounded-2xl bg-slate-900/80 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 flex-wrap">
            <span class="px-3 py-1.5 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-xs font-bold text-white">
              ${escapeHtml(link.ma.avatar)} ${escapeHtml(link.ma.name)}
            </span>
            <span class="text-pink-400 font-black text-xs">➔ Chris Ma to ➔</span>
            <span class="px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-xs font-bold text-white">
              ${escapeHtml(link.child.avatar)} ${escapeHtml(link.child.name)}
            </span>
          </div>
          <div>${guessBadge}</div>
        </div>
      `;
    }).join('');
  }

  // ==========================================
  // FORM LISTENERS & BOOTSTRAP
  // ==========================================
  function bindForms() {
    document.getElementById('join-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('join-error');
      const errTxt = document.getElementById('join-error-text');
      errBox.classList.add('hidden');

      const payload = {
        roomCode: document.getElementById('join-room-code').value.trim(),
        playerName: document.getElementById('join-player-name').value.trim(),
        pin: document.getElementById('join-pin').value.trim(),
        instagramHandle: document.getElementById('join-instagram').value.trim(),
        avatar: document.getElementById('entry-avatar').value || '🎅'
      };

      try {
        const res = await fetch('/api/rooms/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not join room');
        playSound('win');
        enterMainApp(data.token, data.state);
      } catch (err) {
        errTxt.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    document.getElementById('create-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('create-error');
      const errTxt = document.getElementById('create-error-text');
      errBox.classList.add('hidden');

      const payload = {
        roomName: document.getElementById('create-room-name').value.trim(),
        budget: document.getElementById('create-budget').value.trim(),
        roomCode: document.getElementById('create-room-code').value.trim(),
        playerName: document.getElementById('create-player-name').value.trim(),
        pin: document.getElementById('create-pin').value.trim(),
        instagramHandle: document.getElementById('create-instagram').value.trim(),
        avatar: document.getElementById('entry-avatar').value || '🎅'
      };

      try {
        const res = await fetch('/api/rooms/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not create room');
        playSound('win');
        fireConfetti(false);
        enterMainApp(data.token, data.state);
        showToast(`Room ${data.roomCode} created! Share the invite link with friends.`, 'festive', 'Party Room Live 🎉');
      } catch (err) {
        errTxt.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    const addParticipantForm = document.getElementById('add-participant-form');
    if (addParticipantForm) {
      addParticipantForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!socket) return;
        const errBox = document.getElementById('add-player-error');
        if (errBox) errBox.classList.add('hidden');

        const name = document.getElementById('add-player-name').value.trim();
        const pin = document.getElementById('add-player-pin').value.trim();
        const instagramHandle = document.getElementById('add-player-instagram').value.trim();
        const avatar = document.getElementById('add-player-avatar').value || '🧝';

        if (!name || !instagramHandle || pin.length < 4) {
          if (errBox) {
            errBox.textContent = 'Enter a name, valid Instagram handle, and a 4+ char PIN.';
            errBox.classList.remove('hidden');
          }
          return;
        }

        socket.emit('add_participant', { name, instagramHandle, pin, avatar });
        playSound('click');
      });
    }

    document.getElementById('wishlist-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!socket) return;
      socket.emit('update_wishlist', {
        instagramHandle: document.getElementById('wish-instagram').value,
        favoriteColor: document.getElementById('wish-color').value,
        favoriteSnack: document.getElementById('wish-snack').value,
        hobbies: document.getElementById('wish-hobbies').value,
        avoid: document.getElementById('wish-avoid').value
      });
      playSound('click');
    });

    document.getElementById('assign-dare-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!socket) return;
      const pendingAlt = getPendingAlternateTaskForMyChild();
      if (getDareCooldownRemainingMs() > 0 && !pendingAlt) {
        showToast('Daily dare cooldown is active — wait until the timer resets!', 'error');
        return;
      }
      const titleInput = document.getElementById('dare-title-input');
      const dayInput = document.getElementById('dare-day-input');
      const xpSelect = document.getElementById('dare-xp-select');
      const title = titleInput.value.trim();
      if (!title) return;

      socket.emit('assign_dare', {
        title,
        dayLabel: dayInput.value.trim() || 'Secret Dare',
        xpReward: Number(xpSelect.value) || 50
      });
      titleInput.value = '';
      playSound('win');
      showToast(
        pendingAlt
          ? 'Alternate dare sent anonymously to your Chris Child! 🔄'
          : 'Secret dare sent anonymously to your Chris Child! 🎭',
        'success'
      );
    });

    document.getElementById('ma-to-child-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!socket) return;
      const input = document.getElementById('ma-to-child-input');
      const text = input.value.trim();
      if (!text) return;
      socket.emit('send_secret_msg', { channel: 'to_child', text });
      input.value = '';
      playSound('click');
    });

    document.getElementById('child-to-ma-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!socket) return;
      const input = document.getElementById('child-to-ma-input');
      const text = input.value.trim();
      if (!text) return;
      socket.emit('send_secret_msg', { channel: 'to_ma', text });
      input.value = '';
      playSound('click');
    });

    const chatInput = document.getElementById('chat-input');
    chatInput.addEventListener('input', () => {
      if (!socket) return;
      socket.emit('typing', { isTyping: true });
      if (typingTimeout) clearTimeout(typingTimeout);
      typingTimeout = setTimeout(() => {
        if (socket) socket.emit('typing', { isTyping: false });
      }, 1200);
    });

    document.getElementById('chat-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!socket) return;
      const text = chatInput.value.trim();
      if (!text) return;
      socket.emit('send_chat', { text });
      socket.emit('typing', { isTyping: false });
      chatInput.value = '';
      playSound('click');
    });

    const restoreInput = document.getElementById('restore-backup-file');
    if (restoreInput) {
      restoreInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        try {
          const text = await file.text();
          const backup = JSON.parse(text);
          const hostPin = prompt(`Enter the Host PIN for room "${backup.code}" to restore it:`);
          if (!hostPin) return;
          const res = await fetch('/api/rooms/restore', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ backup, hostPin })
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Restore failed');
          playSound('win');
          enterMainApp(data.token, data.state);
          showToast(`Room ${data.roomCode} restored completely!`, 'success');
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          restoreInput.value = '';
        }
      });
    }
  }

  async function bootstrap() {
    initBackgroundCanvas();
    updateSoundIcon();
    updateChristmasTimers();
    setInterval(() => {
      updateChristmasTimers();
      updateDareCooldownUI();
    }, 1000);
    bindForms();

    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room');
    if (urlRoom) {
      document.getElementById('join-room-code').value = urlRoom.toUpperCase();
      switchEntryMode('join');
    } else {
      const saved = getSavedProfiles();
      if (saved.length > 0) {
        const last = saved[0];
        document.getElementById('join-room-code').value = last.roomCode || '';
        document.getElementById('join-player-name').value = last.playerName || '';
        document.getElementById('join-instagram').value = last.instagramHandle ? '@' + last.instagramHandle : '';
      }
    }

    if (authToken) {
      const delays = [0, 1500, 3000];
      for (let attempt = 0; attempt < delays.length; attempt++) {
        if (delays[attempt] > 0) {
          await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
        }
        try {
          const res = await fetch('/api/rooms/me', {
            headers: { Authorization: `Bearer ${authToken}` }
          });
          if (res.ok) {
            const data = await res.json();
            enterMainApp(authToken, data.state);
            return;
          }
          if (res.status === 401 || res.status === 404) {
            localStorage.removeItem(TOKEN_KEY);
            authToken = null;
            showAuthScreen();
            return;
          }
          // 5xx (e.g. Render cold start) — retry without clearing token
        } catch {
          // Network/timeout during server wake-up — retry without clearing token
        }
      }
      showAuthScreen();
      showToast('Server is waking up. Refresh in a few seconds to auto-reconnect, or rejoin with your Room Code & PIN.', 'info', 'Reconnecting...');
    } else {
      showAuthScreen();
    }
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
