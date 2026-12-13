(function () {
  const cfg = window.AI_OFFICE_CONFIG || {};
  const RELAY_URL = (cfg.RELAY_URL || "").replace(/\/+$/, "");
  const GOOGLE_CLIENT_ID = cfg.GOOGLE_CLIENT_ID || "";

  const SESSION_TOKEN_KEY = "ai_office_session_token";
  const SESSION_EMAIL_KEY = "ai_office_user_email";
  const SESSION_MODE_KEY = "ai_office_room_mode";
  const SESSION_TURNS_KEY = "ai_office_meeting_turns";
  const SESSION_HIDDEN_BEFORE_KEY = "ai_office_hidden_before";

  let officeTimer = null;
  let roomTimer = null;

  // Elements
  const loginScreen = document.getElementById("login-screen");
  const mainScreen = document.getElementById("main-screen");
  const configWarning = document.getElementById("config-warning");
  const userEmailEl = document.getElementById("user-email");
  const logoutBtn = document.getElementById("logout-btn");

  const tabBtns = document.querySelectorAll(".tab-btn");
  const tabPanels = document.querySelectorAll(".tab-panel");

  const officeTarget = document.getElementById("office-target");
  const officeInput = document.getElementById("office-input");
  const officeSendBtn = document.getElementById("office-send-btn");
  const officeRefreshBtn = document.getElementById("office-refresh-btn");
  const officeStatus = document.getElementById("office-status");
  const officeList = document.getElementById("office-list");

  const roomStatus = document.getElementById("room-status");
  const roomClearBtn = document.getElementById("room-clear-btn");
  const roomFeed = document.getElementById("room-feed");
  const roomInput = document.getElementById("room-input");
  const roomSendBtn = document.getElementById("room-send-btn");
  const modeBtns = document.querySelectorAll(".mode-btn");
  const turnPillsWrap = document.getElementById("turn-pills");
  const turnPills = document.querySelectorAll(".turn-pill");
  const modeHint = document.getElementById("mode-hint");

  function getToken() {
    return sessionStorage.getItem(SESSION_TOKEN_KEY) || "";
  }

  function logout() {
    sessionStorage.removeItem(SESSION_TOKEN_KEY);
    sessionStorage.removeItem(SESSION_EMAIL_KEY);
    stopPolling();
    mainScreen.classList.remove("active");
    loginScreen.classList.add("active");
  }

  async function apiFetch(path, options = {}) {
    if (!RELAY_URL) throw new Error("RELAY_URL is not configured");
    const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    const token = getToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${RELAY_URL}${path}`, Object.assign({}, options, { headers }));
    if (res.status === 401) {
      logout();
      throw new Error("세션이 만료되었습니다. 다시 로그인해 주세요.");
    }
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText}`);
    }
    return res.json();
  }

  // Google Sign-In callback
  window.handleCredentialResponse = async function (response) {
    try {
      const data = await apiFetch("/api/auth/google", {
        method: "POST",
        body: JSON.stringify({ credential: response.credential })
      });
      if (data.token) {
        sessionStorage.setItem(SESSION_TOKEN_KEY, data.token);
        sessionStorage.setItem(SESSION_EMAIL_KEY, data.email || "");
        enterMain();
      }
    } catch (e) {
      alert("로그인 실패: " + e.message);
    }
  };

  function initGoogleButton() {
    if (!GOOGLE_CLIENT_ID || !RELAY_URL) {
      configWarning.classList.remove("hidden");
      return;
    }
    configWarning.classList.add("hidden");

    const waitGoogle = setInterval(() => {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        clearInterval(waitGoogle);
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: window.handleCredentialResponse
        });
        window.google.accounts.id.renderButton(
          document.getElementById("g_id_onload"),
          { theme: "outline", size: "large", width: 260 }
        );
      }
    }, 200);
  }

  function enterMain() {
    userEmailEl.textContent = sessionStorage.getItem(SESSION_EMAIL_KEY) || "";
    loginScreen.classList.remove("active");
    mainScreen.classList.add("active");
    restoreComposerState();
    syncOffice();
    syncRoom();
    startPolling();
  }

  function startPolling() {
    stopPolling();
    officeTimer = setInterval(syncOffice, 25000);
    roomTimer = setInterval(syncRoom, 28000);
  }

  function stopPolling() {
    if (officeTimer) clearInterval(officeTimer);
    if (roomTimer) clearInterval(roomTimer);
    officeTimer = null;
    roomTimer = null;
  }

  // Tabs
  tabBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      tabBtns.forEach(b => b.classList.remove("active"));
      tabPanels.forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  logoutBtn.addEventListener("click", logout);

  // Composer Mode & Turns (persisted in sessionStorage)
  function getMode() {
    return sessionStorage.getItem(SESSION_MODE_KEY) || "single";
  }
  function getTurns() {
    return parseInt(sessionStorage.getItem(SESSION_TURNS_KEY) || "4", 10);
  }

  function restoreComposerState() {
    const mode = getMode();
    const turns = getTurns();
    modeBtns.forEach(b => b.classList.toggle("active", b.dataset.mode === mode));
    turnPills.forEach(p => p.classList.toggle("active", parseInt(p.dataset.turns, 10) === turns));

    if (mode === "meeting") {
      turnPillsWrap.classList.remove("hidden");
      modeHint.textContent = `자동 회의 ${turns}턴: 뮤즈와 피클이 번갈아 ${turns}번 의견을 나눕니다.`;
      roomInput.placeholder = `자동 회의(${turns}턴) 주제를 입력하세요...`;
    } else {
      turnPillsWrap.classList.add("hidden");
      modeHint.textContent = "메타 뮤즈에게 1회 질문을 보냅니다.";
      roomInput.placeholder = "1회 질문을 입력하세요...";
    }
  }

  modeBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      sessionStorage.setItem(SESSION_MODE_KEY, btn.dataset.mode);
      restoreComposerState();
    });
  });

  turnPills.forEach(pill => {
    pill.addEventListener("click", () => {
      sessionStorage.setItem(SESSION_TURNS_KEY, pill.dataset.turns);
      restoreComposerState();
    });
  });

  // Tab 1: Office Sync (25s, auto-ack)
  async function syncOffice() {
    if (!getToken()) return;
    try {
      const feedData = await apiFetch("/api/agent-chat/feed");
      const items = (feedData.items || []).filter(it => (it.max_turns || 1) === 1);
      const unackedDoneIds = items.filter(it => it.status === "done" && !it.acked).map(it => it.id);
      if (unackedDoneIds.length > 0) {
        await apiFetch("/api/muse-chat/ack", {
          method: "POST",
          body: JSON.stringify({ ids: unackedDoneIds })
        });
      }
      renderOffice(items);
      officeStatus.textContent = `동기화 완료 (${new Date().toLocaleTimeString("ko-KR")})`;
    } catch (e) {
      officeStatus.textContent = `동기화 오류: ${e.message}`;
    }
  }

  function renderOffice(items) {
    if (!items.length) {
      officeList.innerHTML = `<div class="office-item"><span class="status-text">아직 보낸 지시가 없습니다.</span></div>`;
      return;
    }
    const reversed = [...items].reverse();
    officeList.innerHTML = reversed.map(it => {
      const targetLabel = it.source === "pickle" ? "🌰 피클 AI" : "✨ 메타 뮤즈";
      const statusBadge = it.status === "done" ? "✅ 완료" : "⏳ 대기 중";
      const replyHtml = it.reply
        ? `<div class="office-item-a">${escapeHtml(it.reply)}</div>`
        : `<div class="office-item-a status-text">답변을 기다리는 중...</div>`;
      return `
        <div class="office-item">
          <div class="office-item-head">
            <span>${targetLabel}</span>
            <span>${statusBadge}</span>
          </div>
          <div class="office-item-q">${escapeHtml(it.message)}</div>
          ${replyHtml}
        </div>
      `;
    }).join("");
  }

  officeSendBtn.addEventListener("click", async () => {
    const msg = officeInput.value.trim();
    if (!msg) return;
    officeSendBtn.disabled = true;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: msg,
          target: officeTarget.value,
          meeting_turns: 1
        })
      });
      officeInput.value = "";
      await syncOffice();
    } catch (e) {
      alert("전송 실패: " + e.message);
    } finally {
      officeSendBtn.disabled = false;
    }
  });

  officeRefreshBtn.addEventListener("click", syncOffice);

  // Tab 2: Agent Room Sync (28s)
  async function syncRoom() {
    if (!getToken()) return;
    try {
      const feedData = await apiFetch("/api/agent-chat/feed");
      const items = feedData.items || [];
      renderRoom(items);
      const hasPending = items.some(it => it.status === "pending");
      roomStatus.textContent = hasPending
        ? "다음 답변을 기다려요 · 진행 중"
        : "다음 답변을 기다려요 · 28초 동기화";
    } catch (e) {
      roomStatus.textContent = `동기화 오류: ${e.message}`;
    }
  }

  function stripFirstTurnPrefix(msg, topic) {
    if (topic) return topic;
    return msg.replace(/^\[자동 회의 \d+\/\d+\]\s*주제:\s*/i, "");
  }

  function renderRoom(items) {
    const hiddenBefore = sessionStorage.getItem(SESSION_HIDDEN_BEFORE_KEY) || "";
    const visible = hiddenBefore ? items.filter(it => it.created_at > hiddenBefore) : items;

    if (!visible.length) {
      roomFeed.innerHTML = `<div class="relay-badge">새로운 지시나 자동 회의를 시작해 보세요.</div>`;
      return;
    }

    const htmlParts = [];
    for (const it of visible) {
      const isMeeting = (it.max_turns || 1) > 1;
      const turnIndex = it.turn_index || 1;
      const maxTurns = it.max_turns || 1;

      if (!isMeeting || turnIndex === 1) {
        // 1턴 또는 1회 질문은 내 노란 말풍선 (#FEE500)
        const userText = isMeeting ? stripFirstTurnPrefix(it.message, it.topic) : it.message;
        const badge = isMeeting ? `<div class="turn-badge">🤝 자동 회의 ${turnIndex}/${maxTurns}</div>` : "";
        htmlParts.push(`
          <div class="msg-row user">
            <div class="bubble">${badge}${escapeHtml(userText)}</div>
          </div>
        `);
      } else {
        // 2턴 이후 중계문은 가운데 한 줄 배지로 접음
        const nextAgent = it.source === "pickle" ? "피클 AI" : "메타 뮤즈";
        htmlParts.push(`
          <div class="relay-badge">🤝 회의 ${turnIndex}/${maxTurns} · ${nextAgent}에게 전달 중</div>
        `);
      }

      if (it.status === "done" && it.reply) {
        const isPickle = it.source === "pickle";
        const cls = isPickle ? "pickle" : "muse";
        const avatarEmoji = isPickle ? "🌰" : "✨";
        const nameLabel = isPickle ? "피클 AI" : "메타 뮤즈";
        const badge = isMeeting ? `<div class="turn-badge">회의 ${turnIndex}/${maxTurns}</div>` : "";
        htmlParts.push(`
          <div class="msg-row ${cls}">
            <div class="sender-meta">
              <span class="avatar ${cls}">${avatarEmoji}</span>
              <span>${nameLabel}</span>
            </div>
            <div class="bubble">${badge}${escapeHtml(it.reply)}</div>
          </div>
        `);
      }
    }

    roomFeed.innerHTML = htmlParts.join("");
    roomFeed.scrollTop = roomFeed.scrollHeight;
  }

  roomSendBtn.addEventListener("click", async () => {
    const msg = roomInput.value.trim();
    if (!msg) return;
    const mode = getMode();
    const turns = mode === "meeting" ? getTurns() : 1;

    roomSendBtn.disabled = true;
    try {
      await apiFetch("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: msg,
          target: "agent-room",
          meeting_turns: turns,
          topic: mode === "meeting" ? msg : undefined
        })
      });
      roomInput.value = "";
      await syncRoom();
    } catch (e) {
      alert("전송 실패: " + e.message);
    } finally {
      roomSendBtn.disabled = false;
    }
  });

  roomClearBtn.addEventListener("click", () => {
    const nowIso = new Date().toISOString();
    if (sessionStorage.getItem(SESSION_HIDDEN_BEFORE_KEY)) {
      sessionStorage.removeItem(SESSION_HIDDEN_BEFORE_KEY);
    } else {
      sessionStorage.setItem(SESSION_HIDDEN_BEFORE_KEY, nowIso);
    }
    syncRoom();
  });

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  // Boot
  initGoogleButton();
  if (getToken() && RELAY_URL) {
    enterMain();
  }
})();
