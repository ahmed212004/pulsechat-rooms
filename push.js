import webpush from "web-push";

webpush.setVapidDetails(
  "mailto:admin@pulsechat.app",
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();

  const { subscriptions, title, body, url } = req.body;
  if (!Array.isArray(subscriptions) || !subscriptions.length) {
    return res.status(200).json({ sent: 0 });
  }

  const payload = JSON.stringify({ title, body, url });

  const results = await Promise.allSettled(
    subscriptions.map((sub) => webpush.sendNotification(sub, payload))
  );

  res.status(200).json({ sent: results.filter((r) => r.status === "fulfilled").length });
}