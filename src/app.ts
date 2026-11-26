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
    // Kembalikan 200 OK ke Telegram agar antrean webhook tidak tersangkut retry loop 500
    return c.json({ ok: true, handledError: true }, 200);
  }
  return c.json({ status: "error", message: "Internal server error" }, 500);
});

// Endpoint Cron Trigger (kompatibel dengan Vercel Cron dengan jitter waktu maupun trigger eksternal)
const handleCron = async (c: any) => {
  const authHeader = c.req.header("Authorization") || c.req.query("key");
  const isVercelCron = c.req.header("x-vercel-cron") === "1";

  if (
    !isVercelCron &&
    env.WEBHOOK_SECRET &&
    authHeader !== `Bearer ${env.WEBHOOK_SECRET}` &&
    authHeader !== env.WEBHOOK_SECRET
  ) {
    return c.text("Unauthorized cron secret", 401);
  }

  const job = c.req.query("job");
  let morningSent = 0;
  let paydaySent = 0;
  let nightSent = 0;

  if (job === "morning") {
    morningSent = await sendMorningAttendanceReminders(bot, true);
  } else if (job === "payday") {
    paydaySent = await sendPaydayNotification(bot, true);
  } else if (job === "night") {
    nightSent = await sendNightSummaryReminders(bot, true);
  } else {
    // Fallback cerdas berdasarkan jam WIB saat ini bila dipanggil tanpa parameter ?job=
    const wibHour = toZonedTime(new Date(), env.DEFAULT_TIMEZONE).getHours();
    if (wibHour >= 5 && wibHour <= 10) {
      morningSent = await sendMorningAttendanceReminders(bot, true);
      paydaySent = await sendPaydayNotification(bot, true);
    } else if (wibHour >= 19 && wibHour <= 23) {
      nightSent = await sendNightSummaryReminders(bot, true);
    } else {
      morningSent = await sendMorningAttendanceReminders(bot, false);
      paydaySent = await sendPaydayNotification(bot, false);
      nightSent = await sendNightSummaryReminders(bot, false);
    }
  }

  return c.json({
    status: "success",
    job: job || "auto",
    sent: { morningSent, paydaySent, nightSent },
    executedAt: new Date().toISOString(),
  });
};

// Health check endpoint
const handleHealth = (c: any) => {
  return c.json({
    status: "ok",
    service: "bot-tele-daily",
    platform: "vercel",
    timestamp: new Date().toISOString(),
  });
};

app.get("/health", handleHealth);
app.get("/api/health", handleHealth);

const handleRoot = (c: any) => {
  if (c.req.query("job") || c.req.header("x-vercel-cron") === "1") {
    return handleCron(c);
  }
  return c.text("🤖 DailyWork Bot API is running!");
};

app.get("/", handleRoot);
app.get("/api", handleRoot);

app.get("/cron/reminders", handleCron);
app.get("/api/cron/reminders", handleCron);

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
