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

const VAPID_PUBLIC_KEY = "BD3kaIiIIiApezfisJMsRgRgUgaDGmeKIuBLDBYHcfRp6cVKsCfBmogRZy3_6N7FlCJdAvXtXttKJbiAB7hrvpM";

let userAvatarsMap = {};
let roomUsersMap = {};
let messagesCache = {};
let latestSnapshotDocs = [];
let currentUser = JSON.parse(localStorage.getItem("pulse_rooms_user"));
let chatStarted = false;
let isRoomAdmin = false;
let roomSettings = { isLocked: false, copyProtection: false, ttlSeconds: 0, adminId: "" };

let activeDMUser = null;
let activeMessagesUnsub = null;
let dmUnreadCounts = {};
let roomGeneralUnread = 0;

let replyToData = null;
let editingMsgId = null;

// حالات الميزات المتقدمة (View-Once, Live Peek, Custom Status)
let viewOnceMode = false;
let livePeekEnabled = false;
let myCustomStatus = localStorage.getItem("pulse_custom_status") || "🟢 متاح";

// ==========================================
// نظام الإشعارات الفورية (Web Push + Service Worker)
// ==========================================
let swRegistration = null;
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").then((reg) => {
    swRegistration = reg;
  }).catch(() => {});
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map((c) => c.charCodeAt(0)));
}

async function subscribeDeviceToPush() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !currentUser) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }
    await setDoc(roomUserDoc(currentUser.id), {
      pushSub: JSON.parse(JSON.stringify(sub))
    }, { merge: true });
  } catch (e) {}
}

function playPopSound() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.15);
  } catch (e) {
    notifySound.play().catch(() => {});
  }
}

async function sendNativeNotification(senderName, messageText, isSilent = false, forceTest = false) {
  if (isSilent) return;
  if (!forceTest && localStorage.getItem("pulse_notif_enabled") !== "1") return;
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  if (!forceTest && document.visibilityState === "visible" && document.hasFocus()) return;

  playPopSound();

  const roomLabel = currentUser?.roomCode ? `غرفة ${currentUser.roomCode}` : "PulseChat";
  const title = forceTest ? "PulseChat Rooms 🔔" : `💬 ${senderName} (${roomLabel})`;

  try {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(title, {
        body: messageText,
        icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><rect width='40' height='40' rx='12' fill='%2338bdf8'/><path d='M10 20H14L17 13L22 27L25 20H30' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round' fill='none'/></svg>",
        vibrate: [200, 100, 200],
        tag: `pulse-${currentUser?.roomCode || "general"}`,
        renotify: true
      });
      return;
    }
  } catch (e) {}

  new Notification(title, { body: messageText });
}

async function enableNativeNotifications() {
  if (!("Notification" in window)) {
    alert("⚠️ متصفحك لا يدعم الإشعارات الفورية.");
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission === "granted") {
    localStorage.setItem("pulse_notif_enabled", "1");
    await subscribeDeviceToPush();
    await sendNativeNotification("PulseChat", "✅ تم تفعيل الإشعارات الفورية (حتى في الخلفية)!", false, true);
    alert("✅ تم تفعيل الإشعارات بنجاح! ستصلك الإشعارات حتى لو أغلقت التطبيق تماماً.");
  } else {
    alert("❌ الإذن مرفوض! افتح إعدادات المتصفح واسمح بالإشعارات للموقع.");
  }
}

if ($("notif-btn")) {
  $("notif-btn").onclick = () => enableNativeNotifications();
}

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
// 1. غرفي التي أنشأتها + الغرف الأخيرة + رابط الدعوة
// ==========================================
function saveCreatedRoom(roomObj) {
  let list = JSON.parse(localStorage.getItem("pulse_created_rooms") || "[]");
  list = list.filter(r => r.roomCode !== roomObj.roomCode);
  list.unshift({
    roomCode: roomObj.roomCode,
    roomPasscode: roomObj.roomPasscode,
    name: roomObj.name,
    createdAt: new Date().toLocaleDateString("ar-EG")
  });
  localStorage.setItem("pulse_created_rooms", JSON.stringify(list));
}

function renderCreatedRooms() {
  const box = $("my-created-rooms-box"), listEl = $("my-created-rooms-list");
  if (!box || !listEl) return;
  const list = JSON.parse(localStorage.getItem("pulse_created_rooms") || "[]");
  if (!list.length) { box.style.display = "none"; return; }
  box.style.display = "block";
  listEl.innerHTML = list.map((r, idx) => `
    <div class="created-room-item" onclick="quickJoinCreated(${idx})">
      <div>
        <span class="recent-room-code" style="color:#fbbf24;">👑 ${r.roomCode}</span>
        <span class="recent-room-user"> (${r.name})</span>
      </div>
      <div style="display:flex; align-items:center; gap:6px;">
        <span style="font-size:11.5px; color:#fbbf24; font-weight:700;">دخول ⬅</span>
        <button type="button" class="del-saved-room" onclick="event.stopPropagation(); removeCreatedRoom(${idx})" title="إزالة من القائمة">✕</button>
      </div>
    </div>`).join("");
}

window.quickJoinCreated = (idx) => {
  const item = JSON.parse(localStorage.getItem("pulse_created_rooms") || "[]")[idx];
  if (!item) return;
  $("username-input").value = item.name;
  $("room-code-input").value = item.roomCode;
  $("passcode-input").value = item.roomPasscode;
  attemptLogin();
};

window.removeCreatedRoom = (idx) => {
  let list = JSON.parse(localStorage.getItem("pulse_created_rooms") || "[]");
  list.splice(idx, 1);
  localStorage.setItem("pulse_created_rooms", JSON.stringify(list));
  renderCreatedRooms();
  renderRecentRooms();
};

