// crypto.js - وحدة التشفير للغرفة العامة والمحادثات الخاصة (DM)
let roomCryptoKey = null;
const dmKeysCache = new Map();
const decryptedCache = new Map();

export async function deriveEncryptionKey(roomCode, passcode) {
  decryptedCache.clear();
  dmKeysCache.clear();
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(`${roomCode}:${passcode}`),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  roomCryptoKey = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: enc.encode(`RoomSalt_${roomCode}_2026`), iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function getDmEncryptionKey(roomCode, passcode, uid1, uid2) {
  const pairId = [uid1, uid2].sort().join("__");
  if (dmKeysCache.has(pairId)) return dmKeysCache.get(pairId);

  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(`${roomCode}:${passcode}:DM:${pairId}`),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: enc.encode(`DMSalt_${pairId}_2026`), iterations: 60000, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  dmKeysCache.set(pairId, key);
  return key;
}

export async function hashPasscode(roomCode, passcode) {
  const data = new TextEncoder().encode(`VERIFY_${roomCode}_${passcode}`);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, "0")).join("");
}

export async function encryptText(plainText, customKey = null) {
  const activeKey = customKey || roomCryptoKey;
  if (!plainText || !activeKey) return plainText;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, activeKey, new TextEncoder().encode(plainText));
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(encrypted), iv.length);
  return "ENC:" + btoa(String.fromCharCode(...combined));
}

export async function decryptText(cipherText, customKey = null) {
  const activeKey = customKey || roomCryptoKey;
  if (!cipherText || !cipherText.startsWith("ENC:") || !activeKey) return cipherText;
  const cacheKey = customKey ? `DM_${cipherText}` : cipherText;
  if (decryptedCache.has(cacheKey)) return decryptedCache.get(cacheKey);
  try {
    const raw = Uint8Array.from(atob(cipherText.slice(4)), c => c.charCodeAt(0));
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, activeKey, raw.slice(12));
    const plain = new TextDecoder().decode(decrypted);
    decryptedCache.set(cacheKey, plain);
    return plain;
  } catch {
    return "🔒 [رسالة مشفرة]";
  }
}