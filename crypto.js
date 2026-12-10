// crypto.js - وحدة التشفير السريع مع التخزين المؤقت (Cache)
let cryptoKey = null;
const decryptedCache = new Map();

export async function deriveEncryptionKey(roomCode, passcode) {
  decryptedCache.clear();
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(`${roomCode}:${passcode}`),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  cryptoKey = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: enc.encode(`RoomSalt_${roomCode}_2026`), iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function hashPasscode(roomCode, passcode) {
  const data = new TextEncoder().encode(`VERIFY_${roomCode}_${passcode}`);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, "0")).join("");
}

export async function encryptText(plainText) {
  if (!plainText || !cryptoKey) return plainText;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, new TextEncoder().encode(plainText));
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(encrypted), iv.length);
  return "ENC:" + btoa(String.fromCharCode(...combined));
}

export async function decryptText(cipherText) {
  if (!cipherText || !cipherText.startsWith("ENC:") || !cryptoKey) return cipherText;
  if (decryptedCache.has(cipherText)) return decryptedCache.get(cipherText);
  try {
    const raw = Uint8Array.from(atob(cipherText.slice(4)), c => c.charCodeAt(0));
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, cryptoKey, raw.slice(12));
    const plain = new TextDecoder().decode(decrypted);
    decryptedCache.set(cipherText, plain);
    return plain;
  } catch {
    return "🔒 [رسالة مشفرة]";
  }
}