function saveRecentRoom(roomObj) {
  let list = JSON.parse(localStorage.getItem("pulse_recent_rooms") || "[]");
  list = list.filter(r => r.roomCode !== roomObj.roomCode);
  list.unshift({ roomCode: roomObj.roomCode, roomPasscode: roomObj.roomPasscode, name: roomObj.name, avatar: roomObj.avatar });
  localStorage.setItem("pulse_recent_rooms", JSON.stringify(list.slice(0, 3)));
}

function renderRecentRooms() {
  const box = $("recent-rooms-box"), listEl = $("recent-rooms-list");
  if (!box || !listEl) return;
  const createdCodes = new Set(JSON.parse(localStorage.getItem("pulse_created_rooms") || "[]").map(c => c.roomCode));
  const list = JSON.parse(localStorage.getItem("pulse_recent_rooms") || "[]").filter(r => !createdCodes.has(r.roomCode));
  if (!list.length) { box.style.display = "none"; return; }
  box.style.display = "block";
  listEl.innerHTML = list.map((r) => `
    <div class="recent-room-item" onclick="quickJoinRecentByCode('${r.roomCode}')">
      <div><span class="recent-room-code">🔐 ${r.roomCode}</span><span class="recent-room-user"> (${r.name})</span></div>
      <span style="font-size:12px; color:var(--accent);">دخول ⬅</span>
    </div>`).join("");
}

window.quickJoinRecentByCode = (code) => {
  const item = JSON.parse(localStorage.getItem("pulse_recent_rooms") || "[]").find(r => r.roomCode === code);
  if (!item) return;
  $("username-input").value = item.name;
  $("room-code-input").value = item.roomCode;
  $("passcode-input").value = item.roomPasscode;
  attemptLogin();
};

