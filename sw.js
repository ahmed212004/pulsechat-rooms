self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = { title: "PulseChat Rooms 💬", body: "لديك رسالة جديدة في الغرفة", url: "/" };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch (e) {}

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><rect width='40' height='40' rx='12' fill='%2338bdf8'/><path d='M10 20H14L17 13L22 27L25 20H30' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round' fill='none'/></svg>",
      vibrate: [200, 100, 200],
      tag: "pulsechat-bg",
      renotify: true,
      data: { url: data.url }
    })
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SHOW_NOTIF") {
    const { title, body, tag, url } = event.data;
    self.registration.showNotification(title, {
      body,
      vibrate: [200, 100, 200],
      tag: tag || "pulsechat-msg",
      renotify: true,
      data: { url: url || "/" }
    });
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) return client.focus();
      }
      if (clients.openWindow) return clients.openWindow(event.notification.data.url || "/");
    })
  );
});