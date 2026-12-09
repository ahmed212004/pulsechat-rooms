importScripts("https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyDD0Sd9hCuALO6c92cOkM5WWnaJlJChuIk",
  authDomain: "pulsechatrooms.firebaseapp.com",
  projectId: "pulsechatrooms",
  storageBucket: "pulsechatrooms.firebasestorage.app",
  messagingSenderId: "638269212318",
  appId: "1:638269212318:web:817f3f51fe5a3c9ad8dd8f"
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title || "رسالة جديدة — PulseRooms";
  const options = {
    body: payload.notification?.body || "لديك رسالة جديدة في الغرفة",
    icon: "https://cdn-icons-png.flaticon.com/512/134/134914.png",
    badge: "https://cdn-icons-png.flaticon.com/512/134/134914.png"
  };
  self.registration.showNotification(title, options);
});