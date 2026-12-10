import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getFirestore, collection, addDoc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, doc, onSnapshot, query, orderBy, limitToLast, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { deriveEncryptionKey, getDmEncryptionKey, hashPasscode, encryptText, decryptText } from "./crypto.js";
import { initRoomFeatures } from "./features.js";

const firebaseConfig = {
  apiKey: "AIzaSyDD0Sd9hCuALO6c92cOkM5WWnaJlJChuIk",
  authDomain: "pulsechatrooms.firebaseapp.com",
  projectId: "pulsechatrooms",
  storageBucket: "pulsechatrooms.firebasestorage.app",
  messagingSenderId: "638269212318",
  appId: "1:638269212318:web:817f3f51fe5a3c9ad8dd8f",
  measurementId: "G-YR22EY8DQN"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const notifySound = new Audio("https://assets.mixkit.co/active_storage/sfx/2354/2354-preview.mp3");
const $ = (id) => document.getElementById(id);

let userAvatarsMap = {};
let roomUsersMap = {};
let messagesCache = {};
let latestSnapshotDocs = [];
let currentUser = JSON.parse(localStorage.getItem("pulse_rooms_user"));
let chatStarted = false;
let isRoomAdmin = false;
let roomSettings = { isLocked: false, copyProtection: false, ttlSeconds: 0, adminId: "" };

// حالة المحادثة النشطة (null = الشات العام للغرفة | object = شات خاص مع عضو)
let activeDMUser = null;
let activeMessagesUnsub = null;
let dmUnreadCounts = {};
let roomGeneralUnread = 0;

// حالة الرد أو التعديل
let replyToData = null;
let editingMsgId = null;

const roomDoc = () => doc(db, "rooms", currentUser.roomCode);
const roomUsersCol = () => collection(db, "rooms", currentUser.roomCode, "users");
const roomUserDoc = (uid) => doc(db, "rooms", currentUser.roomCode, "users", uid);
const roomFeatureDoc = (feat) => doc(db, "rooms", currentUser.roomCode, "features", feat);
const getNtfyTopic = () => `https://ntfy.sh/pulserooms_${currentUser.roomCode.toLowerCase()}`;

const getActiveMsgsCol = () => activeDMUser
  ? collection(db, "rooms", currentUser.roomCode, "dms", activeDMUser.pairId, "messages")
  : collection(db, "rooms", currentUser.roomCode, "messages");

const getActiveMsgDoc = (mid) => activeDMUser
  ? doc(db, "rooms", currentUser.roomCode, "dms", activeDMUser.pairId, "messages", mid)
  : doc(db, "rooms", currentUser.roomCode, "messages", mid);

// ==========================================
// 1. الغرف الأخيرة (Recent Rooms) & رابط الدعوة
// ==========================================
function saveRecentRoom(roomObj) {
  let list = JSON.parse(localStorage.getItem("pulse_recent_rooms") || "[]");
  list = list.filter(r => r.roomCode !== roomObj.roomCode);
  list.unshift({
    roomCode: roomObj.roomCode,
    roomPasscode: roomObj.roomPasscode,
    name: roomObj.name,
    avatar: roomObj.avatar
  });
  localStorage.setItem("pulse_recent_rooms", JSON.stringify(list.slice(0, 3)));
}

function renderRecentRooms() {
  const box = $("recent-rooms-box");
  const listEl = $("recent-rooms-list");
  if (!box || !listEl) return;
  const list = JSON.parse(localStorage.getItem("pulse_recent_rooms") || "[]");
  if (list.length === 0) { box.style.display = "none"; return; }
  box.style.display = "block";
  listEl.innerHTML = list.map((r, idx) => `
    <div class="recent-room-item" onclick="quickJoinRecent(${idx})">
      <div>
        <span class="recent-room-code">🔐 ${r.roomCode}</span>
        <span class="recent-room-user"> (${r.name})</span>
      </div>
      <span style="font-size:12px; color:var(--accent);">دخول ⬅</span>
    </div>
  `).join("");
}

window.quickJoinRecent = (idx) => {
  const list = JSON.parse(localStorage.getItem("pulse_recent_rooms") || "[]");
  const item = list[idx];
  if (!item) return;
  $("username-input").value = item.name;
  $("room-code-input").value = item.roomCode;
  $("passcode-input").value = item.roomPasscode;
  attemptLogin();
};

renderRecentRooms();

const invitedRoom = new URLSearchParams(window.location.search).get("room");
if (invitedRoom && $("room-code-input")) $("room-code-input").value = invitedRoom.toUpperCase();
if ($("gen-room-btn")) $("gen-room-btn").onclick = () => $("room-code-input").value = "RM-" + Math.random().toString(36).substring(2, 7).toUpperCase();

// ==========================================
// 2. الأفاتار وضغط الصور
// ==========================================
const renderAvatar = (av) => av?.startsWith("data:image") ? `<img src="${av}" loading="lazy">` : (av || "👤");

function setupAvatarSelector(pickerSelector, uploadId, previewEl, onSelect) {
  document.querySelectorAll(`${pickerSelector} .avatar-opt[data-av]`).forEach(el => {
    el.onclick = () => {
      document.querySelectorAll(`${pickerSelector} .avatar-opt`).forEach(x => x.classList.remove("selected"));
      el.classList.add("selected");
      if (previewEl) previewEl.innerHTML = el.dataset.av;
      onSelect(el.dataset.av);
    };
  });
  const upEl = $(uploadId);
  if (upEl) upEl.onchange = (e) => {
    const file = e.target.files[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas"); c.width = 100; c.height = 100;
        c.getContext("2d").drawImage(img, 0, 0, 100, 100);
        const url = c.toDataURL("image/jpeg", 0.65);
        if (previewEl) previewEl.innerHTML = `<img src="${url}">`;
        onSelect(url);
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  };
}

let selectedAvatar = "😎", avatarChanged = false, tempModalAvatar = "😎";
setupAvatarSelector("#avatar-picker", "avatar-upload", $("avatar-preview"), (av) => { selectedAvatar = av; avatarChanged = true; });
setupAvatarSelector("#modal-avatar-picker", "modal-avatar-upload", $("modal-avatar-preview"), (av) => { tempModalAvatar = av; });

const openAvatarEditor = () => {
  if (!currentUser) return;
  tempModalAvatar = currentUser.avatar;
  $("modal-avatar-preview").innerHTML = renderAvatar(tempModalAvatar);
  $("avatar-modal").style.display = "flex";
};
if ($("open-avatar-modal")) $("open-avatar-modal").onclick = openAvatarEditor;
if ($("header-my-avatar")) $("header-my-avatar").onclick = openAvatarEditor;
if ($("close-avatar-modal")) $("close-avatar-modal").onclick = () => $("avatar-modal").style.display = "none";
if ($("save-avatar-btn")) $("save-avatar-btn").onclick = async () => {
  currentUser.avatar = tempModalAvatar;
  localStorage.setItem("pulse_rooms_user", JSON.stringify(currentUser));
  saveRecentRoom(currentUser);
  userAvatarsMap[currentUser.id] = tempModalAvatar;
  $("my-avatar").innerHTML = `${renderAvatar(currentUser.avatar)}<div class="online-dot"></div>`;
  $("header-my-avatar").innerHTML = renderAvatar(currentUser.avatar);
  await setDoc(roomUserDoc(currentUser.id), { avatar: tempModalAvatar }, { merge: true });
  $("avatar-modal").style.display = "none";
};

// ==========================================
// 3. إدارة الغرفة والأدمن
// ==========================================
const updatePresence = (isTyping = false) => {
  if (!currentUser) return;
  setDoc(roomUserDoc(currentUser.id), {
    name: currentUser.name,
    avatar: currentUser.avatar,
    lastActive: Date.now(),
    isTyping: activeDMUser ? false : isTyping,
    dmTypingTo: activeDMUser && isTyping ? activeDMUser.id : ""
  }, { merge: true });
};

const copyInviteLink = () => {
  const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(currentUser.roomCode)}`;
  navigator.clipboard.writeText(url).then(() => alert(`✅ تم نسخ رابط الغرفة:\n${url}\nكلمة السر: ${currentUser.roomPasscode}`)).catch(() => prompt("انسخ الرابط:", url));
};
if ($("share-room-btn")) $("share-room-btn").onclick = copyInviteLink;
if ($("copy-link-header-btn")) $("copy-link-header-btn").onclick = copyInviteLink;

async function sendSystemAlert(alertText) {
  if (!currentUser) return;
  await addDoc(collection(db, "rooms", currentUser.roomCode, "messages"), {
    isSystem: true,
    text: await encryptText(alertText),
    senderId: currentUser.id,
    senderName: currentUser.name,
    createdAt: serverTimestamp()
  });
}

if ($("toggle-lock-btn")) $("toggle-lock-btn").onclick = async () => {
  if (!isRoomAdmin) return;
  const next = !roomSettings.isLocked;
  await updateDoc(roomDoc(), { isLocked: next });
  await sendSystemAlert(next ? "🔒 قام الأدمن بقفل الغرفة" : "🔓 قام الأدمن بفتح الغرفة");
};
if ($("toggle-shield-btn")) $("toggle-shield-btn").onclick = async () => {
  if (!isRoomAdmin) return;
  const next = !roomSettings.copyProtection;
  await updateDoc(roomDoc(), { copyProtection: next });
  await sendSystemAlert(next ? "🛡️ فعّل الأدمن وضع منع نسخ النصوص" : "🛡️ أوقف الأدمن وضع منع النسخ");
};
if ($("ttl-select")) $("ttl-select").onchange = async (e) => {
  if (!isRoomAdmin) return;
  const sec = Number(e.target.value);
  await updateDoc(roomDoc(), { ttlSeconds: sec });
  await sendSystemAlert(sec > 0 ? `⏳ التدمير الذاتي مفعل (${sec} ثانية)` : "⏳ تم إيقاف التدمير الذاتي");
};
if ($("nuke-room-btn")) $("nuke-room-btn").onclick = async () => {
  if (!isRoomAdmin || !confirm("⚠️ مسح جميع رسائل الغرفة نهائياً؟")) return;
  const snap = await getDocs(collection(db, "rooms", currentUser.roomCode, "messages"));
  await Promise.all(snap.docs.map(d => deleteDoc(d.ref)));
  await setDoc(roomFeatureDoc("pinned_msg"), { msgId: null });
  await sendSystemAlert("💣 قام الأدمن بمسح سجل الغرفة");
};

window.kickMember = async (uid, name) => {
  if (!isRoomAdmin || uid === currentUser.id || !confirm(`طرد ${name}؟`)) return;
  await updateDoc(roomUserDoc(uid), { kicked: true, lastActive: 0 });
  await sendSystemAlert(`🚫 قام الأدمن بطرد (${name})`);
};

document.addEventListener("copy", (e) => { if (roomSettings.copyProtection) e.preventDefault(); });
document.addEventListener("contextmenu", (e) => { if (roomSettings.copyProtection && e.target.closest("#messages-container")) e.preventDefault(); });

setInterval(() => {
  if (!currentUser || !latestSnapshotDocs.length) return;
  const now = Date.now();
  latestSnapshotDocs.forEach(d => {
    if (d.data().expiresAt && now >= d.data().expiresAt) deleteDoc(getActiveMsgDoc(d.id)).catch(() => {});
  });
}, 2500);

async function initUserSession(user) {
  await deriveEncryptionKey(user.roomCode, user.roomPasscode);
  saveRecentRoom(user);
  userAvatarsMap[user.id] = user.avatar;
  $("login-screen").style.display = "none";
  $("app-layout").style.display = "flex";
  $("my-name").textContent = user.name;
  $("sidebar-room-code").textContent = user.roomCode;
  $("header-room-title").textContent = `غرفة: ${user.roomCode}`;
  $("my-avatar").innerHTML = `${renderAvatar(user.avatar)}<div class="online-dot"></div>`;
  $("header-my-avatar").innerHTML = renderAvatar(user.avatar);
  updatePresence(false);
  setInterval(() => updatePresence(false), 15000);
  if (!chatStarted) {
    chatStarted = true;
    initRoomFeatures({
      currentUser,
      roomFeatureDoc,
      sendSystemAlert,
      getNtfyTopic,
      notifySound,
      getActiveDMUser: () => activeDMUser
    });
    startChatListeners();
  }
}

if (currentUser?.roomCode && currentUser?.roomPasscode) initUserSession(currentUser);

async function attemptLogin() {
  const name = $("username-input").value.trim();
  const roomCode = $("room-code-input").value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  const roomPass = $("passcode-input").value.trim();
  const errEl = $("login-error"), btn = $("join-btn");

  if (!name || !roomCode || !roomPass) { errEl.textContent = "⚠️ اكتب اسمك وكود الغرفة وكلمة السر!"; errEl.style.display = "block"; return; }
  btn.disabled = true; btn.textContent = "جاري الدخول..."; errEl.style.display = "none";

  try {
    const passHash = await hashPasscode(roomCode, roomPass);
    const rRef = doc(db, "rooms", roomCode);
    const rSnap = await getDoc(rRef);
    const accountId = "usr_" + encodeURIComponent(name.toLowerCase());

    if (rSnap.exists()) {
      const rData = rSnap.data();
      if (rData.passHash !== passHash) { errEl.textContent = "❌ كلمة السر غير صحيحة!"; errEl.style.display = "block"; btn.disabled = false; btn.textContent = "دخول / إنشاء الغرفة 🔐"; return; }
      const uCheck = await getDoc(doc(db, "rooms", roomCode, "users", accountId));
      if (rData.isLocked && rData.adminId !== accountId && !(uCheck.exists() && !uCheck.data().kicked)) {
        errEl.textContent = "🔒 الغرفة مقفولة من قِبل الأدمن!"; errEl.style.display = "block"; btn.disabled = false; btn.textContent = "دخول / إنشاء الغرفة 🔐"; return;
      }
    } else {
      await setDoc(rRef, { code: roomCode, passHash, adminId: accountId, createdBy: name, isLocked: false, copyProtection: false, ttlSeconds: 0, createdAt: serverTimestamp() });
    }

    const uRef = doc(db, "rooms", roomCode, "users", accountId);
    const uSnap = await getDoc(uRef);
    const finalAvatar = (uSnap.exists() && !avatarChanged && uSnap.data().avatar) ? uSnap.data().avatar : selectedAvatar;
    await setDoc(uRef, { name, avatar: finalAvatar, lastActive: Date.now(), isTyping: false, dmTypingTo: "", kicked: false }, { merge: true });

    currentUser = { id: accountId, name, avatar: finalAvatar, roomCode, roomPasscode: roomPass };
    localStorage.setItem("pulse_rooms_user", JSON.stringify(currentUser));
    await initUserSession(currentUser);
  } catch {
    errEl.textContent = "⚠️ خطأ في الاتصال بقاعدة البيانات."; errEl.style.display = "block"; btn.disabled = false; btn.textContent = "دخول / إنشاء الغرفة 🔐";
  }
}

if ($("join-btn")) $("join-btn").onclick = attemptLogin;
if ($("passcode-input")) $("passcode-input").addEventListener("keypress", (e) => { if (e.key === "Enter") attemptLogin(); });
if ($("logout-btn")) $("logout-btn").onclick = async () => {
  if (currentUser) await setDoc(roomUserDoc(currentUser.id), { lastActive: 0, isTyping: false, dmTypingTo: "" }, { merge: true });
  localStorage.removeItem("pulse_rooms_user");
  window.location.href = window.location.pathname;
};

// ==========================================
// 4. التبديل السريع بين الشات العام والخاص (DM) + البحث اللحظي
// ==========================================
const msgContainer = $("messages-container");
const msgInput = $("msg-input");
const scrollBottomBtn = $("scroll-bottom-btn");
const unreadBadge = $("unread-badge");
let unreadCount = 0;
const defaultTitle = "PulseChat Rooms — غرف مشفرة";

function resetSearch() {
  if ($("search-bar")) $("search-bar").style.display = "none";
  if ($("chat-search-input")) $("chat-search-input").value = "";
  if ($("search-count-badge")) $("search-count-badge").textContent = "";
  msgContainer?.querySelectorAll(".msg-wrapper, .system-alert-msg").forEach(el => el.style.display = "");
}

if ($("search-toggle-btn")) $("search-toggle-btn").onclick = () => {
  const bar = $("search-bar");
  if (bar.style.display === "none") {
    bar.style.display = "flex";
    $("chat-search-input").focus();
  } else {
    resetSearch();
  }
};
if ($("close-search-btn")) $("close-search-btn").onclick = resetSearch;
if ($("chat-search-input")) $("chat-search-input").addEventListener("input", (e) => {
  const q = e.target.value.trim().toLowerCase();
  const items = msgContainer.querySelectorAll(".msg-wrapper");
  if (!q) {
    items.forEach(el => el.style.display = "");
    $("search-count-badge").textContent = "";
    return;
  }
  let matches = 0;
  items.forEach(el => {
    const txt = (el.dataset.searchText || "").toLowerCase();
    const ok = txt.includes(q);
    el.style.display = ok ? "" : "none";
    if (ok) matches++;
  });
  $("search-count-badge").textContent = `${matches} نتيجة`;
});

window.openPrivateChat = async (targetUserId) => {
  if (!currentUser || targetUserId === currentUser.id) return;
  const targetUser = roomUsersMap[targetUserId];
  if (!targetUser) return;

  resetSearch();
  cancelComposerMode();
  const pairId = [currentUser.id, targetUserId].sort().join("__");
  const dmKey = await getDmEncryptionKey(currentUser.roomCode, currentUser.roomPasscode, currentUser.id, targetUserId);

  activeDMUser = { id: targetUserId, name: targetUser.name, avatar: targetUser.avatar, pairId, key: dmKey };
  dmUnreadCounts[targetUserId] = 0;

  document.body.classList.add("in-dm-mode");
  if ($("header-back-public-btn")) $("header-back-public-btn").style.display = "inline-flex";
  $("header-room-title").innerHTML = `💬 خاص: <span style="color:#d8b4fe;">${targetUser.name}</span>`;
  msgInput.placeholder = `رسالة خاصة مشفرة لـ ${targetUser.name}...`;
  $("pinned-banner").style.display = "none";

  sidebar.classList.remove("open");
  overlay.classList.remove("open");

  renderUsersSidebar();
  subscribeToActiveMessages();
};

window.switchToPublicRoom = () => {
  if (!activeDMUser) return;
  resetSearch();
  cancelComposerMode();
  activeDMUser = null;
  roomGeneralUnread = 0;

  document.body.classList.remove("in-dm-mode");
  if ($("header-back-public-btn")) $("header-back-public-btn").style.display = "none";
  $("header-room-title").textContent = `غرفة: ${currentUser.roomCode}`;
  msgInput.placeholder = "اكتب رسالة مشفرة...";
  sidebar.classList.remove("open");
  overlay.classList.remove("open");

  renderUsersSidebar();
  subscribeToActiveMessages();
};

if ($("header-back-public-btn")) $("header-back-public-btn").onclick = window.switchToPublicRoom;

// ==========================================
// 5. التمرير السريع، العداد، وتثبيت الرسائل
// ==========================================
const isNearBottom = () => !msgContainer || (msgContainer.scrollHeight - msgContainer.scrollTop - msgContainer.clientHeight < 130);

function updateUnreadUI() {
  const totalUnread = unreadCount + roomGeneralUnread + Object.values(dmUnreadCounts).reduce((a, b) => a + b, 0);
  document.title = totalUnread > 0 ? `(${totalUnread}) 💬 رسالة جديدة!` : defaultTitle;
  if ($("sidebar-unread-msgs")) $("sidebar-unread-msgs").textContent = totalUnread;
  if (unreadBadge) {
    unreadBadge.style.display = unreadCount > 0 ? "flex" : "none";
    unreadBadge.textContent = unreadCount;
  }
  if (unreadCount > 0 && scrollBottomBtn) scrollBottomBtn.style.display = "flex";
}

function clearUnread() {
  if (unreadCount > 0) {
    unreadCount = 0;
    updateUnreadUI();
  }
}

if (msgContainer) {
  msgContainer.addEventListener("scroll", () => {
    if (isNearBottom()) {
      if (scrollBottomBtn) scrollBottomBtn.style.display = "none";
      clearUnread();
    } else if (scrollBottomBtn) {
      scrollBottomBtn.style.display = "flex";
    }
  });
}

if (scrollBottomBtn) {
  scrollBottomBtn.onclick = () => {
    msgContainer.scrollTop = msgContainer.scrollHeight;
    clearUnread();
  };
}
window.addEventListener("focus", () => { if (isNearBottom()) clearUnread(); });

let pinnedMsgId = null;
window.pinMessage = async (msgId) => {
  if (activeDMUser) return alert("التثبيت متاح في الشات العام للغرفة فقط.");
  const m = messagesCache[msgId];
  if (!m || !currentUser) return;
  const plain = await decryptText(m.text);
  const preview = plain || (m.file ? `📎 ${m.file.name}` : (m.image ? "🖼️ صورة" : "🎤 رسالة صوتية"));
  const encPreview = await encryptText(`${m.senderName}: ${preview}`);
  await setDoc(roomFeatureDoc("pinned_msg"), { msgId, preview: encPreview, by: currentUser.name });
};

if ($("unpin-btn")) {
  $("unpin-btn").onclick = async (e) => {
    e.stopPropagation();
    await setDoc(roomFeatureDoc("pinned_msg"), { msgId: null });
  };
}

if ($("pinned-banner")) {
  $("pinned-banner").onclick = () => {
    if (!pinnedMsgId) return;
    const targetEl = $(`msg_${pinnedMsgId}`);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
      targetEl.classList.remove("msg-highlight");
      void targetEl.offsetWidth;
      targetEl.classList.add("msg-highlight");
    }
  };
}

// ==========================================
// 6. إرسال وتعديل الرسائل، الملفات، التصويت، والواجهة
// ==========================================
const sidebar = $("sidebar"), overlay = $("sidebar-overlay");
if ($("open-sidebar")) $("open-sidebar").onclick = () => { sidebar.classList.add("open"); overlay.classList.add("open"); };
if ($("close-sidebar") && overlay) $("close-sidebar").onclick = overlay.onclick = () => { sidebar.classList.remove("open"); overlay.classList.remove("open"); };

const themes = ["default", "whatsapp", "cyber"]; let currentTheme = 0;
if ($("theme-toggle")) $("theme-toggle").onclick = () => { currentTheme = (currentTheme + 1) % themes.length; document.body.setAttribute("data-theme", themes[currentTheme]); };

function cancelComposerMode() {
  replyToData = null;
  editingMsgId = null;
  if ($("reply-preview")) $("reply-preview").style.display = "none";
  if ($("send-msg-btn")) $("send-msg-btn").textContent = "➤";
}

window.setReply = (name, text) => {
  editingMsgId = null;
  $("send-msg-btn").textContent = "➤";
  replyToData = { name, text: text || "مرفق" };
  $("reply-to-name").textContent = `الرد على ${replyToData.name}`;
  $("reply-to-text").textContent = replyToData.text;
  $("reply-preview").style.display = "flex";
  msgInput.focus();
};

window.startEditMsg = async (msgId) => {
  const m = messagesCache[msgId];
  if (!m || m.senderId !== currentUser.id) return;
  const activeKey = activeDMUser ? activeDMUser.key : null;
  const plain = await decryptText(m.text, activeKey);
  if (!plain) return;

  replyToData = null;
  editingMsgId = msgId;
  $("reply-to-name").textContent = "✏️ تعديل الرسالة";
  $("reply-to-text").textContent = plain;
  $("reply-preview").style.display = "flex";
  $("send-msg-btn").textContent = "✓";
  msgInput.value = plain;
  msgInput.focus();
};

if ($("cancel-reply")) $("cancel-reply").onclick = () => {
  if (editingMsgId) msgInput.value = "";
  cancelComposerMode();
};

let activeReactMsgId = null;
const reactPopup = $("react-popup");
window.openReactMenu = (e, msgId) => {
  e.stopPropagation(); activeReactMsgId = msgId; reactPopup.style.display = "flex";
  reactPopup.style.top = Math.max(10, e.clientY - 45) + "px";
  reactPopup.style.left = Math.min(window.innerWidth - 220, Math.max(10, e.clientX - 100)) + "px";
};
document.addEventListener("click", () => { if (reactPopup) reactPopup.style.display = "none"; });
reactPopup?.querySelectorAll("span").forEach(sp => {
  sp.onclick = () => { if (activeReactMsgId && currentUser) updateDoc(getActiveMsgDoc(activeReactMsgId), { [`reactions.${currentUser.id}`]: sp.textContent }); };
});

window.deleteMsg = (msgId) => { if (confirm("مسح الرسالة؟")) deleteDoc(getActiveMsgDoc(msgId)); };
window.voteInPoll = (msgId, idx) => { if (currentUser) updateDoc(getActiveMsgDoc(msgId), { [`poll.votes.${currentUser.id}`]: idx }); };

if ($("poll-btn")) $("poll-btn").onclick = () => {
  ["poll-question-input", "poll-opt-1", "poll-opt-2", "poll-opt-3", "poll-opt-4"].forEach(id => $(id).value = "");
  $("poll-modal").style.display = "flex";
};
if ($("close-poll-btn")) $("close-poll-btn").onclick = () => $("poll-modal").style.display = "none";
if ($("send-poll-btn")) $("send-poll-btn").onclick = async () => {
  const q = $("poll-question-input").value.trim();
  const opts = ["poll-opt-1", "poll-opt-2", "poll-opt-3", "poll-opt-4"].map(id => $(id).value.trim()).filter(Boolean);
  if (!q || opts.length < 2) return alert("⚠️ اكتب سؤال وخيارين على الأقل!");
  const activeKey = activeDMUser ? activeDMUser.key : null;
  const encQ = await encryptText(q, activeKey);
  const encOpts = await Promise.all(opts.map(o => encryptText(o, activeKey)));
  await addDoc(getActiveMsgsCol(), {
    text: encQ, poll: { question: encQ, options: encOpts, votes: {} }, reactions: {}, seenBy: {},
    expiresAt: roomSettings.ttlSeconds > 0 ? Date.now() + (roomSettings.ttlSeconds * 1000) : null,
    senderId: currentUser.id, senderName: currentUser.name, senderAvatar: currentUser.avatar, createdAt: serverTimestamp()
  });
  $("poll-modal").style.display = "none";
};

if ($("img-btn")) $("img-btn").onclick = () => $("img-input").click();
if ($("img-input")) $("img-input").onchange = (e) => {
  const file = e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      const maxW = 450, scale = maxW / img.width;
      c.width = img.width > maxW ? maxW : img.width;
      c.height = img.width > maxW ? img.height * scale : img.height;
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      sendMessage("", c.toDataURL("image/jpeg", 0.6), null, null);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
  e.target.value = "";
};

if ($("file-btn")) $("file-btn").onclick = () => $("file-input").click();
if ($("file-input")) $("file-input").onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 700 * 1024) { alert("⚠️ الحد الأقصى لحجم الملف هو 700 كيلوبايت."); e.target.value = ""; return; }
  const reader = new FileReader();
  reader.onload = () => {
    const sizeKB = Math.max(1, Math.round(file.size / 1024)) + " KB";
    sendMessage("", null, null, { name: file.name, size: sizeKB, dataUrl: reader.result });
  };
  reader.readAsDataURL(file);
  e.target.value = "";
};

let mediaRecorder = null, audioChunks = [];
if ($("mic-btn")) $("mic-btn").onclick = async () => {
  if (mediaRecorder?.state === "recording") { mediaRecorder.stop(); $("mic-btn").classList.remove("recording"); $("mic-btn").textContent = "🎤"; return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream); audioChunks = [];
    mediaRecorder.ondataavailable = e => audioChunks.push(e.data);
    mediaRecorder.onstop = () => {
      const r = new FileReader();
      r.onload = () => sendMessage("", null, r.result, null);
      r.readAsDataURL(new Blob(audioChunks, { type: "audio/webm" }));
      stream.getTracks().forEach(t => t.stop());
    };
    mediaRecorder.start(); $("mic-btn").classList.add("recording"); $("mic-btn").textContent = "⏹️";
  } catch { alert("اسمح بالمايكروفون!"); }
};

if ($("emoji-btn")) $("emoji-btn").onclick = () => $("emoji-picker").style.display = $("emoji-picker").style.display === "grid" ? "none" : "grid";
$("emoji-picker")?.querySelectorAll("span").forEach(sp => { sp.onclick = () => { msgInput.value += sp.textContent; $("emoji-picker").style.display = "none"; msgInput.focus(); }; });

async function sendMessage(text, image = null, audio = null, file = null) {
  if (!currentUser) return;
  const activeKey = activeDMUser ? activeDMUser.key : null;

  // حفظ التعديل على رسالة قائمة
  if (editingMsgId && text) {
    const targetId = editingMsgId;
    cancelComposerMode();
    updatePresence(false);
    const encNewText = await encryptText(text, activeKey);
    await updateDoc(getActiveMsgDoc(targetId), { text: encNewText, edited: true });
    return;
  }

  const encryptedText = text ? await encryptText(text, activeKey) : "";
  const encryptedReply = replyToData ? { name: replyToData.name, text: await encryptText(replyToData.text, activeKey) } : null;
  cancelComposerMode();
  updatePresence(false);

  await addDoc(getActiveMsgsCol(), {
    text: encryptedText, image, audio, file, replyTo: encryptedReply, reactions: {}, seenBy: {},
    expiresAt: roomSettings.ttlSeconds > 0 ? Date.now() + (roomSettings.ttlSeconds * 1000) : null,
    senderId: currentUser.id, senderName: currentUser.name, senderAvatar: currentUser.avatar, createdAt: serverTimestamp()
  });

  if (activeDMUser) {
    await setDoc(doc(db, "rooms", currentUser.roomCode, "users", activeDMUser.id), {
      [`dmPing.${currentUser.id}`]: Date.now()
    }, { merge: true });
  }
}

async function handleFormSubmit(e) {
  if (e) e.preventDefault();
  const text = msgInput.value.trim();
  if (!text) return;
  msgInput.value = "";
  msgInput.focus();
  await sendMessage(text);
}
if ($("send-msg-btn")) { $("send-msg-btn").addEventListener("pointerdown", e => e.preventDefault()); $("send-msg-btn").onclick = handleFormSubmit; }
if ($("chat-form")) $("chat-form").addEventListener("submit", handleFormSubmit);

let typingTimeout;
msgInput?.addEventListener("input", () => {
  updatePresence(true);
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => updatePresence(false), 3000);
});

// ==========================================
// 7. الرندر الجزئي السريع للرسائل والقائمة الجانبية
// ==========================================
async function buildMessageElement(id, m, activeKey = null) {
  const plainText = await decryptText(m.text, activeKey);

  if (m.isSystem) {
    const sysDiv = document.createElement("div");
    sysDiv.id = `msg_${id}`;
    sysDiv.className = "system-alert-msg";
    sysDiv.textContent = plainText;
    return sysDiv;
  }

  const plainReplyText = m.replyTo ? await decryptText(m.replyTo.text, activeKey) : "";
  const isMe = m.senderId === currentUser.id;
  const senderAvatar = userAvatarsMap[m.senderId] || m.senderAvatar || "👤";
  const seenEntries = m.seenBy ? Object.keys(m.seenBy).filter(uid => uid !== m.senderId) : [];
  const isSeen = seenEntries.length > 0;
  const ticksHTML = isMe ? `<span class="ticks ${isSeen ? "seen" : "sent"}">${isSeen ? "✓✓" : "✓"}</span>` : "";
  const editedHTML = m.edited ? `<span class="edited-tag">(معدّلة)</span>` : "";
  const ttlTagHTML = m.expiresAt ? `<span class="ttl-tag">⏳</span>` : "";
  const time = m.createdAt ? new Date(m.createdAt.toDate()).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : "الآن";

  const reactCounts = {};
  (m.reactions ? Object.values(m.reactions) : []).forEach(r => reactCounts[r] = (reactCounts[r] || 0) + 1);
  const reactHTML = Object.entries(reactCounts).map(([em, cnt]) => `<span class="react-badge">${em} ${cnt > 1 ? cnt : ""}</span>`).join("");

  let pollHTML = "";
  if (m.poll && Array.isArray(m.poll.options)) {
    const decQuestion = await decryptText(m.poll.question, activeKey);
    const decOptions = await Promise.all(m.poll.options.map(o => decryptText(o, activeKey)));
    const votesMap = m.poll.votes || {};
    const totalVotes = Object.keys(votesMap).length;
    const myVote = votesMap[currentUser.id];
    const optsMarkup = decOptions.map((optText, idx) => {
      const count = Object.values(votesMap).filter(v => v === idx).length;
      const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
      const isVoted = myVote === idx;
      return `<div class="poll-option ${isVoted ? "voted" : ""}" onclick="voteInPoll('${id}', ${idx})"><div class="poll-fill" style="width:${pct}%"></div><div class="poll-row"><span>${isVoted ? "✅ " : ""}${optText}</span><strong>${pct}% (${count})</strong></div></div>`;
    }).join("");
    pollHTML = `<div class="poll-box"><div class="poll-title">📊 ${decQuestion}</div>${optsMarkup}<div class="poll-footer">إجمالي الأصوات: ${totalVotes}</div></div>`;
  }

  let fileHTML = "";
  if (m.file && m.file.dataUrl) {
    fileHTML = `
      <a href="${m.file.dataUrl}" download="${m.file.name}" class="file-attachment" title="اضغط لتنزيل الملف">
        <span class="file-icon">📄</span>
        <div class="file-details">
          <span class="file-name">${m.file.name}</span>
          <span class="file-size">${m.file.size || ""} • تنزيل ⬇</span>
        </div>
      </a>`;
  }

  const safeText = (plainText || (m.file ? m.file.name : "")).replace(/'/g, "\\'").replace(/"/g, "&quot;");
  const safeName = (m.senderName || "").replace(/'/g, "\\'");

  const wrapper = document.createElement("div");
  wrapper.id = `msg_${id}`;
  wrapper.className = `msg-wrapper ${isMe ? "me" : "other"}`;
  wrapper.dataset.searchText = `${m.senderName || ""} ${plainText || ""} ${m.file?.name || ""}`;
  wrapper.innerHTML = `
    <div class="chat-msg-avatar">${renderAvatar(senderAvatar)}</div>
    <div class="msg-row">
      <div class="msg-bubble">
        ${!isMe ? `<div class="msg-sender">${m.senderName}</div>` : ""}
        ${m.replyTo ? `<div class="quoted-msg"><strong>${m.replyTo.name}</strong>${plainReplyText}</div>` : ""}
        ${pollHTML ? pollHTML : (plainText ? `<div class="msg-text">${plainText}</div>` : "")}
        ${m.image ? `<img src="${m.image}" class="msg-img" loading="lazy" onclick="window.open(this.src)">` : ""}
        ${fileHTML}
        ${m.audio ? `<audio controls src="${m.audio}" class="msg-audio"></audio>` : ""}
        ${reactHTML ? `<div class="reactions-bar">${reactHTML}</div>` : ""}
        <div class="msg-meta">${editedHTML}${ttlTagHTML}<span>${time}</span>${ticksHTML}</div>
      </div>
      <div class="msg-actions">
        <button type="button" class="act-btn" onclick="openReactMenu(event, '${id}')" title="رياكت">+😊</button>
        <button type="button" class="act-btn" onclick="setReply('${safeName}', '${safeText}')" title="رد">↩ رد</button>
        ${(isMe && plainText && !m.poll) ? `<button type="button" class="act-btn" onclick="startEditMsg('${id}')" title="تعديل">✏️</button>` : ""}
        ${!activeDMUser ? `<button type="button" class="act-btn" onclick="pinMessage('${id}')" title="تثبيت في الأعلى">📌</button>` : ""}
        ${(isMe || isRoomAdmin) ? `<button type="button" class="act-btn" onclick="deleteMsg('${id}')" title="حذف">🗑️</button>` : ""}
      </div>
    </div>`;
  return wrapper;
}

function subscribeToActiveMessages() {
  if (activeMessagesUnsub) {
    activeMessagesUnsub();
    activeMessagesUnsub = null;
  }

  msgContainer.innerHTML = "";
  messagesCache = {};
  unreadCount = 0;
  updateUnreadUI();

  const currentDM = activeDMUser;
  const activeKey = currentDM ? currentDM.key : null;
  let initialDone = false;

  activeMessagesUnsub = onSnapshot(query(getActiveMsgsCol(), orderBy("createdAt", "asc"), limitToLast(60)), async (snapshot) => {
    latestSnapshotDocs = snapshot.docs;
    const wasAtBottom = isNearBottom();
    $("header-msg-count").textContent = `${snapshot.size} رسالة`;
    if (!currentDM) $("sidebar-total-msgs").textContent = snapshot.size;

    for (const change of snapshot.docChanges()) {
      const docSnap = change.doc;
      const id = docSnap.id;
      const m = docSnap.data();

      if (change.type === "removed") {
        delete messagesCache[id];
        $(`msg_${id}`)?.remove();
        continue;
      }

      if (m.expiresAt && Date.now() >= m.expiresAt) continue;
      messagesCache[id] = m;

      const newEl = await buildMessageElement(id, m, activeKey);
      const existingEl = $(`msg_${id}`);

      if (change.type === "added") {
        if (existingEl) {
          existingEl.replaceWith(newEl);
        } else {
          msgContainer.appendChild(newEl);
          if (initialDone && m.senderId !== currentUser.id && !m.isSystem) {
            notifySound.play().catch(() => {});
            if (!wasAtBottom || document.hidden) {
              unreadCount++;
              updateUnreadUI();
            }
          }
        }
      } else if (change.type === "modified" && existingEl) {
        existingEl.replaceWith(newEl);
      }

      if (!m.isSystem && m.senderId !== currentUser.id && !m.seenBy?.[currentUser.id] && !document.hidden) {
        updateDoc(getActiveMsgDoc(id), { [`seenBy.${currentUser.id}`]: { name: currentUser.name, avatar: currentUser.avatar, at: Date.now() } }).catch(() => {});
      }
    }

    if (!initialDone || wasAtBottom) {
      msgContainer.scrollTop = msgContainer.scrollHeight;
      clearUnread();
    }
    initialDone = true;
  });
}

function renderUsersSidebar() {
  const list = $("online-users-list");
  if (!list) return;
  const now = Date.now();
  let activeCount = 0;
  let typingUsers = [];

  let html = `
    <button type="button" class="dm-switch-btn ${!activeDMUser ? "active" : ""}" onclick="switchToPublicRoom()">
      <span>🌐 الشات العام للغرفة</span>
      ${roomGeneralUnread > 0 ? `<span class="dm-unread-pill">${roomGeneralUnread}</span>` : ""}
    </button>
  `;

  Object.entries(roomUsersMap).forEach(([uid, u]) => {
    if ((now - (u.lastActive || 0)) < 35000 && !u.kicked) {
      activeCount++;
      if (!activeDMUser && u.isTyping && uid !== currentUser.id) typingUsers.push(u.name);

      const isMe = uid === currentUser.id;
      const isSelectedDM = activeDMUser?.id === uid;
      const unreadDM = dmUnreadCounts[uid] || 0;
      const kickHTML = (isRoomAdmin && !isMe) ? `<button type="button" class="kick-btn" onclick="event.stopPropagation(); kickMember('${uid}', '${u.name}')">طرد</button>` : "";
      const dmActionHTML = !isMe ? `<button type="button" class="dm-btn-mini" onclick="event.stopPropagation(); openPrivateChat('${uid}')">💬 خاص</button>` : "";

      html += `
        <div class="chat-item ${isSelectedDM ? "active-dm" : ""}" ${!isMe ? `onclick="openPrivateChat('${uid}')"` : ""}>
          <div class="avatar">${renderAvatar(u.avatar)}<div class="online-dot"></div></div>
          <div style="flex:1; min-width:0;">
            <div class="chat-name">${u.name} ${uid === roomSettings.adminId ? "👑" : ""} ${unreadDM > 0 ? `<span class="dm-unread-pill">${unreadDM}</span>` : ""}</div>
            <div class="chat-status">${u.isTyping ? "✍️ يكتب..." : (isMe ? "أنت" : "اضغط للشات الخاص")}</div>
          </div>
          <div style="display:flex; gap:4px; align-items:center;">
            ${dmActionHTML}
            ${kickHTML}
          </div>
        </div>`;
    }
  });

  list.innerHTML = html;

  const totalPendingDMs = Object.values(dmUnreadCounts).reduce((a, b) => a + b, 0);
  $("mob-online-badge").textContent = totalPendingDMs > 0 ? `${activeCount} (${totalPendingDMs}💬)` : activeCount;

  const sub = $("status-subtitle");
  if (activeDMUser) {
    const target = roomUsersMap[activeDMUser.id];
    const isTypingToMe = target?.dmTypingTo === currentUser.id;
    sub.textContent = isTypingToMe ? `✍️ ${activeDMUser.name} يكتب لك خاص...` : `🔒 تشفير خاص بينكما فقط`;
    sub.style.color = isTypingToMe ? "#d8b4fe" : "#38bdf8";
  } else {
    sub.textContent = typingUsers.length ? `✍️ ${typingUsers.join(" و ")} يكتب...` : `● ${activeCount} أونلاين`;
    sub.style.color = typingUsers.length ? "#38bdf8" : "#22c55e";
  }
}

let lastProcessedDmPings = {};

function startChatListeners() {
  onSnapshot(roomDoc(), (d) => {
    if (!d.exists()) return;
    const data = d.data();
    roomSettings = { isLocked: !!data.isLocked, copyProtection: !!data.copyProtection, ttlSeconds: Number(data.ttlSeconds || 0), adminId: data.adminId || "" };
    isRoomAdmin = roomSettings.adminId === currentUser.id;
    $("admin-panel").style.display = isRoomAdmin ? "block" : "none";
    $("toggle-lock-btn").textContent = roomSettings.isLocked ? "🔒 الغرفة مقفولة" : "🔓 الغرفة مفتوحة";
    $("toggle-shield-btn").textContent = roomSettings.copyProtection ? "🛡️ منع النسخ: مفعل" : "🛡️ منع النسخ: مغلق";
    $("ttl-select").value = String(roomSettings.ttlSeconds);
    document.body.classList.toggle("copy-protected", roomSettings.copyProtection);

    const banner = $("security-banner");
    const alerts = [];
    if (roomSettings.isLocked) alerts.push("🔒 الغرفة مقفولة");
    if (roomSettings.copyProtection) alerts.push("🛡️ منع النسخ مفعل");
    if (roomSettings.ttlSeconds > 0) alerts.push(`⏳ التدمير الذاتي (${roomSettings.ttlSeconds}ث)`);
    banner.style.display = alerts.length ? "block" : "none";
    banner.textContent = alerts.join("  |  ");
  });

  onSnapshot(roomFeatureDoc("pinned_msg"), async (d) => {
    const banner = $("pinned-banner");
    const contentEl = $("pinned-content");
    if (!banner || !contentEl || activeDMUser) return;
    if (d.exists() && d.data().msgId) {
      pinnedMsgId = d.data().msgId;
      const decText = await decryptText(d.data().preview);
      contentEl.textContent = `📌 ${decText}`;
      banner.style.display = "flex";
    } else {
      pinnedMsgId = null;
      banner.style.display = "none";
    }
  });

  onSnapshot(roomUsersCol(), (snap) => {
    roomUsersMap = {};
    snap.forEach(d => {
      const u = d.data();
      if (d.id === currentUser.id) {
        if (u.kicked) {
          alert("🚫 تم استبعادك من الغرفة.");
          localStorage.removeItem("pulse_rooms_user");
          window.location.href = window.location.pathname;
          return;
        }
        if (u.dmPing) {
          Object.entries(u.dmPing).forEach(([senderId, pingTs]) => {
            if (!lastProcessedDmPings[senderId]) {
              lastProcessedDmPings[senderId] = pingTs;
            } else if (pingTs > lastProcessedDmPings[senderId]) {
              lastProcessedDmPings[senderId] = pingTs;
              if (activeDMUser?.id !== senderId) {
                dmUnreadCounts[senderId] = (dmUnreadCounts[senderId] || 0) + 1;
                notifySound.play().catch(() => {});
                updateUnreadUI();
              }
            }
          });
        }
      }
      if (u.avatar) userAvatarsMap[d.id] = u.avatar;
      roomUsersMap[d.id] = u;
    });
    renderUsersSidebar();
  });

  subscribeToActiveMessages();
}

// ==========================================
// 8. تفعيل PWA وزرار تثبيت التطبيق (أندرويد / كمبيوتر / آيفون)
// ==========================================
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./firebase-messaging-sw.js").catch(() => {});
}

let deferredInstallPrompt = null;
const headerInstallBtn = $("install-app-btn");
const loginInstallBtn = $("login-install-btn");
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;

// إظهار الزر على آيفون إذا لم يكن التطبيق مثبتاً بالفعل
if (isIOS && !isStandalone) {
  if (headerInstallBtn) headerInstallBtn.style.display = "inline-flex";
  if (loginInstallBtn) loginInstallBtn.style.display = "block";
}

// التقاط حدث التثبيت الرسمي في Chrome / Edge / Android
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (headerInstallBtn) headerInstallBtn.style.display = "inline-flex";
  if (loginInstallBtn) loginInstallBtn.style.display = "block";
});

async function triggerAppInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === "accepted") {
      deferredInstallPrompt = null;
      if (headerInstallBtn) headerInstallBtn.style.display = "none";
      if (loginInstallBtn) loginInstallBtn.style.display = "none";
    }
  } else if (isIOS) {
    alert("📲 لتثبيت التطبيق على آيفون/آيباد:\n1. اضغط على أيقونة المشاركة (⍗) في أسفل المتصفح.\n2. اختر 'إضافة إلى الصفحة الرئيسية' (Add to Home Screen).");
  }
}

if (headerInstallBtn) headerInstallBtn.onclick = triggerAppInstall;
if (loginInstallBtn) loginInstallBtn.onclick = triggerAppInstall;

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  if (headerInstallBtn) headerInstallBtn.style.display = "none";
  if (loginInstallBtn) loginInstallBtn.style.display = "none";
});