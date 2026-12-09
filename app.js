import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getAnalytics } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-analytics.js";
import { getFirestore, collection, addDoc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, doc, onSnapshot, query, orderBy, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { getMessaging, getToken, onMessage } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging.js";

// ==========================================
// 1. الإعدادات الأساسية للمشروع (pulsechatrooms)
// ==========================================
const VAPID_PUBLIC_KEY = "";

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
const analytics = getAnalytics(app);
const db = getFirestore(app);
const notifySound = new Audio("https://assets.mixkit.co/active_storage/sfx/2354/2354-preview.mp3");

const $ = (id) => document.getElementById(id);

let userAvatarsMap = {};
let messagesCache = {};
let latestSnapshotDocs = [];
let currentUser = JSON.parse(localStorage.getItem("pulse_rooms_user"));
let chatStarted = false;

let isRoomAdmin = false;
let roomSettings = { isLocked: false, copyProtection: false, ttlSeconds: 0, adminId: "" };

const roomDoc = () => doc(db, "rooms", currentUser.roomCode);
const roomUsersCol = () => collection(db, "rooms", currentUser.roomCode, "users");
const roomUserDoc = (uid) => doc(db, "rooms", currentUser.roomCode, "users", uid);
const roomMsgsCol = () => collection(db, "rooms", currentUser.roomCode, "messages");
const roomMsgDoc = (mid) => doc(db, "rooms", currentUser.roomCode, "messages", mid);
const roomFeatureDoc = (feat) => doc(db, "rooms", currentUser.roomCode, "features", feat);
const getNtfyTopic = () => `https://ntfy.sh/pulserooms_${currentUser.roomCode.toLowerCase()}`;

const urlParams = new URLSearchParams(window.location.search);
const invitedRoom = urlParams.get("room");
if (invitedRoom && $("room-code-input")) {
  $("room-code-input").value = invitedRoom.toUpperCase();
}

if ($("gen-room-btn")) {
  $("gen-room-btn").onclick = () => {
    const randomCode = "RM-" + Math.random().toString(36).substring(2, 7).toUpperCase();
    $("room-code-input").value = randomCode;
  };
}

// ==========================================
// 2. التشفير التام المخصص لكل غرفة (AES-GCM 256)
// ==========================================
let cryptoKey = null;

async function deriveEncryptionKey(roomCode, passcode) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey("raw", enc.encode(`${roomCode}:${passcode}`), { name: "PBKDF2" }, false, ["deriveKey"]);
  cryptoKey = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: enc.encode(`RoomSalt_${roomCode}_2026`), iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function hashPasscode(roomCode, passcode) {
  const data = new TextEncoder().encode(`VERIFY_${roomCode}_${passcode}`);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, "0")).join("");
}

async function encryptText(plainText) {
  if (!plainText || !cryptoKey) return plainText;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, new TextEncoder().encode(plainText));
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(encrypted), iv.length);
  return "ENC:" + btoa(String.fromCharCode(...combined));
}

async function decryptText(cipherText) {
  if (!cipherText || !cipherText.startsWith("ENC:") || !cryptoKey) return cipherText;
  try {
    const raw = Uint8Array.from(atob(cipherText.slice(4)), c => c.charCodeAt(0));
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, cryptoKey, raw.slice(12));
    return new TextDecoder().decode(decrypted);
  } catch {
    return "🔒 [رسالة مشفرة]";
  }
}

// ==========================================
// 3. الإشعارات وتثبيت التطبيق (PWA & Push)
// ==========================================
let swRegistration = null;
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/firebase-messaging-sw.js")
    .then(reg => { swRegistration = reg; })
    .catch(() => {});
}

let deferredPrompt;
const installBtn = $("install-app-btn");
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  if (installBtn) installBtn.style.display = "inline-block";
});
if (installBtn) {
  installBtn.onclick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted") installBtn.style.display = "none";
    deferredPrompt = null;
  };
}

const notifBtn = $("notif-btn");
function updateNotifBtnUI() {
  if (notifBtn && "Notification" in window && Notification.permission === "granted") {
    notifBtn.classList.add("active-notif");
    notifBtn.textContent = "🔔 مفعل";
  }
}
updateNotifBtnUI();

async function registerFCMToken() {
  if (!currentUser || !VAPID_PUBLIC_KEY) return;
  try {
    const messaging = getMessaging(app);
    const token = await getToken(messaging, { vapidKey: VAPID_PUBLIC_KEY, serviceWorkerRegistration: swRegistration });
    if (token) await setDoc(roomUserDoc(currentUser.id), { fcmToken: token }, { merge: true });
    onMessage(messaging, (payload) => {
      if (document.hidden) triggerDesktopNotification(payload.notification?.title || "رسالة جديدة", payload.notification?.body || "");
    });
  } catch {}
}

if (notifBtn) {
  notifBtn.onclick = async () => {
    if (!("Notification" in window)) return alert("متصفحك لا يدعم الإشعارات");
    const perm = await Notification.requestPermission();
    updateNotifBtnUI();
    if (perm === "granted") {
      await registerFCMToken();
      new Notification("PulseChat Rooms", { body: "تم تفعيل الإشعارات بنجاح!" });
    }
  };
}

async function triggerDesktopNotification(sender, text) {
  if (!("Notification" in window) || Notification.permission !== "granted" || !document.hidden) return;
  const title = `[${currentUser.roomCode}] ${sender}`;
  const options = {
    body: text || "أرسل مرفقاً (صورة أو ريكورد)",
    icon: "https://cdn-icons-png.flaticon.com/512/134/134914.png",
    badge: "https://cdn-icons-png.flaticon.com/512/134/134914.png",
    vibrate: [200, 100, 200],
    tag: `pulserooms-${currentUser.roomCode}`,
    renotify: true
  };
  if (swRegistration?.showNotification) {
    await swRegistration.showNotification(title, options);
  } else {
    const n = new Notification(title, options);
    n.onclick = () => { window.focus(); n.close(); };
  }
}

// ==========================================
// 4. الأفاتار وضغط الصور
// ==========================================
function renderAvatar(av) {
  return av?.startsWith("data:image") ? `<img src="${av}">` : (av || "👤");
}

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
  if (upEl) {
    upEl.onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement("canvas");
          canvas.width = 120; canvas.height = 120;
          canvas.getContext("2d").drawImage(img, 0, 0, 120, 120);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.7);
          if (previewEl) previewEl.innerHTML = `<img src="${dataUrl}">`;
          onSelect(dataUrl);
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    };
  }
}

let selectedAvatar = "😎", avatarChanged = false;
setupAvatarSelector("#avatar-picker", "avatar-upload", $("avatar-preview"), (av) => {
  selectedAvatar = av;
  avatarChanged = true;
});

const avatarModal = $("avatar-modal");
const modalPreview = $("modal-avatar-preview");
let tempModalAvatar = "😎";
setupAvatarSelector("#modal-avatar-picker", "modal-avatar-upload", modalPreview, (av) => {
  tempModalAvatar = av;
});

function openAvatarEditor() {
  if (!currentUser || !avatarModal) return;
  tempModalAvatar = currentUser.avatar;
  if (modalPreview) modalPreview.innerHTML = renderAvatar(tempModalAvatar);
  avatarModal.style.display = "flex";
}
if ($("open-avatar-modal")) $("open-avatar-modal").onclick = openAvatarEditor;
if ($("header-my-avatar")) $("header-my-avatar").onclick = openAvatarEditor;
if ($("close-avatar-modal")) $("close-avatar-modal").onclick = () => avatarModal.style.display = "none";

