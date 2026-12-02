import { Hono } from "hono";
import { webhookCallback } from "grammy";
import { toZonedTime } from "date-fns-tz";
import { createBot } from "./bot/bot.js";
import { env } from "./config/env.js";
import {
  sendMorningAttendanceReminders,
  sendPaydayNotification,
  sendNightSummaryReminders,
} from "./cron/scheduler.js";

export const bot = createBot();
export const app = new Hono();

// Logging middleware untuk pemantauan request di Vercel logs
app.use("*", async (c, next) => {
  console.log(`📥 [${c.req.method}] ${c.req.path}`);
  await next();
  console.log(`📤 [${c.req.method}] ${c.req.path} -> ${c.res.status}`);
});

// Global error handler agar tidak membocorkan stack trace atau membuat crash serverless
app.onError((err, c) => {
  console.error("❌ Global Hono Error:", err);
  if (c.req.path.includes("webhook")) {
    return c.json({ ok: true, handledError: true }, 200);
  }
  return c.json({ status: "error", message: "Internal server error" }, 500);
});

function isAuthorizedCron(c: any): boolean {
  const authHeader = c.req.header("Authorization") || c.req.query("key");
  const isVercelCron = c.req.header("x-vercel-cron") === "1";
  if (isVercelCron) return true;
  if (!env.WEBHOOK_SECRET) return true;
  return (
    authHeader === `Bearer ${env.WEBHOOK_SECRET}` || authHeader === env.WEBHOOK_SECRET
  );
}

// 1. Cron Pagi (07:30 WIB): Pengingat Absen Pagi + Cek Hari Gajian
const handleMorningCron = async (c: any) => {
  if (!isAuthorizedCron(c)) {
    return c.text("Unauthorized cron secret", 401);
  }
  const [morningSent, paydaySent] = await Promise.all([
    sendMorningAttendanceReminders(bot, true),
    sendPaydayNotification(bot, true),
  ]);
  return c.json({
    status: "success",
    job: "morning",
    sent: { morningSent, paydaySent },
    executedAt: new Date().toISOString(),
  });
};

// 2. Cron Malam (21:00 WIB): Rekap Harian Pribadi & Keluarga
const handleNightCron = async (c: any) => {
  if (!isAuthorizedCron(c)) {
    return c.text("Unauthorized cron secret", 401);
  }
  const nightSent = await sendNightSummaryReminders(bot, true);
  return c.json({
    status: "success",
    job: "night",
    sent: { nightSent },
    executedAt: new Date().toISOString(),
  });
};

// 3. Cron Fallback (kompatibilitas lama / trigger eksternal)
const handleAutoCron = async (c: any) => {
  if (!isAuthorizedCron(c)) {
    return c.text("Unauthorized cron secret", 401);
  }
  const job = c.req.query("job");
  if (job === "morning" || job === "payday") return handleMorningCron(c);
  if (job === "night") return handleNightCron(c);

  const wibHour = toZonedTime(new Date(), env.DEFAULT_TIMEZONE).getHours();
  if (wibHour >= 5 && wibHour <= 11) {
    return handleMorningCron(c);
  }
  if (wibHour >= 19 && wibHour <= 23) {
    return handleNightCron(c);
  }
  return c.json({ status: "skipped", wibHour, executedAt: new Date().toISOString() });
};

// Health check endpoint
const handleHealth = (c: any) => {
  return c.json({
    status: "ok",
    service: "bot-tele-daily",
    mode: "family-and-work",
    platform: "vercel",
    timestamp: new Date().toISOString(),
  });
};

app.get("/health", handleHealth);
app.get("/api/health", handleHealth);

const handleRoot = (c: any) => {
  if (c.req.query("job") || c.req.header("x-vercel-cron") === "1") {
    return handleAutoCron(c);
  }
  return c.text("🏠 DailyWork Family Bot API is running!");
};

app.get("/", handleRoot);
app.get("/api", handleRoot);

app.get("/cron/morning", handleMorningCron);
app.get("/api/cron/morning", handleMorningCron);
app.get("/cron/night", handleNightCron);
app.get("/api/cron/night", handleNightCron);
app.get("/cron/reminders", handleAutoCron);
app.get("/api/cron/reminders", handleAutoCron);

// Telegram Webhook Handler (onTimeout: "return" mencegah HTTP 500 saat cold-start lambat)
const grammyWebhook = webhookCallback(bot, "hono", {
  secretToken: env.WEBHOOK_SECRET,
  timeoutMilliseconds: 25_000,
  onTimeout: "return",
});

const safeWebhookHandler = async (c: any) => {
  try {
    return await grammyWebhook(c);
  } catch (err) {
    console.error("❌ Error pada webhook handler:", err);
    return c.json({ ok: true }, 200);
  }
};

app.post("/webhook", safeWebhookHandler);
app.post("/api/webhook", safeWebhookHandler);
app.post("/api", safeWebhookHandler);

export default app;