renderCreatedRooms();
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
// 3. إدارة الغرفة، الحالة الشخصية، البصمة السرية، والبث الحي للكتابة
// ==========================================
function getDeviceSecret() {
  let secret = localStorage.getItem("pulse_device_secret");
  if (!secret) {
    const arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    secret = Array.from(arr).map(b => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem("pulse_device_secret", secret);
  }
  return secret;
}

async function generateSecureAccountId(name) {
  const raw = `${name.toLowerCase()}::${getDeviceSecret()}`;
  const hashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  const shortHash = Array.from(new Uint8Array(hashBuf)).slice(0, 10).map(b => b.toString(16).padStart(2, "0")).join("");
  return "usr_" + shortHash;
}

const updatePresence = async (isTyping = false, liveDraftEnc = "") => {
  if (!currentUser) return;
  setDoc(roomUserDoc(currentUser.id), {
    name: currentUser.name,
    avatar: currentUser.avatar,
    customStatus: myCustomStatus,
    lastActive: Date.now(),
    isTyping: activeDMUser ? false : isTyping,
    dmTypingTo: activeDMUser && isTyping ? activeDMUser.id : "",
    livePeekText: liveDraftEnc,
    livePeekTarget: activeDMUser ? activeDMUser.id : "PUBLIC"
  }, { merge: true });
};

const statusSelect = $("my-status-select");
if (statusSelect) {
  statusSelect.value = [...statusSelect.options].some(o => o.value === myCustomStatus) ? myCustomStatus : "🟢 متاح";
  statusSelect.onchange = () => {
    if (statusSelect.value === "CUSTOM") {
      const custom = prompt("اكتب حالتك بالإيموجي (مثلاً: ☕ بشرب قهوة):", myCustomStatus);
      if (custom && custom.trim()) {
        myCustomStatus = custom.trim().slice(0, 28);
        const opt = document.createElement("option");
        opt.value = myCustomStatus;
        opt.textContent = myCustomStatus;
        statusSelect.insertBefore(opt, statusSelect.lastElementChild);
        statusSelect.value = myCustomStatus;
      } else {
        statusSelect.value = myCustomStatus;
        return;
      }
    } else {
      myCustomStatus = statusSelect.value;
    }
    localStorage.setItem("pulse_custom_status", myCustomStatus);
    updatePresence(false);
  };
}

const copyInviteLink = () => {
  const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(currentUser.roomCode)}`;
  navigator.clipboard.writeText(url).then(() => alert(`✅ تم نسخ رابط الغرفة:\n${url}\nكلمة السر: ${currentUser.roomPasscode}`)).catch(() => prompt("انسخ الرابط:", url));
};
if ($("share-room-btn")) $("share-room-btn").onclick = copyInviteLink;
if ($("copy-link-header-btn")) $("copy-link-header-btn").onclick = copyInviteLink;

async function sendSystemAlert(alertText) {
  if (!currentUser) return;
  await addDoc(collection(db, "rooms", currentUser.roomCode, "messages"), {
    isSystem: true, text: await encryptText(alertText), senderId: currentUser.id, senderName: currentUser.name, createdAt: serverTimestamp()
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
  if (localStorage.getItem("pulse_notif_enabled") === "1") {
    subscribeDeviceToPush();
  }
  setInterval(() => updatePresence(false), 15000);
  if (!chatStarted) {
    chatStarted = true;
    initRoomFeatures({ currentUser, roomFeatureDoc, sendSystemAlert, getNtfyTopic, notifySound, getActiveDMUser: () => activeDMUser });
    startChatListeners();
  }
}

if (currentUser?.roomCode && currentUser?.roomPasscode) initUserSession(currentUser);

async function attemptLogin() {
  const name = $("username-input").value.trim();
  const roomCode = $("room-code-input").value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  const roomPass = $("passcode-input").value.trim();
  const errEl = $("login-error"), btn = $("join-btn");

  if (!name || !roomCode || !roomPass) {
    errEl.textContent = "⚠️ اكتب اسمك وكود الغرفة وكلمة السر!";
    errEl.style.display = "block";
    return;
  }
  btn.disabled = true; btn.textContent = "جاري الدخول..."; errEl.style.display = "none";

  try {
    const passHash = await hashPasscode(roomCode, roomPass);
    const rRef = doc(db, "rooms", roomCode);
    const rSnap = await getDoc(rRef);
    const accountId = await generateSecureAccountId(name);

    if (rSnap.exists()) {
      const rData = rSnap.data();
      if (rData.passHash !== passHash) {
        errEl.textContent = "❌ كلمة السر غير صحيحة!";
        errEl.style.display = "block";
        btn.disabled = false; btn.textContent = "دخول / إنشاء الغرفة 🔐";
        return;
      }

      if (rData.createdBy && rData.createdBy.toLowerCase() === name.toLowerCase() && rData.adminId !== accountId) {
        errEl.textContent = "⚠️ هذا الاسم محجوز للأدمن منشئ الغرفة! اختر اسماً آخر.";
        errEl.style.display = "block";
        btn.disabled = false; btn.textContent = "دخول / إنشاء الغرفة 🔐";
        return;
      }

      const allUsersSnap = await getDocs(collection(db, "rooms", roomCode, "users"));
      let nameTakenByOther = false;
      allUsersSnap.forEach(uDoc => {
        const uData = uDoc.data();
        if (uData.name && uData.name.toLowerCase() === name.toLowerCase() && uDoc.id !== accountId) {
          nameTakenByOther = true;
        }
      });

      if (nameTakenByOther) {
        errEl.textContent = `⚠️ الاسم "${name}" مستخدم بالفعل من عضو آخر في الغرفة! اختر اسماً مختلفاً.`;
        errEl.style.display = "block";
        btn.disabled = false; btn.textContent = "دخول / إنشاء الغرفة 🔐";
        return;
      }

      const uCheck = await getDoc(doc(db, "rooms", roomCode, "users", accountId));
      if (rData.isLocked && rData.adminId !== accountId && !(uCheck.exists() && !uCheck.data().kicked)) {
        errEl.textContent = "🔒 الغرفة مقفولة من قِبل الأدمن!";
        errEl.style.display = "block";
        btn.disabled = false; btn.textContent = "دخول / إنشاء الغرفة 🔐";
        return;
      }

      if (rData.adminId === accountId) {
        saveCreatedRoom({ roomCode, roomPasscode: roomPass, name });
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
      saveCreatedRoom({ roomCode, roomPasscode: roomPass, name });
    }

    const uRef = doc(db, "rooms", roomCode, "users", accountId);
    const uSnap = await getDoc(uRef);
    const finalAvatar = (uSnap.exists() && !avatarChanged && uSnap.data().avatar) ? uSnap.data().avatar : selectedAvatar;
    await setDoc(uRef, {
      name,
      avatar: finalAvatar,
      customStatus: myCustomStatus,
      lastActive: Date.now(),
      isTyping: false,
      dmTypingTo: "",
      livePeekText: "",
      kicked: false
    }, { merge: true });

    currentUser = { id: accountId, name, avatar: finalAvatar, roomCode, roomPasscode: roomPass };
    localStorage.setItem("pulse_rooms_user", JSON.stringify(currentUser));
    await initUserSession(currentUser);
  } catch {
    errEl.textContent = "⚠️ خطأ في الاتصال بقاعدة البيانات.";
    errEl.style.display = "block";
    btn.disabled = false; btn.textContent = "دخول / إنشاء الغرفة 🔐";
  }
}

if ($("join-btn")) $("join-btn").onclick = attemptLogin;
if ($("passcode-input")) $("passcode-input").addEventListener("keypress", (e) => { if (e.key === "Enter") attemptLogin(); });
if ($("logout-btn")) $("logout-btn").onclick = async () => {
  if (currentUser) await setDoc(roomUserDoc(currentUser.id), { lastActive: 0, isTyping: false, dmTypingTo: "", livePeekText: "" }, { merge: true });
  localStorage.removeItem("pulse_rooms_user");
  window.location.href = window.location.pathname;
};

// ==========================================
// 4. الشات الخاص (DM) والبحث اللحظي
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
  if (bar.style.display === "none") { bar.style.display = "flex"; $("chat-search-input").focus(); }
  else resetSearch();
};
if ($("close-search-btn")) $("close-search-btn").onclick = resetSearch;
if ($("chat-search-input")) $("chat-search-input").addEventListener("input", (e) => {
  const q = e.target.value.trim().toLowerCase();
  const items = msgContainer.querySelectorAll(".msg-wrapper");
  if (!q) { items.forEach(el => el.style.display = ""); $("search-count-badge").textContent = ""; return; }
  let matches = 0;
  items.forEach(el => {
    const ok = (el.dataset.searchText || "").toLowerCase().includes(q);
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
  msgInput.placeholder = "اكتب رسالة أو / للأوامر...";
  sidebar.classList.remove("open");
  overlay.classList.remove("open");
  renderUsersSidebar();
  subscribeToActiveMessages();
};

if ($("header-back-public-btn")) $("header-back-public-btn").onclick = window.switchToPublicRoom;

// ==========================================
// 5. التمرير السريع، علامات القراءة ✓✓، التثبيت، والمشاهدة لمرة واحدة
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

function clearUnread() { if (unreadCount > 0) { unreadCount = 0; updateUnreadUI(); } }

// تعليم جميع الرسائل غير المقروءة بـ ✓✓ فور العودة للتطبيق
function markAllAsSeen() {
  if (!currentUser || document.hidden) return;
  Object.entries(messagesCache).forEach(([id, m]) => {
    if (!m.isSystem && m.senderId !== currentUser.id && !m.seenBy?.[currentUser.id]) {
      updateDoc(getActiveMsgDoc(id), {
        [`seenBy.${currentUser.id}`]: {
          name: currentUser.name,
          avatar: currentUser.avatar,
          at: Date.now()
        }
      }).catch(() => {});
    }
  });
}

if (msgContainer) {
  msgContainer.addEventListener("scroll", () => {
    if (isNearBottom()) { if (scrollBottomBtn) scrollBottomBtn.style.display = "none"; clearUnread(); markAllAsSeen(); }
    else if (scrollBottomBtn) scrollBottomBtn.style.display = "flex";
  });
}
if (scrollBottomBtn) scrollBottomBtn.onclick = () => { msgContainer.scrollTop = msgContainer.scrollHeight; clearUnread(); markAllAsSeen(); };

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    markAllAsSeen();
    if (isNearBottom()) clearUnread();
  }
});

window.addEventListener("focus", () => {
  markAllAsSeen();
  if (isNearBottom()) clearUnread();
});

if ($("view-once-btn")) $("view-once-btn").onclick = () => {
  viewOnceMode = !viewOnceMode;
  $("view-once-btn").classList.toggle("active-toggle", viewOnceMode);
  document.body.classList.toggle("view-once-active", viewOnceMode);
  msgInput.placeholder = viewOnceMode ? "🔥 وضع المشاهدة لمرة واحدة مفعل..." : "اكتب رسالة أو / للأوامر...";
};

if ($("live-peek-btn")) $("live-peek-btn").onclick = () => {
  livePeekEnabled = !livePeekEnabled;
  $("live-peek-btn").classList.toggle("active-toggle", livePeekEnabled);
  if (!livePeekEnabled) updatePresence(false, "");
};

let activeViewOnceMsgId = null;
window.openViewOnceMessage = async (msgId) => {
  const m = messagesCache[msgId];
  if (!m) return;
  if (m.senderId === currentUser.id) return alert("🔒 هذه الرسالة للمشاهدة لمرة واحدة من قِبل الطرف الآخر فقط.");
  const activeKey = activeDMUser ? activeDMUser.key : null;
  const plain = await decryptText(m.text, activeKey);
  const contentEl = $("view-once-content");
  contentEl.innerHTML = "";
  if (m.image) {
    contentEl.innerHTML = `<img src="${m.image}" style="max-width:100%; border-radius:12px;">`;
  } else {
    contentEl.textContent = plain;
  }
  activeViewOnceMsgId = msgId;
  $("view-once-modal").style.display = "flex";
};

if ($("close-view-once-btn")) $("close-view-once-btn").onclick = async () => {
  $("view-once-modal").style.display = "none";
  $("view-once-content").innerHTML = "";
  if (activeViewOnceMsgId) {
    const targetId = activeViewOnceMsgId;
    activeViewOnceMsgId = null;
    await deleteDoc(getActiveMsgDoc(targetId)).catch(() => {});
  }
};

window.unlockSecretNote = async (btnEl, cipherB64) => {
  const pass = prompt("🔐 أدخل كلمة السر الإضافية لفتح هذه الرسالة:");
  if (!pass) return;
  try {
    const key = await getDmEncryptionKey(currentUser.roomCode, pass, "SECRET", "NOTE");
    const plain = await decryptText(cipherB64, key);
    if (plain.startsWith("🔒")) return alert("❌ كلمة السر الإضافية خاطئة!");
    btnEl.outerHTML = `<div class="msg-text" style="color:#fde047;">🔓 ${plain}</div>`;
  } catch {
    alert("❌ كلمة السر الإضافية خاطئة!");
  }
};

function triggerConfettiRain() {
  const emojis = ["🎉", "✨", "🔥", "❤️", "🎊", "🚀"];
  for (let i = 0; i < 24; i++) {
    const el = document.createElement("div");
    el.className = "confetti-piece";
    el.textContent = emojis[i % emojis.length];
    el.style.left = Math.random() * 95 + "vw";
    el.style.animationDelay = (Math.random() * 0.6) + "s";
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3300);
  }
}

function spawnDanmaku(senderName, text) {
  if (!document.body.classList.contains("cinema-mode")) return;
  const layer = $("cinema-danmaku-layer");
  if (!layer) return;
  const item = document.createElement("div");
  item.className = "danmaku-msg";
  item.style.top = (10 + Math.random() * 120) + "px";
  item.textContent = `${senderName}: ${text}`;
  layer.appendChild(item);
  setTimeout(() => item.remove(), 7200);
}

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
if ($("unpin-btn")) $("unpin-btn").onclick = async (e) => { e.stopPropagation(); await setDoc(roomFeatureDoc("pinned_msg"), { msgId: null }); };
if ($("pinned-banner")) $("pinned-banner").onclick = () => {
  if (!pinnedMsgId) return;
  const targetEl = $(`msg_${pinnedMsgId}`);
  if (targetEl) {
    targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
    targetEl.classList.remove("msg-highlight"); void targetEl.offsetWidth; targetEl.classList.add("msg-highlight");
  }
};

// ==========================================
// 6. الإرسال، التأثيرات السرية، وأوامر البوت (/)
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
  editingMsgId = null; $("send-msg-btn").textContent = "➤";
  replyToData = { name, text: text || "مرفق" };
  $("reply-to-name").textContent = `الرد على ${replyToData.name}`;
  $("reply-to-text").textContent = replyToData.text;
  $("reply-preview").style.display = "flex";
  msgInput.focus();
};

window.startEditMsg = async (msgId) => {
  const m = messagesCache[msgId];
  if (!m || m.senderId !== currentUser.id) return;
  const plain = await decryptText(m.text, activeDMUser ? activeDMUser.key : null);
  if (!plain) return;
  replyToData = null; editingMsgId = msgId;
  $("reply-to-name").textContent = "✏️ تعديل الرسالة";
  $("reply-to-text").textContent = plain;
  $("reply-preview").style.display = "flex";
  $("send-msg-btn").textContent = "✓";
  msgInput.value = plain; msgInput.focus();
};

if ($("cancel-reply")) $("cancel-reply").onclick = () => { if (editingMsgId) msgInput.value = ""; cancelComposerMode(); };

let activeReactMsgId = null;
const reactPopup = $("react-popup");
window.openReactMenu = (e, msgId) => {
  e.stopPropagation(); activeReactMsgId = msgId; reactPopup.style.display = "flex";
  reactPopup.style.top = Math.max(10, e.clientY - 45) + "px";
  reactPopup.style.left = Math.min(window.innerWidth - 220, Math.max(10, e.clientX - 100)) + "px";
};

const fxMenu = $("send-fx-menu");
if ($("fx-menu-btn") && fxMenu) {
  $("fx-menu-btn").onclick = (e) => {
    e.stopPropagation();
    fxMenu.style.display = fxMenu.style.display === "flex" ? "none" : "flex";
  };
  fxMenu.querySelectorAll("button").forEach(btn => {
    btn.onclick = async () => {
      const fx = btn.dataset.fx;
      fxMenu.style.display = "none";
      const text = msgInput.value.trim();
      if (!text) return alert("⚠️ اكتب الرسالة أولاً ثم اختر التأثير!");
      msgInput.value = "";
      await sendMessage(text, null, null, null, fx);
    };
  });
}

const slashMenu = $("slash-menu");
slashMenu?.querySelectorAll(".slash-item").forEach(item => {
  item.onclick = () => {
    msgInput.value = item.dataset.cmd;
    slashMenu.style.display = "none";
    msgInput.focus();
  };
});

document.addEventListener("click", () => {
  if (reactPopup) reactPopup.style.display = "none";
  if (fxMenu) fxMenu.style.display = "none";
  if (slashMenu) slashMenu.style.display = "none";
});

const toolsDropdown = $("tools-dropdown");
const attachMenu = $("attach-menu");

if ($("more-tools-btn") && toolsDropdown) {
  $("more-tools-btn").onclick = (e) => {
    e.stopPropagation();
    toolsDropdown.style.display = toolsDropdown.style.display === "grid" ? "none" : "grid";
  };
  toolsDropdown.querySelectorAll("button").forEach(b => {
    b.addEventListener("click", () => { toolsDropdown.style.display = "none"; });
  });
}

if ($("attach-toggle-btn") && attachMenu) {
  $("attach-toggle-btn").onclick = (e) => {
    e.stopPropagation();
    attachMenu.style.display = attachMenu.style.display === "flex" ? "none" : "flex";
  };
  attachMenu.querySelectorAll("button:not(#fx-menu-btn)").forEach(b => {
    b.addEventListener("click", () => { attachMenu.style.display = "none"; });
  });
}

document.addEventListener("click", () => {
  if (toolsDropdown) toolsDropdown.style.display = "none";
  if (attachMenu) attachMenu.style.display = "none";
});

reactPopup?.querySelectorAll("span").forEach(sp => {
  sp.onclick = () => { if (activeReactMsgId && currentUser) updateDoc(getActiveMsgDoc(activeReactMsgId), { [`reactions.${currentUser.id}`]: sp.textContent }); };
});

window.deleteMsg = (msgId) => { if (confirm("مسح الرسالة؟")) deleteDoc(getActiveMsgDoc(msgId)); };
window.voteInPoll = (msgId, idx) => { if (currentUser) updateDoc(getActiveMsgDoc(msgId), { [`poll.votes.${currentUser.id}`]: idx }); };

if ($("poll-btn")) $("poll-btn").onclick = () => { ["poll-question-input", "poll-opt-1", "poll-opt-2", "poll-opt-3", "poll-opt-4"].forEach(id => $(id).value = ""); $("poll-modal").style.display = "flex"; };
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
  reader.readAsDataURL(file); e.target.value = "";
};

if ($("file-btn")) $("file-btn").onclick = () => $("file-input").click();
if ($("file-input")) $("file-input").onchange = (e) => {
  const file = e.target.files[0]; if (!file) return;
  if (file.size > 700 * 1024) { alert("⚠️ الحد الأقصى لحجم الملف هو 700 كيلوبايت."); e.target.value = ""; return; }
  const reader = new FileReader();
  reader.onload = () => sendMessage("", null, null, { name: file.name, size: Math.max(1, Math.round(file.size / 1024)) + " KB", dataUrl: reader.result });
  reader.readAsDataURL(file); e.target.value = "";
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

async function processSlashCommand(rawText) {
  const lower = rawText.toLowerCase();
  if (lower === "/flip") {
    const res = Math.random() < 0.5 ? "👑 ملك (Heads)" : "🪙 كتابة (Tails)";
    return { isBot: true, text: `🪙 [${currentUser.name}] رمى العملة والنتيجة: ${res}` };
  }
  if (lower === "/dice") {
    const num = Math.floor(Math.random() * 6) + 1;
    return { isBot: true, text: `🎲 [${currentUser.name}] رمى النرد وظهر رقم: ${num}` };
  }
  if (lower === "/roulette") {
    const now = Date.now();
    const activeNames = Object.values(roomUsersMap).filter(u => (now - (u.lastActive || 0)) < 35000 && !u.kicked).map(u => u.name);
    const chosen = activeNames[Math.floor(Math.random() * activeNames.length)] || currentUser.name;
    return { isBot: true, text: `🎯 الروليت العشوائي اختار: (${chosen})` };
  }
  if (lower.startsWith("/secret ")) {
    const parts = rawText.slice(8).trim().split(" ");
    const secretPass = parts[0];
    const secretBody = parts.slice(1).join(" ");
    if (!secretPass || !secretBody) {
      alert("⚠️ الصيغة الصحيحة: /secret كلمة_السر رسالتك_السرية");
      return { abort: true };
    }
    const extraKey = await getDmEncryptionKey(currentUser.roomCode, secretPass, "SECRET", "NOTE");
    const doubleCipher = await encryptText(secretBody, extraKey);
    return { secretNoteCipher: doubleCipher, text: "🔐 رسالة محمية بكلمة سر إضافية" };
  }
  return null;
}

async function sendMessage(text, image = null, audio = null, file = null, fxType = null) {
  if (!currentUser) return;
  const activeKey = activeDMUser ? activeDMUser.key : null;

  if (editingMsgId && text) {
    const targetId = editingMsgId;
    cancelComposerMode();
    updatePresence(false, "");
    const encNewText = await encryptText(text, activeKey);
    await updateDoc(getActiveMsgDoc(targetId), { text: encNewText, edited: true });
    return;
  }

  let cmdResult = null;
  if (text && text.startsWith("/")) {
    cmdResult = await processSlashCommand(text);
    if (cmdResult?.abort) return;
  }

  const finalText = cmdResult?.text || text;
  const isViewOnce = viewOnceMode && (finalText || image) && !cmdResult;
  if (viewOnceMode) {
    viewOnceMode = false;
    $("view-once-btn")?.classList.remove("active-toggle");
    document.body.classList.remove("view-once-active");
    msgInput.placeholder = activeDMUser ? `رسالة خاصة مشفرة لـ ${activeDMUser.name}...` : "اكتب رسالة أو / للأوامر...";
  }

  const encryptedText = finalText ? await encryptText(finalText, activeKey) : "";
  const encryptedReply = replyToData ? { name: replyToData.name, text: await encryptText(replyToData.text, activeKey) } : null;
  cancelComposerMode();
  updatePresence(false, "");

  if (fxType === "confetti") triggerConfettiRain();

  await addDoc(getActiveMsgsCol(), {
    text: encryptedText,
    image,
    audio,
    file,
    replyTo: encryptedReply,
    reactions: {},
    seenBy: {},
    isViewOnce: !!isViewOnce,
    fx: fxType || null,
    secretNoteCipher: cmdResult?.secretNoteCipher || null,
    isBotResult: !!cmdResult?.isBot,
    expiresAt: roomSettings.ttlSeconds > 0 ? Date.now() + (roomSettings.ttlSeconds * 1000) : null,
    senderId: currentUser.id,
    senderName: currentUser.name,
    senderAvatar: currentUser.avatar,
    createdAt: serverTimestamp()
  });

  if (activeDMUser) {
    await setDoc(doc(db, "rooms", currentUser.roomCode, "users", activeDMUser.id), {
      [`dmPing.${currentUser.id}`]: Date.now()
    }, { merge: true });
  }

  // إرسال إشعار Push في الخلفية لباقي الأعضاء حتى لو التطبيق مقفول من Recent Apps
  if (fxType !== "silent") {
    const targets = activeDMUser
      ? [roomUsersMap[activeDMUser.id]?.pushSub].filter(Boolean)
      : Object.entries(roomUsersMap)
          .filter(([uid, u]) => uid !== currentUser.id && u.pushSub)
          .map(([, u]) => u.pushSub);

    if (targets.length > 0) {
      fetch("/api/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscriptions: targets,
          title: activeDMUser ? `💬 خاص من ${currentUser.name}` : `💬 ${currentUser.name} (غرفة ${currentUser.roomCode})`,
          body: isViewOnce ? "🔥 رسالة للعرض لمرة واحدة" : (finalText || (image ? "🖼️ صورة جديدة" : (audio ? "🎤 رسالة صوتية" : "📎 ملف مرفق"))),
          url: `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(currentUser.roomCode)}`
        })
      }).catch(() => {});
    }
  }
}

async function handleFormSubmit(e) {
  if (e) e.preventDefault();
  const text = msgInput.value.trim();
  if (!text) return;
  msgInput.value = "";
  if (slashMenu) slashMenu.style.display = "none";
  msgInput.focus();
  await sendMessage(text);
}
if ($("send-msg-btn")) { $("send-msg-btn").addEventListener("pointerdown", e => e.preventDefault()); $("send-msg-btn").onclick = handleFormSubmit; }
if ($("chat-form")) $("chat-form").addEventListener("submit", handleFormSubmit);

let typingTimeout;
msgInput?.addEventListener("input", async () => {
  const val = msgInput.value;
  if (slashMenu) slashMenu.style.display = val.startsWith("/") && !val.includes(" ") ? "flex" : "none";

  let liveEnc = "";
  if (livePeekEnabled && val.trim() && !val.startsWith("/")) {
    liveEnc = await encryptText(val.slice(0, 80), activeDMUser ? activeDMUser.key : null);
  }
  updatePresence(true, liveEnc);
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => updatePresence(false, ""), 3000);
});

// ==========================================
// 7. الرندر الجزئي السريع للرسائل والقائمة الجانبية
// ==========================================
async function buildMessageElement(id, m, activeKey = null) {
  const plainText = await decryptText(m.text, activeKey);

  if (m.isSystem || m.isBotResult) {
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

  let bodyHTML = "";
  if (m.isViewOnce) {
    bodyHTML = `<div class="view-once-pill" onclick="openViewOnceMessage('${id}')">🔥 ${m.image ? "صورة" : "رسالة"} للعرض لمرة واحدة 👁️</div>`;
  } else if (m.secretNoteCipher) {
    bodyHTML = `<div class="view-once-pill" style="border-color:#38bdf8; color:#38bdf8;" onclick="unlockSecretNote(this, '${m.secretNoteCipher}')">🔐 رسالة مقفولة بكلمة سر (اضغط للفتح)</div>`;
  } else {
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
      fileHTML = `<a href="${m.file.dataUrl}" download="${m.file.name}" class="file-attachment"><span class="file-icon">📄</span><div class="file-details"><span class="file-name">${m.file.name}</span><span class="file-size">${m.file.size || ""} • تنزيل ⬇</span></div></a>`;
    }

    const textMarkup = plainText
      ? (m.fx === "spoiler"
          ? `<div class="msg-text spoiler-text" onclick="this.classList.toggle('revealed')" title="اضغط لإظهار الحبر السري">${plainText}</div>`
          : `<div class="msg-text">${plainText}</div>`)
      : "";

    bodyHTML = `
      ${pollHTML ? pollHTML : textMarkup}
      ${m.image ? `<img src="${m.image}" class="msg-img" loading="lazy" onclick="window.open(this.src)">` : ""}
      ${fileHTML}
      ${m.audio ? `<audio controls src="${m.audio}" class="msg-audio"></audio>` : ""}
    `;
  }

  const safeText = (m.isViewOnce ? "رسالة لمرة واحدة" : (plainText || m.file?.name || "")).replace(/'/g, "\\'").replace(/"/g, "&quot;");
  const safeName = (m.senderName || "").replace(/'/g, "\\'");

  const wrapper = document.createElement("div");
  wrapper.id = `msg_${id}`;
  wrapper.className = `msg-wrapper ${isMe ? "me" : "other"}`;
  wrapper.dataset.searchText = m.isViewOnce ? "" : `${m.senderName || ""} ${plainText || ""} ${m.file?.name || ""}`;
  wrapper.innerHTML = `
    <div class="chat-msg-avatar">${renderAvatar(senderAvatar)}</div>
    <div class="msg-row">
      <div class="msg-bubble">
        ${!isMe ? `<div class="msg-sender">${m.senderName}</div>` : ""}
        ${m.replyTo ? `<div class="quoted-msg"><strong>${m.replyTo.name}</strong>${plainReplyText}</div>` : ""}
        ${bodyHTML}
        ${reactHTML ? `<div class="reactions-bar">${reactHTML}</div>` : ""}
        <div class="msg-meta">${m.fx === "silent" ? "🔕 " : ""}${editedHTML}${ttlTagHTML}<span>${time}</span>${ticksHTML}</div>
      </div>
      <div class="msg-actions">
        <button type="button" class="act-btn" onclick="openReactMenu(event, '${id}')" title="رياكت">+😊</button>
        <button type="button" class="act-btn" onclick="setReply('${safeName}', '${safeText}')" title="رد">↩ رد</button>
        ${(isMe && plainText && !m.poll && !m.isViewOnce && !m.secretNoteCipher) ? `<button type="button" class="act-btn" onclick="startEditMsg('${id}')" title="تعديل">✏️</button>` : ""}
        ${(!activeDMUser && !m.isViewOnce) ? `<button type="button" class="act-btn" onclick="pinMessage('${id}')" title="تثبيت">📌</button>` : ""}
        ${(isMe || isRoomAdmin) ? `<button type="button" class="act-btn" onclick="deleteMsg('${id}')" title="حذف">🗑️</button>` : ""}
      </div>
    </div>`;
  return wrapper;
}

function subscribeToActiveMessages() {
  if (activeMessagesUnsub) { activeMessagesUnsub(); activeMessagesUnsub = null; }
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
            if (m.fx === "confetti") triggerConfettiRain();
            if (m.fx !== "silent") playPopSound();
            const plainForCinema = await decryptText(m.text, activeKey);
            if (plainForCinema) spawnDanmaku(m.senderName, plainForCinema);

            const notifPreview = m.isViewOnce
              ? "🔥 رسالة للعرض لمرة واحدة"
              : (plainForCinema || (m.image ? "🖼️ صورة جديدة" : (m.audio ? "🎤 رسالة صوتية" : "📎 ملف مرفق")));
            sendNativeNotification(m.senderName, notifPreview, m.fx === "silent");

            if (!wasAtBottom || document.hidden) { unreadCount++; updateUnreadUI(); }
          }
        }
      } else if (change.type === "modified" && existingEl) {
        existingEl.replaceWith(newEl);
      }

      if (!m.isSystem && m.senderId !== currentUser.id && !m.seenBy?.[currentUser.id] && !document.hidden) {
        updateDoc(getActiveMsgDoc(id), { [`seenBy.${currentUser.id}`]: { name: currentUser.name, avatar: currentUser.avatar, at: Date.now() } }).catch(() => {});
      }
    }

    if (!initialDone || wasAtBottom) { msgContainer.scrollTop = msgContainer.scrollHeight; clearUnread(); }
    initialDone = true;
  });
}

async function renderUsersSidebar() {
  const list = $("online-users-list");
  if (!list) return;
  const now = Date.now();
  let activeCount = 0;
  let typingUsers = [];
  let livePeekLine = "";

  // تقسيم الأعضاء إلى أونلاين وأوفلاين
  const onlineMembers = [];
  const offlineMembers = [];

  for (const [uid, u] of Object.entries(roomUsersMap)) {
    if (u.kicked) continue;
    const isOnline = (now - (u.lastActive || 0)) < 35000;
    if (isOnline) {
      activeCount++;
      onlineMembers.push([uid, u]);
    } else {
      offlineMembers.push([uid, u]);
    }
  }

  let html = `
    <button type="button" class="dm-switch-btn ${!activeDMUser ? "active" : ""}" onclick="switchToPublicRoom()">
      <span>🌐 الشات العام للغرفة</span>
      ${roomGeneralUnread > 0 ? `<span class="dm-unread-pill">${roomGeneralUnread}</span>` : ""}
    </button>
  `;

  // دالة مساعدة لرسم كارت العضو (سواء أونلاين أو أوفلاين)
  const buildMemberCard = async ([uid, u], isOnline) => {
    const isMe = uid === currentUser.id;
    if (isOnline && !activeDMUser && u.isTyping && !isMe) typingUsers.push(u.name);

    if (isOnline && !isMe && u.livePeekText) {
      if (!activeDMUser && u.livePeekTarget === "PUBLIC") {
        const decLive = await decryptText(u.livePeekText);
        if (decLive && !decLive.startsWith("🔒")) livePeekLine = `👁️ ${u.name} يكتب الآن: ${decLive}`;
      } else if (activeDMUser && uid === activeDMUser.id && u.livePeekTarget === currentUser.id) {
        const decLive = await decryptText(u.livePeekText, activeDMUser.key);
        if (decLive && !decLive.startsWith("🔒")) livePeekLine = `👁️ ${u.name} يكتب لك: ${decLive}`;
      }
    }

    const isSelectedDM = activeDMUser?.id === uid;
    const unreadDM = dmUnreadCounts[uid] || 0;

    let statusLabel = "";
    if (isOnline) {
      statusLabel = u.isTyping ? "✍️ يكتب..." : (u.customStatus || (isMe ? "أنت" : "متصل"));
    } else {
      statusLabel = "⚫ أوفلاين";
    }

    const dotStyle = isOnline ? "" : 'style="background:#64748b; box-shadow:none;"';
    const cardStyle = isOnline ? "" : 'style="opacity:0.65;"';
    const kickHTML = (isRoomAdmin && !isMe) ? `<button type="button" class="kick-btn" onclick="event.stopPropagation(); kickMember('${uid}', '${u.name}')">طرد</button>` : "";
    const dmActionHTML = !isMe ? `<button type="button" class="dm-btn-mini" onclick="event.stopPropagation(); openPrivateChat('${uid}')">💬 خاص</button>` : "";

    return `
      <div class="chat-item ${isSelectedDM ? "active-dm" : ""}" ${cardStyle} ${!isMe ? `onclick="openPrivateChat('${uid}')"` : ""}>
        <div class="avatar">${renderAvatar(u.avatar)}<div class="online-dot" ${dotStyle}></div></div>
        <div style="flex:1; min-width:0;">
          <div class="chat-name">${u.name} ${uid === roomSettings.adminId ? "👑" : ""} ${unreadDM > 0 ? `<span class="dm-unread-pill">${unreadDM}</span>` : ""}</div>
          <div class="chat-status">${statusLabel}</div>
        </div>
        <div style="display:flex; gap:4px; align-items:center;">${dmActionHTML}${kickHTML}</div>
      </div>`;
  };

  // عرض الأعضاء الأونلاين أولاً
  if (onlineMembers.length > 0) {
    html += `<div style="font-size:11px; color:#22c55e; font-weight:700; margin:8px 4px 4px;">🟢 متواجدون الآن (${onlineMembers.length})</div>`;
    for (const member of onlineMembers) {
      html += await buildMemberCard(member, true);
    }
  }

  // عرض الأعضاء الأوفلاين تحتهم
  if (offlineMembers.length > 0) {
    html += `<div style="font-size:11px; color:#94a3b8; font-weight:700; margin:12px 4px 4px;">⚫ أوفلاين (${offlineMembers.length})</div>`;
    for (const member of offlineMembers) {
      html += await buildMemberCard(member, false);
    }
  }

  list.innerHTML = html;

  const peekBanner = $("live-peek-banner");
  if (peekBanner) {
    peekBanner.style.display = livePeekLine ? "block" : "none";
    peekBanner.textContent = livePeekLine;
  }

  const totalPendingDMs = Object.values(dmUnreadCounts).reduce((a, b) => a + b, 0);
  $("mob-online-badge").textContent = totalPendingDMs > 0 ? `${activeCount} (${totalPendingDMs}💬)` : activeCount;

  const sub = $("status-subtitle");
  if (activeDMUser) {
    const target = roomUsersMap[activeDMUser.id];
    const targetOnline = target && (now - (target.lastActive || 0)) < 35000;
    const isTypingToMe = targetOnline && target?.dmTypingTo === currentUser.id;
    sub.textContent = isTypingToMe
      ? `✍️ ${activeDMUser.name} يكتب لك خاص...`
      : (targetOnline ? `🟢 متصل الآن • تشفير خاص` : `⚫ أوفلاين • ستصله رسالتك كإشعار`);
    sub.style.color = isTypingToMe ? "#d8b4fe" : (targetOnline ? "#22c55e" : "#94a3b8");
  } else {
    sub.textContent = typingUsers.length ? `✍️ ${typingUsers.join(" و ")} يكتب...` : `● ${activeCount} أونلاين / ${onlineMembers.length + offlineMembers.length} عضو`;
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
    const banner = $("pinned-banner"), contentEl = $("pinned-content");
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
        if (u.kicked) { alert("🚫 تم استبعادك من الغرفة."); localStorage.removeItem("pulse_rooms_user"); window.location.href = window.location.pathname; return; }
        if (u.dmPing) {
          Object.entries(u.dmPing).forEach(([senderId, pingTs]) => {
            if (!lastProcessedDmPings[senderId]) lastProcessedDmPings[senderId] = pingTs;
            else if (pingTs > lastProcessedDmPings[senderId]) {
              lastProcessedDmPings[senderId] = pingTs;
              if (activeDMUser?.id !== senderId) {
                dmUnreadCounts[senderId] = (dmUnreadCounts[senderId] || 0) + 1;
                playPopSound();
                const senderName = roomUsersMap[senderId]?.name || "عضو في الغرفة";
                sendNativeNotification(senderName, "💬 أرسل لك رسالة خاصة جديدة", false);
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
// 8. تفعيل PWA وزرار تثبيت التطبيق
// ==========================================
let deferredInstallPrompt = null;
const headerInstallBtn = $("install-app-btn"), loginInstallBtn = $("login-install-btn");
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;

if (isIOS && !isStandalone) {
  if (headerInstallBtn) headerInstallBtn.style.display = "inline-flex";
  if (loginInstallBtn) loginInstallBtn.style.display = "block";
}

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
    alert("📲 لتثبيت التطبيق على آيفون/آيباد:\n1. اضغط على أيقونة المشاركة (⍗) في أسفل المتصفح.\n2. اختر 'إضافة إلى الصفحة الرئيسية'.");
  }
}

if (headerInstallBtn) headerInstallBtn.onclick = triggerAppInstall;
if (loginInstallBtn) loginInstallBtn.onclick = triggerAppInstall;
window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  if (headerInstallBtn) headerInstallBtn.style.display = "none";
  if (loginInstallBtn) loginInstallBtn.style.display = "none";
});