if ($("save-avatar-btn")) {
  $("save-avatar-btn").onclick = async () => {
    if (!currentUser) return;
    currentUser.avatar = tempModalAvatar;
    localStorage.setItem("pulse_rooms_user", JSON.stringify(currentUser));
    userAvatarsMap[currentUser.id] = tempModalAvatar;
    refreshMyAvatarUI();
    await setDoc(roomUserDoc(currentUser.id), { avatar: tempModalAvatar }, { merge: true });
    avatarModal.style.display = "none";
  };
}

function refreshMyAvatarUI() {
  if (!currentUser) return;
  if ($("my-avatar")) $("my-avatar").innerHTML = `${renderAvatar(currentUser.avatar)}<div class="online-dot"></div>`;
  if ($("header-my-avatar")) $("header-my-avatar").innerHTML = renderAvatar(currentUser.avatar);
}

// ==========================================
// 5. إنشاء / دخول الغرفة وصلاحيات الأدمن والحماية
// ==========================================
let onlineCountText = "● متصل", typingUsers = [];

function updateHeaderStatus() {
  const sub = $("status-subtitle");
  if (!sub) return;
  if (typingUsers.length > 0) {
    sub.textContent = `✍️ ${typingUsers.join(" و ")} يكتب الآن...`;
    sub.style.color = "#38bdf8";
  } else {
    sub.textContent = onlineCountText;
    sub.style.color = "#22c55e";
  }
}

function updatePresence(isTyping = false) {
  if (!currentUser) return;
  setDoc(roomUserDoc(currentUser.id), {
    name: currentUser.name,
    avatar: currentUser.avatar,
    lastActive: Date.now(),
    isTyping
  }, { merge: true });
}

