// features.js - السبورة، الألعاب، المناسبات، بومودورو، السينما لايف، والمكالمات
import { collection, addDoc, setDoc, getDocs, updateDoc, deleteDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

const $ = (id) => document.getElementById(id);

export function initRoomFeatures({ currentUser, roomFeatureDoc, sendSystemAlert, getNtfyTopic, notifySound, getActiveDMUser }) {
  // 1. المناسبات والعد التنازلي
  let currentEventsList = [];
  const countdownModal = $("countdown-modal");

  if ($("add-event-btn") && countdownModal) {
    $("add-event-btn").onclick = () => {
      $("event-title-input").value = "";
      $("event-date-input").value = "";
      $("event-recurring-input").checked = false;
      countdownModal.style.display = "flex";
    };
  }
  if ($("close-countdown-btn") && countdownModal) $("close-countdown-btn").onclick = () => countdownModal.style.display = "none";

  if ($("save-countdown-btn")) {
    $("save-countdown-btn").onclick = async () => {
      const title = $("event-title-input").value.trim();
      const dateStr = $("event-date-input").value;
      const isRecurring = $("event-recurring-input").checked;
      if (!title || !dateStr) return alert("⚠️ اكتب اسم المناسبة واختار التاريخ!");
      const updatedEvents = [...currentEventsList, { id: "ev_" + Date.now(), title, targetDate: dateStr, isRecurring }];
      await setDoc(roomFeatureDoc("countdown"), { events: updatedEvents });
      countdownModal.style.display = "none";
    };
  }

  window.deleteEvent = async (eventId) => {
    if (!confirm("حذف المناسبة دي؟")) return;
    await setDoc(roomFeatureDoc("countdown"), { events: currentEventsList.filter(ev => ev.id !== eventId) });
  };

  function renderEventsList(events) {
    currentEventsList = Array.isArray(events) ? events : [];
    const listEl = $("events-list");
    if (!listEl) return;
    if (currentEventsList.length === 0) {
      listEl.innerHTML = `<div class="empty-events">لا توجد مناسبات مضافة بعد</div>`;
      return;
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const processed = currentEventsList.map(ev => {
      const [origYear, m, d] = ev.targetDate.split("-").map(Number);
      let target = new Date(origYear, m - 1, d);
      let yearsPassed = 0;
      if (ev.isRecurring && target < today) {
        target = new Date(today.getFullYear(), m - 1, d);
        if (target < today) target = new Date(today.getFullYear() + 1, m - 1, d);
        yearsPassed = target.getFullYear() - origYear;
      }
      const diff = Math.round((target - today) / (1000 * 60 * 60 * 24));
      return { ...ev, diff, yearsPassed, sortWeight: diff >= 0 ? diff : 100000 + Math.abs(diff) };
    }).sort((a, b) => a.sortWeight - b.sortWeight);

    listEl.innerHTML = processed.map(ev => {
      const yearBadge = (ev.isRecurring && ev.yearsPassed > 0) ? ` 🎂 (${ev.yearsPassed})` : "";
      const statusText = ev.diff > 0 ? `باقي ${ev.diff} يوم (${ev.targetDate})` : (ev.diff === 0 ? `النهاردة! 🎉${yearBadge}` : `عدّت من ${Math.abs(ev.diff)} يوم ✓`);
      return `
        <div class="event-item">
          <div class="event-info">
            <span class="event-title">📌 ${ev.title}${yearBadge}</span>
            <span class="event-days">${statusText}</span>
          </div>
          <button type="button" class="del-event-btn" onclick="deleteEvent('${ev.id}')">✕</button>
        </div>`;
    }).join("");
  }

  onSnapshot(roomFeatureDoc("countdown"), (d) => {
    renderEventsList(d.exists() && Array.isArray(d.data().events) ? d.data().events : []);
  });

  // 2. مؤقت بومودورو المشترك
  const pomoModal = $("pomo-modal");
  let pomoSelectedMinutes = 25;
  let pomoState = { running: false, endTime: 0, mode: "تركيز 📚" };
  let pomoInterval = null;

  if ($("pomo-header-btn") && pomoModal) $("pomo-header-btn").onclick = () => pomoModal.style.display = "flex";
  if ($("close-pomo-btn") && pomoModal) $("close-pomo-btn").onclick = () => pomoModal.style.display = "none";

  if ($("pomo-focus-btn")) $("pomo-focus-btn").onclick = () => {
    pomoSelectedMinutes = 25;
    if (!pomoState.running) $("pomo-display").textContent = "25:00";
  };
  if ($("pomo-break-btn")) $("pomo-break-btn").onclick = () => {
    pomoSelectedMinutes = 5;
    if (!pomoState.running) $("pomo-display").textContent = "05:00";
  };

  if ($("pomo-start-btn")) $("pomo-start-btn").onclick = async () => {
    const modeName = pomoSelectedMinutes === 25 ? "جلسة تركيز 📚" : "وقت راحة ☕";
    const endTime = Date.now() + pomoSelectedMinutes * 60 * 1000;
    await setDoc(roomFeatureDoc("pomodoro"), { running: true, endTime, mode: modeName, startedBy: currentUser.name });
    await sendSystemAlert(`⏱️ بدأ (${currentUser.name}) ${modeName} (${pomoSelectedMinutes} دقيقة)`);
  };

  if ($("pomo-stop-btn")) $("pomo-stop-btn").onclick = async () => {
    await setDoc(roomFeatureDoc("pomodoro"), { running: false, endTime: 0, mode: "متوقف" });
  };

  function updatePomoUI() {
    const headerBadge = $("header-pomo-badge");
    if (!pomoState.running || !pomoState.endTime) {
      clearInterval(pomoInterval);
      if (headerBadge) headerBadge.style.display = "none";
      if ($("pomo-mode-label")) $("pomo-mode-label").textContent = "جاهز للبدء";
      if ($("pomo-display")) $("pomo-display").textContent = `${String(pomoSelectedMinutes).padStart(2, "0")}:00`;
      return;
    }

    const remMs = pomoState.endTime - Date.now();
    if (remMs <= 0) {
      clearInterval(pomoInterval);
      pomoState.running = false;
      notifySound.play().catch(() => {});
      if (headerBadge) headerBadge.style.display = "none";
      if ($("pomo-mode-label")) $("pomo-mode-label").textContent = "🎉 انتهى الوقت!";
      if ($("pomo-display")) $("pomo-display").textContent = "00:00";
      return;
    }

    const totalSec = Math.ceil(remMs / 1000);
    const mins = String(Math.floor(totalSec / 60)).padStart(2, "0");
    const secs = String(totalSec % 60).padStart(2, "0");
    const formatted = `${mins}:${secs}`;

    if (headerBadge) { headerBadge.style.display = "inline"; headerBadge.textContent = formatted; }
    if ($("pomo-mode-label")) $("pomo-mode-label").textContent = pomoState.mode;
    if ($("pomo-display")) $("pomo-display").textContent = formatted;
  }

  onSnapshot(roomFeatureDoc("pomodoro"), (d) => {
    clearInterval(pomoInterval);
    if (d.exists() && d.data().running) {
      pomoState = d.data();
      updatePomoUI();
      pomoInterval = setInterval(updatePomoUI, 1000);
    } else {
      pomoState = { running: false, endTime: 0, mode: "جاهز للبدء" };
      updatePomoUI();
    }
  });

  // 3. لعبة XO لايف
  const gameModal = $("game-modal");
  let xoState = { board: Array(9).fill(""), turn: "X", playerX: null, playerO: null, winner: null };
  if ($("game-btn") && gameModal) $("game-btn").onclick = () => gameModal.style.display = "flex";
  if ($("close-game-btn") && gameModal) $("close-game-btn").onclick = () => gameModal.style.display = "none";

  function checkXOWinner(b) {
    const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
    for (const [a, c, d] of lines) if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a];
    return b.includes("") ? null : "DRAW";
  }

  window.playXOCell = async (idx) => {
    if (xoState.winner || xoState.board[idx]) return;
    let { board, turn, playerX, playerO } = xoState;
    const newBoard = [...board];
    if (turn === "X") {
      if (playerX && playerX.id !== currentUser.id) return alert(`الدور الآن للاعب X (${playerX.name})`);
      if (!playerX) playerX = { id: currentUser.id, name: currentUser.name };
      newBoard[idx] = "X";
    } else {
      if (playerX?.id === currentUser.id && !playerO) return alert("انتظر عضو آخر يلعب بدور O!");
      if (playerO && playerO.id !== currentUser.id) return alert(`الدور الآن للاعب O (${playerO.name})`);
      if (!playerO) playerO = { id: currentUser.id, name: currentUser.name };
      newBoard[idx] = "O";
    }
    const winner = checkXOWinner(newBoard);
    await setDoc(roomFeatureDoc("xo_game"), { board: newBoard, turn: turn === "X" ? "O" : "X", playerX, playerO, winner });
    if (winner) {
      await sendSystemAlert(winner === "DRAW" ? "🤝 انتهت لعبة XO بالتعادل!" : `🏆 فاز (${winner === "X" ? playerX.name : playerO.name}) في لعبة XO!`);
    }
  };

  if ($("xo-reset-btn")) {
    $("xo-reset-btn").onclick = () => setDoc(roomFeatureDoc("xo_game"), { board: Array(9).fill(""), turn: "X", playerX: null, playerO: null, winner: null });
  }

  onSnapshot(roomFeatureDoc("xo_game"), (d) => {
    if (d.exists()) xoState = { board: Array(9).fill(""), turn: "X", playerX: null, playerO: null, winner: null, ...d.data() };
    const boardEl = $("xo-board"), statusEl = $("xo-status"), playersEl = $("xo-players-info");
    if (!boardEl) return;
    playersEl.textContent = `❌ ${xoState.playerX?.name || "متاح"}   VS   ⭕ ${xoState.playerO?.name || "متاح"}`;
    if (xoState.winner === "DRAW") { statusEl.textContent = "🤝 تعادل!"; statusEl.style.color = "#fbbf24"; }
    else if (xoState.winner) { statusEl.textContent = `🏆 الفائز: ${xoState.winner === "X" ? xoState.playerX?.name : xoState.playerO?.name}`; statusEl.style.color = "#22c55e"; }
    else { statusEl.textContent = `دور اللعب: ${xoState.turn === "X" ? "❌ (X)" : "⭕ (O)"}`; statusEl.style.color = "#38bdf8"; }
    boardEl.innerHTML = xoState.board.map((c, i) => `<button type="button" class="xo-cell ${c.toLowerCase()}" onclick="playXOCell(${i})">${c}</button>`).join("");
  });

  // 4. السبورة المشتركة
  const boardModal = $("board-modal"), canvas = $("shared-canvas"), ctx = canvas?.getContext("2d");
  if (ctx) { ctx.lineCap = "round"; ctx.lineWidth = 3; }
  let isDrawing = false, lastX = 0, lastY = 0, strokePoints = [], lastBoardTs = 0, lastClearTs = 0;

  if ($("board-btn")) $("board-btn").onclick = () => boardModal.style.display = "flex";
  if ($("close-board-btn")) $("close-board-btn").onclick = () => boardModal.style.display = "none";

  const getPos = (e) => {
    const r = canvas.getBoundingClientRect();
    const cx = e.touches ? e.touches[0].clientX : e.clientX;
    const cy = e.touches ? e.touches[0].clientY : e.clientY;
    return { x: ((cx - r.left) / r.width) * canvas.width, y: ((cy - r.top) / r.height) * canvas.height };
  };

  if (canvas) {
    const start = (e) => { isDrawing = true; const p = getPos(e); lastX = p.x; lastY = p.y; strokePoints = [p]; };
    const move = (e) => {
      if (!isDrawing) return; e.preventDefault();
      const p = getPos(e);
      ctx.strokeStyle = $("board-color").value;
      ctx.beginPath(); ctx.moveTo(lastX, lastY); ctx.lineTo(p.x, p.y); ctx.stroke();
      lastX = p.x; lastY = p.y; strokePoints.push(p);
    };
    const end = async () => {
      if (!isDrawing) return; isDrawing = false;
      if (strokePoints.length > 1) await setDoc(roomFeatureDoc("whiteboard"), { color: $("board-color").value, points: strokePoints, ts: Date.now() });
      strokePoints = [];
    };
    canvas.addEventListener("mousedown", start); canvas.addEventListener("mousemove", move); window.addEventListener("mouseup", end);
    canvas.addEventListener("touchstart", start, { passive: false }); canvas.addEventListener("touchmove", move, { passive: false }); canvas.addEventListener("touchend", end);
  }

  if ($("board-clear-btn")) $("board-clear-btn").onclick = () => { ctx.clearRect(0, 0, canvas.width, canvas.height); setDoc(roomFeatureDoc("whiteboard"), { clearTs: Date.now() }); };

  onSnapshot(roomFeatureDoc("whiteboard"), (d) => {
    if (!d.exists() || !ctx) return;
    const data = d.data();
    if (data.clearTs && data.clearTs !== lastClearTs) { lastClearTs = data.clearTs; ctx.clearRect(0, 0, canvas.width, canvas.height); }
    if (data.points && data.ts !== lastBoardTs) {
      lastBoardTs = data.ts; ctx.strokeStyle = data.color || "#38bdf8"; ctx.beginPath();
      data.points.forEach((pt, idx) => idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y));
      ctx.stroke();
    }
  });

  // 5. يوتيوب + وضع السينما لايف (Watch Party Cinema Mode)
  if ($("yt-btn")) $("yt-btn").onclick = async () => {
    const url = prompt("حط رابط فيديو يوتيوب:");
    const match = url?.match(/(?:v=|youtu\.be\/|embed\/)([a-zA-Z0-9_-]{11})/);
    if (match) await setDoc(roomFeatureDoc("shared_video"), { videoId: match[1] });
  };
  if ($("yt-close")) $("yt-close").onclick = () => {
    document.body.classList.remove("cinema-mode");
    setDoc(roomFeatureDoc("shared_video"), { videoId: null });
  };
  if ($("cinema-mode-btn")) $("cinema-mode-btn").onclick = () => {
    const active = document.body.classList.toggle("cinema-mode");
    $("cinema-mode-btn").textContent = active ? "🔙 تصغير الفيديو" : "🍿 وضع السينما";
  };

  onSnapshot(roomFeatureDoc("shared_video"), (d) => {
    const bar = $("yt-bar"), frame = $("yt-frame");
    if (d.exists() && d.data().videoId) {
      bar.style.display = "flex";
      const s = `https://www.youtube.com/embed/${d.data().videoId}?autoplay=1`;
      if (frame.src !== s) frame.src = s;
    } else {
      bar.style.display = "none";
      frame.src = "";
      document.body.classList.remove("cinema-mode");
      if ($("cinema-mode-btn")) $("cinema-mode-btn").textContent = "🍿 وضع السينما";
    }
  });

  // 6. الموسيقى
  if ($("music-btn")) $("music-btn").onclick = async () => {
    const url = prompt("رابط Spotify أو SoundCloud:");
    if (!url) return;
    const embedUrl = url.includes("open.spotify.com") ? url.replace("open.spotify.com/", "open.spotify.com/embed/").split("?")[0]
      : (url.includes("soundcloud.com") ? `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}&color=%235288c1&auto_play=true` : null);
    if (embedUrl) await setDoc(roomFeatureDoc("shared_music"), { embedUrl });
  };
  if ($("music-close")) $("music-close").onclick = () => setDoc(roomFeatureDoc("shared_music"), { embedUrl: null });
  onSnapshot(roomFeatureDoc("shared_music"), (d) => {
    const bar = $("music-bar"), frame = $("music-frame");
    if (d.exists() && d.data().embedUrl) { bar.style.display = "flex"; if (frame.src !== d.data().embedUrl) frame.src = d.data().embedUrl; }
    else { bar.style.display = "none"; frame.src = ""; }
  });

  // 7. المكالمات ومشاركة الشاشة (مع معالجة ذكية للأذونات والأجهزة بدون كاميرا)
  const rtcConfig = { iceServers: [{ urls: ["stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302"] }] };
  let peerConnection = null, localStream = null, remoteStream = null, screenStream = null, callTimer = null, callSec = 0;

  const startTimer = () => {
    clearInterval(callTimer); callSec = 0;
    callTimer = setInterval(() => {
      callSec++;
      $("call-timer").textContent = `${String(Math.floor(callSec / 60)).padStart(2, "0")}:${String(callSec % 60).padStart(2, "0")}`;
    }, 1000);
  };

  const setupMedia = async (withVideo) => {
    let actualVideo = withVideo;
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: withVideo });
    } catch (err) {
      // إذا طلب مكالمة فيديو ولا توجد كاميرا متصلة بالجهاز، نجرب الصوت فقط تلقائياً
      if (withVideo && (err.name === "NotFoundError" || err.name === "DevicesNotFoundError")) {
        localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        actualVideo = false;
      } else {
        throw err;
      }
    }
    remoteStream = new MediaStream();
    $("local-video").srcObject = localStream;
    $("remote-video").srcObject = remoteStream;
    $("video-grid").style.display = actualVideo ? "block" : "none";
    $("toggle-cam-btn").style.display = actualVideo ? "flex" : "none";
    return actualVideo;
  };

  const createPC = (ref, colName) => {
    peerConnection = new RTCPeerConnection(rtcConfig);
    localStream.getTracks().forEach(t => peerConnection.addTrack(t, localStream));
    peerConnection.ontrack = (e) => e.streams[0].getTracks().forEach(t => remoteStream.addTrack(t));
    peerConnection.onicecandidate = (e) => { if (e.candidate) addDoc(collection(ref, colName), e.candidate.toJSON()); };
  };

  const endCall = async (updateDb = true) => {
    clearInterval(callTimer); $("call-timer").textContent = "00:00";
    if (screenStream) { screenStream.getTracks().forEach(t => t.stop()); screenStream = null; }
    $("share-screen-btn")?.classList.remove("sharing");
    if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
    if (peerConnection) { peerConnection.close(); peerConnection = null; }
    $("call-modal").style.display = "none";
    if (updateDb) await setDoc(roomFeatureDoc("active_call"), { status: "ended" });
  };

  const showMediaError = (err) => {
    if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
      alert("⚠️ تم رفض الإذن من المتصفح أو من إعدادات خصوصية ويندوز للمايك/الكاميرا!");
    } else if (err.name === "NotFoundError" || err.name === "DevicesNotFoundError") {
      alert("⚠️ لم يتم العثور على مايكروفون متصل بهذا الجهاز!");
    } else if (err.name === "NotReadableError" || err.name === "TrackStartError") {
      alert("⚠️ المايك أو الكاميرا قيد الاستخدام حالياً في برنامج آخر (مثل Zoom أو Discord)!");
    } else {
      alert(`⚠️ تعذر تشغيل المكالمة: ${err.message}`);
    }
  };

  const startCall = async (withVideo) => {
    try {
      const actualVideo = await setupMedia(withVideo);
      const ref = roomFeatureDoc("active_call");
      for (const sub of ["callerCandidates", "calleeCandidates"]) {
        const s = await getDocs(collection(ref, sub)); s.forEach(d => deleteDoc(d.ref));
      }
      createPC(ref, "callerCandidates");
      const offer = await peerConnection.createOffer();
      await peerConnection.setLocalDescription(offer);
      const dmTarget = getActiveDMUser ? getActiveDMUser() : null;
      await setDoc(ref, {
        status: "ringing",
        withVideo: actualVideo,
        callerId: currentUser.id,
        callerName: currentUser.name,
        targetUserId: dmTarget ? dmTarget.id : null,
        offer: { type: offer.type, sdp: offer.sdp }
      });
      $("call-status-text").textContent = dmTarget ? `📡 جاري الرن على ${dmTarget.name}...` : `📡 جاري الرن في الغرفة...`;
      $("accept-call-btn").style.display = "none";
      $("call-modal").style.display = "flex";
      onSnapshot(collection(ref, "calleeCandidates"), (s) => s.docChanges().forEach(c => { if (c.type === "added" && peerConnection) peerConnection.addIceCandidate(new RTCIceCandidate(c.doc.data())).catch(() => {}); }));
      fetch(getNtfyTopic(), { method: "POST", body: `${currentUser.name} بيرن عليك`, headers: { "Title": `[${currentUser.roomCode}] مكالمة`, "Priority": "urgent" } }).catch(() => {});
    } catch (err) {
      showMediaError(err);
      endCall(false);
    }
  };

  const answerCall = async (data) => {
    try {
      await setupMedia(data.withVideo);
      const ref = roomFeatureDoc("active_call");
      createPC(ref, "calleeCandidates");
      await peerConnection.setRemoteDescription(new RTCSessionDescription(data.offer));
      const answer = await peerConnection.createAnswer();
      await peerConnection.setLocalDescription(answer);
      await updateDoc(ref, { status: "connected", answer: { type: answer.type, sdp: answer.sdp } });
      $("accept-call-btn").style.display = "none";
      $("call-status-text").textContent = "🟢 متصل الآن";
      startTimer();
      onSnapshot(collection(ref, "callerCandidates"), (s) => s.docChanges().forEach(c => { if (c.type === "added" && peerConnection) peerConnection.addIceCandidate(new RTCIceCandidate(c.doc.data())).catch(() => {}); }));
    } catch (err) {
      showMediaError(err);
      endCall(true);
    }
  };

  if ($("voice-call-btn")) $("voice-call-btn").onclick = () => startCall(false);
  if ($("video-call-btn")) $("video-call-btn").onclick = () => startCall(true);
  if ($("hangup-call-btn")) $("hangup-call-btn").onclick = () => endCall(true);
  if ($("toggle-mic-btn")) $("toggle-mic-btn").onclick = (e) => { const t = localStream?.getAudioTracks()[0]; if (t) { t.enabled = !t.enabled; e.target.textContent = t.enabled ? "🎤" : "🔇"; } };
  if ($("toggle-cam-btn")) $("toggle-cam-btn").onclick = (e) => { const t = localStream?.getVideoTracks()[0]; if (t) { t.enabled = !t.enabled; e.target.textContent = t.enabled ? "📷" : "🚫"; } };
  if ($("share-screen-btn")) $("share-screen-btn").onclick = async () => {
    if (!peerConnection || !navigator.mediaDevices?.getDisplayMedia) return;
    if (screenStream) { screenStream.getTracks().forEach(t => t.stop()); screenStream = null; $("share-screen-btn").classList.remove("sharing"); return; }
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const track = screenStream.getVideoTracks()[0];
      $("video-grid").style.display = "block"; $("local-video").srcObject = screenStream; $("share-screen-btn").classList.add("sharing");
      const sender = peerConnection.getSenders().find(s => s.track?.kind === "video");
      if (sender) await sender.replaceTrack(track); else peerConnection.addTrack(track, screenStream);
      track.onended = () => { screenStream = null; $("share-screen-btn").classList.remove("sharing"); };
    } catch {}
  };

  onSnapshot(roomFeatureDoc("active_call"), async (d) => {
    if (!d.exists()) return;
    const data = d.data();
    const isForMe = !data.targetUserId || data.targetUserId === currentUser.id;
    if (data.status === "ringing" && data.callerId !== currentUser.id && isForMe && !peerConnection) {
      notifySound.play().catch(() => {});
      $("call-status-text").textContent = data.targetUserId ? `📲 ${data.callerName} يتصل بك خاص...` : `📲 ${data.callerName} يتصل بالغرفة...`;
      $("video-grid").style.display = "none"; $("accept-call-btn").style.display = "flex"; $("call-modal").style.display = "flex";
      $("accept-call-btn").onclick = () => answerCall(data);
    } else if (data.status === "connected" && data.callerId === currentUser.id && peerConnection && !peerConnection.currentRemoteDescription) {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
      $("call-status-text").textContent = "🟢 متصل الآن"; startTimer();
    } else if (data.status === "ended" && $("call-modal").style.display === "flex") endCall(false);
  });
}