function copyInviteLink() {
  if (!currentUser) return;
  const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(currentUser.roomCode)}`;
  navigator.clipboard.writeText(inviteUrl).then(() => {
    alert(`✅ تم نسخ رابط الغرفة:\n${inviteUrl}\n\nابعته لأصحابك واديهم كلمة السر (${currentUser.roomPasscode}) عشان ينضموا فوراً!`);
  }).catch(() => {
    prompt("انسخ رابط الغرفة ده وابعته لأصحابك:", inviteUrl);
  });
}
if ($("share-room-btn")) $("share-room-btn").onclick = copyInviteLink;
if ($("copy-link-header-btn")) $("copy-link-header-btn").onclick = copyInviteLink;

async function sendSystemAlert(alertText) {
  if (!currentUser) return;
  const encrypted = await encryptText(alertText);
  await addDoc(roomMsgsCol(), {
    isSystem: true,
    text: encrypted,
    senderId: currentUser.id,
    senderName: currentUser.name,
    createdAt: serverTimestamp()
  });
}

if ($("toggle-lock-btn")) {
  $("toggle-lock-btn").onclick = async () => {
    if (!isRoomAdmin) return;
    const nextState = !roomSettings.isLocked;
    await updateDoc(roomDoc(), { isLocked: nextState });
    await sendSystemAlert(nextState ? "🔒 قام الأدمن بقفل الغرفة (ممنوع انضمام أعضاء جدد)" : "🔓 قام الأدمن بفتح الغرفة للانضمام");
  };
}

if ($("toggle-shield-btn")) {
  $("toggle-shield-btn").onclick = async () => {
    if (!isRoomAdmin) return;
    const nextState = !roomSettings.copyProtection;
    await updateDoc(roomDoc(), { copyProtection: nextState });
    await sendSystemAlert(nextState ? "🛡️ فعّل الأدمن وضع منع نسخ النصوص" : "🛡️ أوقف الأدمن وضع منع النسخ");
  };
}

if ($("ttl-select")) {
  $("ttl-select").onchange = async (e) => {
    if (!isRoomAdmin) return;
    const sec = Number(e.target.value);
    await updateDoc(roomDoc(), { ttlSeconds: sec });
    const label = e.target.options[e.target.selectedIndex].text;
    await sendSystemAlert(sec > 0 ? `⏳ فعّل الأدمن التدمير الذاتي للرسائل بعد (${label})` : "⏳ أوقف الأدمن التدمير الذاتي للرسائل");
  };
}

if ($("nuke-room-btn")) {
  $("nuke-room-btn").onclick = async () => {
    if (!isRoomAdmin) return;
    if (!confirm("⚠️ هل أنت متأكد من مسح جميع رسائل الغرفة نهائياً؟")) return;
    const snap = await getDocs(roomMsgsCol());
    const deletes = [];
    snap.forEach(d => deletes.push(deleteDoc(d.ref)));
    await Promise.all(deletes);
    await sendSystemAlert("💣 قام الأدمن بمسح سجل الغرفة بالكامل");
  };
}

window.kickMember = async (targetUserId, targetName) => {
  if (!isRoomAdmin || targetUserId === currentUser.id) return;
  if (!confirm(`طرد ${targetName} من الغرفة؟`)) return;
  await updateDoc(roomUserDoc(targetUserId), { kicked: true, lastActive: 0 });
  await sendSystemAlert(`🚫 قام الأدمن بطرد (${targetName}) من الغرفة`);
};

document.addEventListener("copy", (e) => {
  if (roomSettings.copyProtection) {
    e.preventDefault();
  }
});

document.addEventListener("contextmenu", (e) => {
  if (roomSettings.copyProtection && e.target.closest("#messages-container")) {
    e.preventDefault();
  }
});

setInterval(() => {
  if (!currentUser || !latestSnapshotDocs.length) return;
  const now = Date.now();
  latestSnapshotDocs.forEach(docSnap => {
    const m = docSnap.data();
    if (m.expiresAt && now >= m.expiresAt) {
      deleteDoc(roomMsgDoc(docSnap.id)).catch(() => {});
    }
  });
}, 2000);

async function initUserSession(user) {
  await deriveEncryptionKey(user.roomCode, user.roomPasscode);
  userAvatarsMap[user.id] = user.avatar;
  if ($("login-screen")) $("login-screen").style.display = "none";
  if ($("app-layout")) $("app-layout").style.display = "flex";
  if ($("my-name")) $("my-name").textContent = user.name;
  if ($("sidebar-room-code")) $("sidebar-room-code").textContent = user.roomCode;
  if ($("header-room-title")) $("header-room-title").textContent = user.roomCode;
  refreshMyAvatarUI();
  updatePresence(false);
  setInterval(() => updatePresence(false), 12000);
  if ("Notification" in window && Notification.permission === "granted") registerFCMToken();
  if (!chatStarted) {
    chatStarted = true;
    startChatListeners();
  }
  window.addEventListener("beforeunload", () => {
    setDoc(roomUserDoc(user.id), { lastActive: 0, isTyping: false }, { merge: true });
  });
}

if (currentUser?.roomCode && currentUser?.roomPasscode) {
  initUserSession(currentUser);
}

async function attemptLogin() {
  const name = $("username-input").value.trim();
  const roomCode = $("room-code-input").value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  const roomPass = $("passcode-input").value.trim();
  const errEl = $("login-error");
  const btn = $("join-btn");

  if (!name || !roomCode || !roomPass) {
    errEl.textContent = "⚠️ من فضلك اكتب اسمك وكود الغرفة وكلمة السر!";
    errEl.style.display = "block";
    return;
  }

  btn.disabled = true;
  btn.textContent = "جاري التحقق وتجهيز التشفير...";
  errEl.style.display = "none";

  try {
    const passHash = await hashPasscode(roomCode, roomPass);
    const rRef = doc(db, "rooms", roomCode);
    const rSnap = await getDoc(rRef);
    const accountId = "usr_" + encodeURIComponent(name.toLowerCase());

    if (rSnap.exists()) {
      const rData = rSnap.data();
      if (rData.passHash !== passHash) {
        errEl.textContent = "❌ كلمة سر الغرفة دي غير صحيحة!";
        errEl.style.display = "block";
        btn.disabled = false;
        btn.textContent = "دخول / إنشاء الغرفة 🔐";
        return;
      }
      const uCheck = await getDoc(doc(db, "rooms", roomCode, "users", accountId));
      const isExistingMember = uCheck.exists() && !uCheck.data().kicked;
      if (rData.isLocked && rData.adminId !== accountId && !isExistingMember) {
        errEl.textContent = "🔒 عذراً، هذه الغرفة مقفولة حالياً من قِبل الأدمن!";
        errEl.style.display = "block";
        btn.disabled = false;
        btn.textContent = "دخول / إنشاء الغرفة 🔐";
        return;
      }
    } else {
      await setDoc(rRef, {
        code: roomCode,
        passHash,
        adminId: accountId,
        createdBy: name,
        isLocked: false,
        copyProtection: false,
        ttlSeconds: 0,
        createdAt: serverTimestamp()
      });
    }

    const uRef = doc(db, "rooms", roomCode, "users", accountId);
    const uSnap = await getDoc(uRef);
    let finalAvatar = selectedAvatar;

    if (uSnap.exists() && !avatarChanged && uSnap.data().avatar) {
      finalAvatar = uSnap.data().avatar;
    }

    await setDoc(uRef, { name, avatar: finalAvatar, lastActive: Date.now(), isTyping: false, kicked: false }, { merge: true });

    currentUser = { id: accountId, name, avatar: finalAvatar, roomCode, roomPasscode: roomPass };
    localStorage.setItem("pulse_rooms_user", JSON.stringify(currentUser));
    await initUserSession(currentUser);
  } catch {
    errEl.textContent = "⚠️ حدث خطأ في الاتصال بقاعدة البيانات، تأكد من تفعيل Firestore Rules.";
    errEl.style.display = "block";
    btn.disabled = false;
    btn.textContent = "دخول / إنشاء الغرفة 🔐";
  }
}

if ($("join-btn")) $("join-btn").onclick = attemptLogin;
if ($("passcode-input")) $("passcode-input").addEventListener("keypress", (e) => { if (e.key === "Enter") attemptLogin(); });
if ($("logout-btn")) {
  $("logout-btn").onclick = async () => {
    if (currentUser) await setDoc(roomUserDoc(currentUser.id), { lastActive: 0, isTyping: false }, { merge: true });
    localStorage.removeItem("pulse_rooms_user");
    window.location.href = window.location.pathname;
  };
}

// ==========================================
// 6. القراءة، التمرير، والثيمات
// ==========================================
const seenModal = $("seen-modal");
if ($("close-seen-modal")) $("close-seen-modal").onclick = () => seenModal.style.display = "none";
if (seenModal) seenModal.onclick = (e) => { if (e.target === seenModal) seenModal.style.display = "none"; };

window.showSeenDetails = (msgId) => {
  const m = messagesCache[msgId];
  if (!m || !seenModal) return;
  const listEl = $("seen-list-content");
  const entries = Object.entries(m.seenBy || {}).filter(([uid]) => uid !== m.senderId);

  listEl.innerHTML = entries.length === 0
    ? `<p style="text-align:center; color:var(--text-muted); font-size:13px; padding:15px 0;">لم يشاهدها أحد بعد (تم الإرسال ✓)</p>`
    : entries.map(([, info]) => {
        const dt = new Date(info.at);
        const timeStr = dt.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        const dateStr = dt.toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' });
        return `
          <div class="seen-row">
            <div class="seen-user">
              <div class="avatar" style="width:32px; height:32px; font-size:15px;">${renderAvatar(info.avatar)}</div>
              <span>${info.name}</span>
            </div>
            <div class="seen-time">شافها ${timeStr} (${dateStr})</div>
          </div>`;
      }).join("");
  seenModal.style.display = "flex";
};

let markedAsSeenIds = new Set();
function markAllVisibleMessagesAsSeen() {
  if (!currentUser || document.hidden || !latestSnapshotDocs.length) return;
  latestSnapshotDocs.forEach(docSnap => {
    const m = docSnap.data(), id = docSnap.id;
    if (m.isSystem || m.senderId === currentUser.id || markedAsSeenIds.has(id)) return;
    if (m.seenBy?.[currentUser.id]) { markedAsSeenIds.add(id); return; }
    markedAsSeenIds.add(id);
    updateDoc(roomMsgDoc(id), {
      [`seenBy.${currentUser.id}`]: { name: currentUser.name, avatar: currentUser.avatar, at: Date.now() }
    }).catch(() => markedAsSeenIds.delete(id));
  });
}

setInterval(markAllVisibleMessagesAsSeen, 3000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) markAllVisibleMessagesAsSeen(); });

let unreadCount = 0;
const defaultTitle = "PulseChat Rooms — غرف مشفرة";
const unreadBadge = $("unread-badge");
const scrollBottomBtn = $("scroll-bottom-btn");
const msgContainer = $("messages-container");

function updateUnreadUI() {
  document.title = unreadCount > 0 ? `(${unreadCount}) 💬 رسالة جديدة!` : defaultTitle;
  if ($("sidebar-unread-msgs")) $("sidebar-unread-msgs").textContent = unreadCount;
  if (unreadBadge) {
    unreadBadge.style.display = unreadCount > 0 ? "flex" : "none";
    unreadBadge.textContent = unreadCount;
  }
  if (unreadCount > 0 && scrollBottomBtn) scrollBottomBtn.style.display = "flex";
}

function markAllAsRead() {
  if (unreadCount > 0) { unreadCount = 0; updateUnreadUI(); }
  markAllVisibleMessagesAsSeen();
}

window.addEventListener("focus", markAllAsRead);
function isNearBottom() {
  if (!msgContainer) return true;
  return msgContainer.scrollHeight - msgContainer.scrollTop - msgContainer.clientHeight < 120;
}

if (msgContainer) {
  msgContainer.addEventListener("scroll", () => {
    if (isNearBottom()) {
      if (scrollBottomBtn) scrollBottomBtn.style.display = "none";
      if (!document.hidden) markAllAsRead();
    } else if (scrollBottomBtn) {
      scrollBottomBtn.style.display = "flex";
    }
  });
}

if (scrollBottomBtn) {
  scrollBottomBtn.onclick = () => {
    msgContainer.scrollTop = msgContainer.scrollHeight;
    markAllAsRead();
  };
}

const sidebar = $("sidebar"), overlay = $("sidebar-overlay");
if ($("open-sidebar")) $("open-sidebar").onclick = () => { sidebar.classList.add("open"); overlay.classList.add("open"); };
if ($("close-sidebar") && overlay) {
  $("close-sidebar").onclick = overlay.onclick = () => { sidebar.classList.remove("open"); overlay.classList.remove("open"); };
}

const themes = ["default", "whatsapp", "cyber"];
let currentTheme = 0;
if ($("theme-toggle")) {
  $("theme-toggle").onclick = () => {
    currentTheme = (currentTheme + 1) % themes.length;
    document.body.setAttribute("data-theme", themes[currentTheme]);
  };
}

// ==========================================
// 7. التصويت السريع، لعبة XO، ومشاركة الشاشة
// ==========================================
const pollModal = $("poll-modal");
if ($("poll-btn") && pollModal) {
  $("poll-btn").onclick = () => {
    ["poll-question-input", "poll-opt-1", "poll-opt-2", "poll-opt-3", "poll-opt-4"].forEach(id => {
      if ($(id)) $(id).value = "";
    });
    pollModal.style.display = "flex";
  };
}
if ($("close-poll-btn") && pollModal) $("close-poll-btn").onclick = () => pollModal.style.display = "none";

if ($("send-poll-btn")) {
  $("send-poll-btn").onclick = async () => {
    const qText = $("poll-question-input").value.trim();
    const rawOpts = [
      $("poll-opt-1").value.trim(),
      $("poll-opt-2").value.trim(),
      $("poll-opt-3").value.trim(),
      $("poll-opt-4").value.trim()
    ].filter(Boolean);

    if (!qText || rawOpts.length < 2) {
      return alert("⚠️ اكتب سؤال التصويت وخيارين على الأقل!");
    }

    const encQuestion = await encryptText(qText);
    const encOptions = await Promise.all(rawOpts.map(opt => encryptText(opt)));
    const expiresAt = roomSettings.ttlSeconds > 0 ? Date.now() + (roomSettings.ttlSeconds * 1000) : null;

    await addDoc(roomMsgsCol(), {
      text: encQuestion,
      poll: {
        question: encQuestion,
        options: encOptions,
        votes: {}
      },
      reactions: {},
      seenBy: {},
      expiresAt,
      senderId: currentUser.id,
      senderName: currentUser.name,
      senderAvatar: currentUser.avatar,
      createdAt: serverTimestamp()
    });

    pollModal.style.display = "none";
  };
}

window.voteInPoll = async (msgId, optionIndex) => {
  if (!currentUser) return;
  await updateDoc(roomMsgDoc(msgId), {
    [`poll.votes.${currentUser.id}`]: optionIndex
  });
};

// لعبة XO لايف
const gameModal = $("game-modal");
let xoState = { board: Array(9).fill(""), turn: "X", playerX: null, playerO: null, winner: null };

if ($("game-btn") && gameModal) $("game-btn").onclick = () => gameModal.style.display = "flex";
if ($("close-game-btn") && gameModal) $("close-game-btn").onclick = () => gameModal.style.display = "none";

function checkXOWinner(b) {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (const [a, c, d] of lines) {
    if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a];
  }
  return b.includes("") ? null : "DRAW";
}

window.playXOCell = async (idx) => {
  if (!currentUser || xoState.winner || xoState.board[idx]) return;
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
  const nextTurn = turn === "X" ? "O" : "X";

  await setDoc(roomFeatureDoc("xo_game"), {
    board: newBoard,
    turn: nextTurn,
    playerX,
    playerO,
    winner
  });

  if (winner) {
    const winMsg = winner === "DRAW"
      ? "🤝 انتهت لعبة XO بالتعادل!"
      : `🏆 فاز (${winner === "X" ? playerX.name : playerO.name}) في لعبة XO!`;
    await sendSystemAlert(winMsg);
  }
};

if ($("xo-reset-btn")) {
  $("xo-reset-btn").onclick = async () => {
    await setDoc(roomFeatureDoc("xo_game"), {
      board: Array(9).fill(""),
      turn: "X",
      playerX: null,
      playerO: null,
      winner: null
    });
  };
}

function renderXOBoard() {
  const boardEl = $("xo-board");
  const statusEl = $("xo-status");
  const playersEl = $("xo-players-info");
  if (!boardEl || !statusEl || !playersEl) return;

  const pX = xoState.playerX ? xoState.playerX.name : "متاح (اضغط للعب)";
  const pO = xoState.playerO ? xoState.playerO.name : "متاح (اضغط للعب)";
  playersEl.textContent = `❌ ${pX}   VS   ⭕ ${pO}`;

  if (xoState.winner === "DRAW") {
    statusEl.textContent = "🤝 تعادل!";
    statusEl.style.color = "#fbbf24";
  } else if (xoState.winner) {
    const wName = xoState.winner === "X" ? xoState.playerX?.name : xoState.playerO?.name;
    statusEl.textContent = `🏆 الفائز: ${wName} (${xoState.winner})`;
    statusEl.style.color = "#22c55e";
  } else {
    statusEl.textContent = `دور اللعب: ${xoState.turn === "X" ? "❌ (X)" : "⭕ (O)"}`;
    statusEl.style.color = "#38bdf8";
  }

  boardEl.innerHTML = xoState.board.map((cell, idx) => `
    <button type="button" class="xo-cell ${cell.toLowerCase()}" onclick="playXOCell(${idx})">${cell}</button>
  `).join("");
}

// الستريك، المناسبات، السبورة، الأغاني، والتأثيرات
function calculateStreak(docs) {
  const daysSet = new Set();
  docs.forEach(d => {
    const ts = d.data().createdAt;
    if (ts && !d.data().isSystem) {
      const dt = ts.toDate();
      daysSet.add(`${dt.getFullYear()}-${dt.getMonth() + 1}-${dt.getDate()}`);
    }
  });
  let streak = 0;
  const cursor = new Date();
  while (true) {
    const key = `${cursor.getFullYear()}-${cursor.getMonth() + 1}-${cursor.getDate()}`;
    if (daysSet.has(key)) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    } else if (streak === 0) {
      cursor.setDate(cursor.getDate() - 1);
      const yKey = `${cursor.getFullYear()}-${cursor.getMonth() + 1}-${cursor.getDate()}`;
      if (!daysSet.has(yKey)) break;
    } else {
      break;
    }
  }
  if ($("streak-days")) $("streak-days").textContent = `${streak} يوم`;
}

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

    const updatedEvents = [
      ...currentEventsList,
      { id: "ev_" + Date.now(), title, targetDate: dateStr, isRecurring }
    ];
    await setDoc(roomFeatureDoc("countdown"), { events: updatedEvents });
    countdownModal.style.display = "none";
  };
}

window.deleteEvent = async (eventId) => {
  if (!confirm("حذف المناسبة دي؟")) return;
  const updatedEvents = currentEventsList.filter(ev => ev.id !== eventId);
  await setDoc(roomFeatureDoc("countdown"), { events: updatedEvents });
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
    const sortWeight = diff >= 0 ? diff : 100000 + Math.abs(diff);
    return { ...ev, diff, yearsPassed, sortWeight };
  });

  processed.sort((a, b) => a.sortWeight - b.sortWeight);

  listEl.innerHTML = processed.map(ev => {
    const yearBadge = (ev.isRecurring && ev.yearsPassed > 0) ? ` 🎂 (${ev.yearsPassed})` : "";
    let statusText = ev.diff > 0 ? `باقي ${ev.diff} يوم (${ev.targetDate})` : (ev.diff === 0 ? `النهاردة! 🎉${yearBadge}` : `عدّت من ${Math.abs(ev.diff)} يوم ✓`);

    return `
      <div class="event-item">
        <div class="event-info">
          <span class="event-title">📌 ${ev.title}${yearBadge}</span>
          <span class="event-days">${statusText}</span>
        </div>
        <button type="button" class="del-event-btn" onclick="deleteEvent('${ev.id}')" title="حذف المناسبة">✕</button>
      </div>`;
  }).join("");
}

function triggerScreenEffect(text) {
  if (!text) return;
  let emoji = null;
  if (text.includes("❤️") || text.includes("بحبك")) emoji = "❤️";
  else if (text.includes("🎉") || text.includes("مبروك")) emoji = "🎉";
  else if (text.includes("🔥") || text.includes("عاش")) emoji = "🔥";
  else if (text.includes("😂")) emoji = "😂";
  if (!emoji) return;

  const layer = $("fx-layer");
  if (!layer) return;
  for (let i = 0; i < 18; i++) {
    const el = document.createElement("span");
    el.className = "fx-particle";
    el.textContent = emoji;
    el.style.left = Math.random() * 94 + "vw";
    el.style.animationDelay = (Math.random() * 0.6) + "s";
    el.style.fontSize = (22 + Math.random() * 16) + "px";
    layer.appendChild(el);
    setTimeout(() => el.remove(), 3300);
  }
}

// السبورة المشتركة
const boardModal = $("board-modal");
const canvas = $("shared-canvas");
const ctx = canvas ? canvas.getContext("2d") : null;
if (ctx) {
  ctx.lineCap = "round";
  ctx.lineWidth = 3;
}

let isDrawing = false, lastX = 0, lastY = 0, strokePoints = [];
if ($("board-btn") && boardModal) $("board-btn").onclick = () => boardModal.style.display = "flex";
if ($("close-board-btn") && boardModal) $("close-board-btn").onclick = () => boardModal.style.display = "none";

function getCanvasPos(e) {
  const rect = canvas.getBoundingClientRect();
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  const clientY = e.touches ? e.touches[0].clientY : e.clientY;
  return {
    x: ((clientX - rect.left) / rect.width) * canvas.width,
    y: ((clientY - rect.top) / rect.height) * canvas.height
  };
}

function startDraw(e) {
  isDrawing = true;
  const pos = getCanvasPos(e);
  lastX = pos.x; lastY = pos.y;
  strokePoints = [pos];
}

function moveDraw(e) {
  if (!isDrawing || !ctx) return;
  e.preventDefault();
  const pos = getCanvasPos(e);
  ctx.strokeStyle = $("board-color").value;
  ctx.beginPath();
  ctx.moveTo(lastX, lastY);
  ctx.lineTo(pos.x, pos.y);
  ctx.stroke();
  lastX = pos.x; lastY = pos.y;
  strokePoints.push(pos);
}

async function endDraw() {
  if (!isDrawing) return;
  isDrawing = false;
  if (strokePoints.length > 1) {
    await setDoc(roomFeatureDoc("whiteboard"), {
      color: $("board-color").value,
      points: strokePoints,
      ts: Date.now()
    });
  }
  strokePoints = [];
}

if (canvas) {
  canvas.addEventListener("mousedown", startDraw);
  canvas.addEventListener("mousemove", moveDraw);
  window.addEventListener("mouseup", endDraw);
  canvas.addEventListener("touchstart", startDraw, { passive: false });
  canvas.addEventListener("touchmove", moveDraw, { passive: false });
  canvas.addEventListener("touchend", endDraw);
}

if ($("board-clear-btn") && ctx) {
  $("board-clear-btn").onclick = async () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    await setDoc(roomFeatureDoc("whiteboard"), { clearTs: Date.now() });
  };
}

if ($("music-btn")) {
  $("music-btn").onclick = async () => {
    const url = prompt("حط رابط أغنية أو بودكاست من Spotify أو SoundCloud:");
    if (!url) return;
    let embedUrl = null;
    if (url.includes("open.spotify.com")) {
      embedUrl = url.replace("open.spotify.com/", "open.spotify.com/embed/").split("?")[0];
    } else if (url.includes("soundcloud.com")) {
      embedUrl = `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}&color=%235288c1&auto_play=true`;
    }
    if (!embedUrl) return alert("الرابط لازم يكون من Spotify أو SoundCloud!");
    await setDoc(roomFeatureDoc("shared_music"), { embedUrl });
  };
}
if ($("music-close")) $("music-close").onclick = () => setDoc(roomFeatureDoc("shared_music"), { embedUrl: null });

// نظام المكالمات ومشاركة الشاشة (WebRTC + Screen Share)
const rtcConfig = {
  iceServers: [{ urls: ["stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302"] }]
};

let peerConnection = null, localStream = null, remoteStream = null, screenStream = null, callTimerInterval = null, callSeconds = 0;
const callModal = $("call-modal");
const callStatusText = $("call-status-text");
const callTimerEl = $("call-timer");
const localVideo = $("local-video");
const remoteVideo = $("remote-video");
const acceptCallBtn = $("accept-call-btn");
const shareScreenBtn = $("share-screen-btn");

function startCallTimer() {
  clearInterval(callTimerInterval);
  callSeconds = 0;
  callTimerInterval = setInterval(() => {
    callSeconds++;
    const m = String(Math.floor(callSeconds / 60)).padStart(2, "0");
    const s = String(callSeconds % 60).padStart(2, "0");
    if (callTimerEl) callTimerEl.textContent = `${m}:${s}`;
  }, 1000);
}

async function setupMedia(withVideo) {
  localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: withVideo });
  remoteStream = new MediaStream();
  localVideo.srcObject = localStream;
  remoteVideo.srcObject = remoteStream;
  $("video-grid").style.display = withVideo ? "block" : "none";
  $("toggle-cam-btn").style.display = withVideo ? "flex" : "none";
}

function createPeerConnection(callDocRef, candidatesColName) {
  peerConnection = new RTCPeerConnection(rtcConfig);
  localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));
  peerConnection.ontrack = (event) => event.streams[0].getTracks().forEach(track => remoteStream.addTrack(track));
  peerConnection.onicecandidate = (event) => {
    if (event.candidate) addDoc(collection(callDocRef, candidatesColName), event.candidate.toJSON());
  };
}

async function clearCallSubcollections(callDocRef) {
  for (const sub of ["callerCandidates", "calleeCandidates"]) {
    const snap = await getDocs(collection(callDocRef, sub));
    snap.forEach(d => deleteDoc(d.ref));
  }
}

async function startOutgoingCall(withVideo) {
  try {
    await setupMedia(withVideo);
    const callDocRef = roomFeatureDoc("active_call");
    await clearCallSubcollections(callDocRef);

    createPeerConnection(callDocRef, "callerCandidates");
    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);

    await setDoc(callDocRef, {
      status: "ringing",
      withVideo,
      callerId: currentUser.id,
      callerName: currentUser.name,
      offer: { type: offer.type, sdp: offer.sdp }
    });

    callStatusText.textContent = `📡 جاري الرن (${withVideo ? "فيديو" : "صوت"})...`;
    acceptCallBtn.style.display = "none";
    callModal.style.display = "flex";

    onSnapshot(collection(callDocRef, "calleeCandidates"), (snap) => {
      snap.docChanges().forEach(change => {
        if (change.type === "added" && peerConnection) {
          peerConnection.addIceCandidate(new RTCIceCandidate(change.doc.data())).catch(() => {});
        }
      });
    });

    fetch(getNtfyTopic(), {
      method: "POST",
      body: `${currentUser.name} بيرن عليك مكالمة ${withVideo ? "فيديو 📹" : "صوتية 📞"}`,
      headers: { "Title": `[${currentUser.roomCode}] مكالمة واردة`, "Priority": "urgent", "Click": window.location.origin }
    }).catch(() => {});
  } catch {
    alert("⚠️ تأكد من السماح للمتصفح بالمايكروفون والكاميرا!");
    endCallCleanup(false);
  }
}

async function answerIncomingCall(callData) {
  try {
    await setupMedia(callData.withVideo);
    const callDocRef = roomFeatureDoc("active_call");
    createPeerConnection(callDocRef, "calleeCandidates");

    await peerConnection.setRemoteDescription(new RTCSessionDescription(callData.offer));
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);

    await updateDoc(callDocRef, { status: "connected", answer: { type: answer.type, sdp: answer.sdp } });

    acceptCallBtn.style.display = "none";
    callStatusText.textContent = "🟢 متصل الآن";
    startCallTimer();

    onSnapshot(collection(callDocRef, "callerCandidates"), (snap) => {
      snap.docChanges().forEach(change => {
        if (change.type === "added" && peerConnection) {
          peerConnection.addIceCandidate(new RTCIceCandidate(change.doc.data())).catch(() => {});
        }
      });
    });
  } catch {
    alert("⚠️ تعذر الرد على المكالمة، تأكد من صلاحيات المايك/الكاميرا!");
    endCallCleanup(true);
  }
}

async function stopScreenShare() {
  if (!screenStream) return;
  screenStream.getTracks().forEach(t => t.stop());
  screenStream = null;
  if (shareScreenBtn) shareScreenBtn.classList.remove("sharing");
  if (localStream && peerConnection) {
    const camTrack = localStream.getVideoTracks()[0];
    const sender = peerConnection.getSenders().find(s => s.track?.kind === "video");
    if (sender && camTrack) await sender.replaceTrack(camTrack);
    localVideo.srcObject = localStream;
  }
}

if (shareScreenBtn) {
  shareScreenBtn.onclick = async () => {
    if (!peerConnection) return;
    if (screenStream) {
      await stopScreenShare();
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      return alert("⚠️ متصفح هذا الجهاز لا يدعم مشاركة الشاشة.");
    }
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = screenStream.getVideoTracks()[0];
      $("video-grid").style.display = "block";
      localVideo.srcObject = screenStream;
      shareScreenBtn.classList.add("sharing");

      const sender = peerConnection.getSenders().find(s => s.track?.kind === "video");
      if (sender) {
        await sender.replaceTrack(screenTrack);
      } else {
        peerConnection.addTrack(screenTrack, screenStream);
      }

      screenTrack.onended = () => stopScreenShare();
    } catch {}
  };
}

async function endCallCleanup(updateDb = true) {
  clearInterval(callTimerInterval);
  if (callTimerEl) callTimerEl.textContent = "00:00";
  if (screenStream) { screenStream.getTracks().forEach(t => t.stop()); screenStream = null; }
  if (shareScreenBtn) shareScreenBtn.classList.remove("sharing");
  if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
  if (peerConnection) { peerConnection.close(); peerConnection = null; }
  if (callModal) callModal.style.display = "none";
  if (updateDb) await setDoc(roomFeatureDoc("active_call"), { status: "ended" });
}

if ($("voice-call-btn")) $("voice-call-btn").onclick = () => startOutgoingCall(false);
if ($("video-call-btn")) $("video-call-btn").onclick = () => startOutgoingCall(true);
if ($("hangup-call-btn")) $("hangup-call-btn").onclick = () => endCallCleanup(true);

if ($("toggle-mic-btn")) {
  $("toggle-mic-btn").onclick = (e) => {
    if (!localStream) return;
    const track = localStream.getAudioTracks()[0];
    if (track) { track.enabled = !track.enabled; e.target.classList.toggle("muted", !track.enabled); e.target.textContent = track.enabled ? "🎤" : "🔇"; }
  };
}
if ($("toggle-cam-btn")) {
  $("toggle-cam-btn").onclick = (e) => {
    if (!localStream) return;
    const track = localStream.getVideoTracks()[0];
    if (track) { track.enabled = !track.enabled; e.target.classList.toggle("muted", !track.enabled); e.target.textContent = track.enabled ? "📷" : "🚫"; }
  };
}

// ==========================================
// 8. إرسال الرسائل، الوسائط، وثبات الكيبورد
// ==========================================
let typingTimeout;
const msgInput = $("msg-input");
if (msgInput) {
  msgInput.addEventListener("input", () => {
    updatePresence(true);
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => updatePresence(false), 2500);
  });
}

if ($("yt-btn")) {
  $("yt-btn").onclick = async () => {
    const url = prompt("حط رابط فيديو يوتيوب عشان يشتغل في الغرفة:");
    if (!url) return;
    const match = url.match(/(?:v=|youtu\.be\/|embed\/)([a-zA-Z0-9_-]{11})/);
    if (!match) return alert("رابط يوتيوب غير صحيح!");
    await setDoc(roomFeatureDoc("shared_video"), { videoId: match[1], by: currentUser.name });
  };
}
if ($("yt-close")) $("yt-close").onclick = () => setDoc(roomFeatureDoc("shared_video"), { videoId: null });

let replyToData = null;
const replyPreview = $("reply-preview");
window.setReply = (name, text) => {
  replyToData = { name, text: text || "مرفق (صورة/صوت)" };
  $("reply-to-name").textContent = `الرد على ${replyToData.name}`;
  $("reply-to-text").textContent = replyToData.text;
  replyPreview.style.display = "flex";
  msgInput.focus();
};
if ($("cancel-reply")) $("cancel-reply").onclick = () => { replyToData = null; replyPreview.style.display = "none"; };

let activeReactMsgId = null;
const reactPopup = $("react-popup");
window.openReactMenu = (e, msgId) => {
  e.stopPropagation();
  activeReactMsgId = msgId;
  reactPopup.style.display = "flex";
  reactPopup.style.top = Math.max(10, e.clientY - 45) + "px";
  reactPopup.style.left = Math.min(window.innerWidth - 220, Math.max(10, e.clientX - 100)) + "px";
};
document.addEventListener("click", () => { if (reactPopup) reactPopup.style.display = "none"; });

if (reactPopup) {
  reactPopup.querySelectorAll("span").forEach(sp => {
    sp.onclick = async () => {
      if (activeReactMsgId && currentUser) {
        await updateDoc(roomMsgDoc(activeReactMsgId), { [`reactions.${currentUser.id}`]: sp.textContent });
      }
    };
  });
}

window.deleteMsg = async (msgId) => {
  if (confirm("مسح الرسالة من عند الجميع؟")) await deleteDoc(roomMsgDoc(msgId));
};

let mediaRecorder = null, audioChunks = [];
const micBtn = $("mic-btn");
if (micBtn) {
  micBtn.onclick = async () => {
    if (mediaRecorder?.state === "recording") {
      mediaRecorder.stop();
      micBtn.classList.remove("recording");
      micBtn.textContent = "🎤";
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaRecorder = new MediaRecorder(stream);
      audioChunks = [];
      mediaRecorder.ondataavailable = e => audioChunks.push(e.data);
      mediaRecorder.onstop = () => {
        const reader = new FileReader();
        reader.onload = () => sendMessage("", null, reader.result);
        reader.readAsDataURL(new Blob(audioChunks, { type: "audio/webm" }));
        stream.getTracks().forEach(t => t.stop());
      };
      mediaRecorder.start();
      micBtn.classList.add("recording");
      micBtn.textContent = "⏹️";
    } catch {
      alert("اسمح للمتصفح باستخدام المايكروفون لتسجيل ريكورد!");
    }
  };
}

const emojiPicker = $("emoji-picker");
if ($("emoji-btn") && emojiPicker) {
  $("emoji-btn").onclick = () => {
    emojiPicker.style.display = emojiPicker.style.display === "grid" ? "none" : "grid";
  };
  emojiPicker.querySelectorAll("span").forEach(sp => {
    sp.onclick = () => { msgInput.value += sp.textContent; emojiPicker.style.display = "none"; msgInput.focus(); };
  });
}

if ($("img-btn") && $("img-input")) {
  $("img-btn").onclick = () => $("img-input").click();
  $("img-input").onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const maxW = 550, scale = maxW / img.width;
        canvas.width = img.width > maxW ? maxW : img.width;
        canvas.height = img.width > maxW ? img.height * scale : img.height;
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        sendMessage("", canvas.toDataURL("image/jpeg", 0.7), null);
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  };
}

async function sendMessage(text, image = null, audio = null) {
  if (!currentUser) return;
  if (text) triggerScreenEffect(text);
  const encryptedText = text ? await encryptText(text) : "";
  const encryptedReply = replyToData ? { name: replyToData.name, text: await encryptText(replyToData.text) } : null;
  const expiresAt = roomSettings.ttlSeconds > 0 ? Date.now() + (roomSettings.ttlSeconds * 1000) : null;

  const payload = {
    text: encryptedText,
    image,
    audio,
    replyTo: encryptedReply,
    reactions: {},
    seenBy: {},
    expiresAt,
    senderId: currentUser.id,
    senderName: currentUser.name,
    senderAvatar: currentUser.avatar,
    createdAt: serverTimestamp()
  };
  replyToData = null;
  if (replyPreview) replyPreview.style.display = "none";
  updatePresence(false);
  await addDoc(roomMsgsCol(), payload);

  fetch(getNtfyTopic(), {
    method: "POST",
    body: text ? "أرسل رسالة مشفرة 🔐" : "أرسل صورة أو ريكورد 📎",
    headers: { "Title": `[${currentUser.roomCode}] ${currentUser.name}`, "Priority": "high", "Click": window.location.origin }
  }).catch(() => {});
}

async function handleFormSubmit(e) {
  if (e) e.preventDefault();
  if (!msgInput) return;
  const text = msgInput.value.trim();
  if (!text) return;
  msgInput.value = "";
  msgInput.focus();
  await sendMessage(text);
}

const chatForm = $("chat-form");
const sendMsgBtn = $("send-msg-btn");
if (sendMsgBtn) {
  sendMsgBtn.addEventListener("pointerdown", (e) => e.preventDefault());
  sendMsgBtn.onclick = handleFormSubmit;
}
if (chatForm) {
  chatForm.addEventListener("submit", handleFormSubmit);
}

// ==========================================
// 9. الاستماع المباشر لعناصر الغرفة، التصويت، والألعاب
// ==========================================
function startChatListeners() {
  onSnapshot(roomDoc(), (d) => {
    if (!d.exists()) return;
    const data = d.data();
    roomSettings = {
      isLocked: !!data.isLocked,
      copyProtection: !!data.copyProtection,
      ttlSeconds: Number(data.ttlSeconds || 0),
      adminId: data.adminId || ""
    };

    isRoomAdmin = roomSettings.adminId === currentUser.id;
    if ($("admin-panel")) $("admin-panel").style.display = isRoomAdmin ? "block" : "none";

    const lockBtn = $("toggle-lock-btn");
    if (lockBtn) {
      lockBtn.textContent = roomSettings.isLocked ? "🔒 الغرفة مقفولة" : "🔓 الغرفة مفتوحة";
      lockBtn.classList.toggle("active", roomSettings.isLocked);
    }

    const shieldBtn = $("toggle-shield-btn");
    if (shieldBtn) {
      shieldBtn.textContent = roomSettings.copyProtection ? "🛡️ منع النسخ: مفعل" : "🛡️ منع النسخ: مغلق";
      shieldBtn.classList.toggle("active", roomSettings.copyProtection);
    }

    if ($("ttl-select")) $("ttl-select").value = String(roomSettings.ttlSeconds);
    if ($("lock-indicator")) $("lock-indicator").textContent = roomSettings.isLocked ? "🔒" : "";
    document.body.classList.toggle("copy-protected", roomSettings.copyProtection);

    const banner = $("security-banner");
    if (banner) {
      const alerts = [];
      if (roomSettings.isLocked) alerts.push("🔒 الغرفة مقفولة أمام الأعضاء الجدد");
      if (roomSettings.copyProtection) alerts.push("🛡️ منع نسخ النصوص مفعل");
      if (roomSettings.ttlSeconds > 0) alerts.push(`⏳ التدمير الذاتي مفعل (${roomSettings.ttlSeconds} ثانية)`);

      if (alerts.length > 0) {
        banner.style.display = "block";
        banner.textContent = alerts.join("  |  ");
      } else {
        banner.style.display = "none";
      }
    }
  });

  onSnapshot(roomFeatureDoc("xo_game"), (d) => {
    if (d.exists()) {
      const data = d.data();
      xoState = {
        board: data.board || Array(9).fill(""),
        turn: data.turn || "X",
        playerX: data.playerX || null,
        playerO: data.playerO || null,
        winner: data.winner || null
      };
    }
    renderXOBoard();
  });

  onSnapshot(roomUsersCol(), (snap) => {
    const list = $("online-users-list");
    if (!list) return;
    list.innerHTML = "";
    let activeCount = 0;
    typingUsers = [];
    const now = Date.now();

    snap.forEach(d => {
      const u = d.data();
      if (d.id === currentUser.id && u.kicked) {
        alert("🚫 تم استبعادك من الغرفة بواسطة الأدمن.");
        localStorage.removeItem("pulse_rooms_user");
        window.location.href = window.location.pathname;
        return;
      }

      if (u.avatar) userAvatarsMap[d.id] = u.avatar;
      if ((now - (u.lastActive || 0)) < 35000 && !u.kicked) {
        activeCount++;
        if (u.isTyping && currentUser && d.id !== currentUser.id) typingUsers.push(u.name);
        const isTargetAdmin = d.id === roomSettings.adminId;
        const kickHTML = (isRoomAdmin && d.id !== currentUser.id)
          ? `<button type="button" class="kick-btn" onclick="kickMember('${d.id}', '${u.name.replace(/'/g, "\\'")}')" title="طرد من الغرفة">طرد</button>`
          : "";

        list.innerHTML += `
          <div class="chat-item">
            <div class="avatar">${renderAvatar(u.avatar)}<div class="online-dot"></div></div>
            <div>
              <div class="chat-name">${u.name} ${isTargetAdmin ? "👑" : ""}</div>
              <div class="chat-status">${u.isTyping ? "✍️ يكتب الآن..." : "متصل الآن"}</div>
            </div>
            ${kickHTML}
          </div>`;
      }
    });
    onlineCountText = `● ${activeCount} أونلاين الآن`;
    if ($("mob-online-badge")) $("mob-online-badge").textContent = activeCount;
    updateHeaderStatus();
  });

  onSnapshot(roomFeatureDoc("shared_video"), (d) => {
    const ytBar = $("yt-bar"), ytFrame = $("yt-frame");
    if (!ytBar || !ytFrame) return;
    if (d.exists() && d.data().videoId) {
      ytBar.style.display = "flex";
      const newSrc = `https://www.youtube.com/embed/${d.data().videoId}?autoplay=1`;
      if (ytFrame.src !== newSrc) ytFrame.src = newSrc;
    } else {
      ytBar.style.display = "none";
      ytFrame.src = "";
    }
  });

  onSnapshot(roomFeatureDoc("shared_music"), (d) => {
    const musicBar = $("music-bar"), musicFrame = $("music-frame");
    if (!musicBar || !musicFrame) return;
    if (d.exists() && d.data().embedUrl) {
      musicBar.style.display = "flex";
      if (musicFrame.src !== d.data().embedUrl) musicFrame.src = d.data().embedUrl;
    } else {
      musicBar.style.display = "none";
      musicFrame.src = "";
    }
  });

  onSnapshot(roomFeatureDoc("countdown"), (d) => {
    renderEventsList(d.exists() && Array.isArray(d.data().events) ? d.data().events : []);
  });

  let lastBoardTs = 0, lastClearTs = 0;
  onSnapshot(roomFeatureDoc("whiteboard"), (d) => {
    if (!d.exists() || !ctx) return;
    const data = d.data();
    if (data.clearTs && data.clearTs !== lastClearTs) {
      lastClearTs = data.clearTs;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    if (data.points && data.ts !== lastBoardTs) {
      lastBoardTs = data.ts;
      ctx.strokeStyle = data.color || "#38bdf8";
      ctx.beginPath();
      data.points.forEach((pt, idx) => idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y));
      ctx.stroke();
    }
  });

  onSnapshot(roomFeatureDoc("active_call"), async (d) => {
    if (!d.exists()) return;
    const data = d.data();

    if (data.status === "ringing" && data.callerId !== currentUser.id && !peerConnection) {
      notifySound.play().catch(() => {});
      callStatusText.textContent = `📲 ${data.callerName} يتصل بك (${data.withVideo ? "فيديو" : "صوت"})...`;
      $("video-grid").style.display = "none";
      acceptCallBtn.style.display = "flex";
      callModal.style.display = "flex";
      acceptCallBtn.onclick = () => answerIncomingCall(data);
    } else if (data.status === "connected" && data.callerId === currentUser.id && peerConnection && !peerConnection.currentRemoteDescription) {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
      callStatusText.textContent = "🟢 متصل الآن";
      startCallTimer();
    } else if (data.status === "ended" && callModal.style.display === "flex") {
      endCallCleanup(false);
    }
  });

  let firstLoad = true;
  const knownMessageIds = new Set();

  onSnapshot(query(roomMsgsCol(), orderBy("createdAt", "asc")), async (snapshot) => {
    latestSnapshotDocs = snapshot.docs;
    calculateStreak(snapshot.docs);

    const wasAtBottom = isNearBottom();
    if ($("header-msg-count")) $("header-msg-count").textContent = `${snapshot.size} رسالة`;
    if ($("sidebar-total-msgs")) $("sidebar-total-msgs").textContent = snapshot.size;

    let firstUnreadRendered = false;
    const fragment = document.createDocumentFragment();
    messagesCache = {};

    for (const docSnap of snapshot.docs) {
      const m = docSnap.data(), id = docSnap.id;
      if (m.expiresAt && Date.now() >= m.expiresAt) continue;
      messagesCache[id] = m;

      const plainText = await decryptText(m.text);

      if (m.isSystem) {
        const sysDiv = document.createElement("div");
        sysDiv.className = "system-alert-msg";
        sysDiv.textContent = plainText;
        fragment.appendChild(sysDiv);
        knownMessageIds.add(id);
        continue;
      }

      const plainReplyText = m.replyTo ? await decryptText(m.replyTo.text) : "";
      const isMe = currentUser && m.senderId === currentUser.id;
      const isNew = !firstLoad && !knownMessageIds.has(id);

      if (isNew && !isMe) {
        notifySound.play().catch(() => {});
        triggerDesktopNotification(m.senderName, m.poll ? "📊 أنشأ تصويتاً جديداً" : plainText);
        triggerScreenEffect(plainText);
        if (document.hidden || !wasAtBottom) {
          unreadCount++;
          updateUnreadUI();
          if (!firstUnreadRendered) {
            const divLine = document.createElement("div");
            divLine.className = "unread-divider";
            divLine.innerHTML = `<span>رسائل غير مقروءة ↓</span>`;
            fragment.appendChild(divLine);
            firstUnreadRendered = true;
          }
        }
      }
      knownMessageIds.add(id);

      let pollHTML = "";
      if (m.poll && Array.isArray(m.poll.options)) {
        const decQuestion = await decryptText(m.poll.question);
        const decOptions = await Promise.all(m.poll.options.map(o => decryptText(o)));
        const votesMap = m.poll.votes || {};
        const totalVotes = Object.keys(votesMap).length;
        const myVote = votesMap[currentUser.id];

        const optsMarkup = decOptions.map((optText, idx) => {
          const count = Object.values(votesMap).filter(v => v === idx).length;
          const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
          const isVoted = myVote === idx;
          return `
            <div class="poll-option ${isVoted ? "voted" : ""}" onclick="voteInPoll('${id}', ${idx})">
              <div class="poll-fill" style="width:${pct}%"></div>
              <div class="poll-row">
                <span>${isVoted ? "✅ " : ""}${optText}</span>
                <strong>${pct}% (${count})</strong>
              </div>
            </div>`;
        }).join("");

        pollHTML = `
          <div class="poll-box">
            <div class="poll-title">📊 ${decQuestion}</div>
            ${optsMarkup}
            <div class="poll-footer">إجمالي الأصوات: ${totalVotes}</div>
          </div>`;
      }

      const senderAvatar = userAvatarsMap[m.senderId] || m.senderAvatar || "👤";
      const seenEntries = m.seenBy ? Object.keys(m.seenBy).filter(uid => uid !== m.senderId) : [];
      const isSeen = seenEntries.length > 0;
      const ticksHTML = isMe ? `<span class="ticks ${isSeen ? "seen" : "sent"}" onclick="showSeenDetails('${id}')" title="اضغط لمعرفة من شاهدها">${isSeen ? "✓✓" : "✓"}</span>` : "";
      const ttlTagHTML = m.expiresAt ? `<span class="ttl-tag" title="رسالة ذاتية التدمير">⏳</span>` : "";

      const time = m.createdAt ? new Date(m.createdAt.toDate()).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : "الآن";
      const reactCounts = {};
      (m.reactions ? Object.values(m.reactions) : []).forEach(r => reactCounts[r] = (reactCounts[r] || 0) + 1);
      const reactHTML = Object.entries(reactCounts).map(([em, cnt]) => `<span class="react-badge">${em} ${cnt > 1 ? cnt : ""}</span>`).join("");

      const safeText = (plainText || "").replace(/'/g, "\\'").replace(/"/g, "&quot;");
      const safeName = (m.senderName || "").replace(/'/g, "\\'");

      const wrapper = document.createElement("div");
      wrapper.className = `msg-wrapper ${isMe ? "me" : "other"}`;
      wrapper.innerHTML = `
        <div class="chat-msg-avatar" title="${m.senderName}">${renderAvatar(senderAvatar)}</div>
        <div class="msg-row">
          <div class="msg-bubble">
            ${!isMe ? `<div class="msg-sender">${m.senderName}</div>` : ""}
            ${m.replyTo ? `<div class="quoted-msg"><strong>${m.replyTo.name}</strong>${plainReplyText}</div>` : ""}
            ${pollHTML ? pollHTML : (plainText ? `<div class="msg-text">${plainText}</div>` : "")}
            ${m.image ? `<img src="${m.image}" class="msg-img" onclick="window.open(this.src)">` : ""}
            ${m.audio ? `<audio controls src="${m.audio}" class="msg-audio"></audio>` : ""}
            ${reactHTML ? `<div class="reactions-bar">${reactHTML}</div>` : ""}
            <div class="msg-meta">${ttlTagHTML}<span>${time}</span>${ticksHTML}</div>
          </div>
          <div class="msg-actions">
            <button type="button" class="act-btn" onclick="openReactMenu(event, '${id}')" title="رياكت">+😊</button>
            <button type="button" class="act-btn" onclick="setReply('${safeName}', '${safeText}')" title="رد">↩ رد</button>
            ${isMe ? `<button type="button" class="act-btn" onclick="showSeenDetails('${id}')" title="تفاصيل المشاهدة">👁️ ${seenEntries.length}</button>` : ""}
            ${(isMe || isRoomAdmin) ? `<button type="button" class="act-btn" onclick="deleteMsg('${id}')" title="حذف">🗑️</button>` : ""}
          </div>
        </div>`;
      fragment.appendChild(wrapper);
    }

    msgContainer.innerHTML = "";
    msgContainer.appendChild(fragment);
    markAllVisibleMessagesAsSeen();

    if (firstLoad || (wasAtBottom && !document.hidden)) {
      msgContainer.scrollTop = msgContainer.scrollHeight;
    }
    firstLoad = false;
  });
}