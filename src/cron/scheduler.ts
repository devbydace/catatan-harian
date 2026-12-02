import { Bot, InlineKeyboard } from "grammy";
import { eq, and } from "drizzle-orm";
import { db } from "../db/index.js";
import { users, attendances, salaryProfiles } from "../db/schema.js";
import {
  getTodayDate,
  getCurrentMonthPeriod,
  formatDisplayDate,
  isScheduledReminderDay,
  isPaydayOnDate,
} from "../lib/date.js";
import { getTodaySummary, getFamilyTodaySharedExpense } from "../bot/modules/finance.js";
import { calculateSalaryEstimation } from "../bot/modules/salary.js";
import { updateUserSettings } from "../bot/modules/user.js";
import { formatRupiah } from "../lib/money-parser.js";
import { escapeHtml, getAttendanceBadge } from "../lib/format.js";
import { toZonedTime } from "date-fns-tz";
import { format } from "date-fns";

/**
 * Mengirimkan pengingat absensi pagi jika user belum absen.
 * Dilengkapi idempotensi harian (lastMorningReminderDate) & filter hari kerja per user.
 */
export async function sendMorningAttendanceReminders(
  bot: Bot,
  forceWindow: boolean = false
): Promise<number> {
  const allUsers = await db.select().from(users);
  let sentCount = 0;

  for (const u of allUsers) {
    if (u.settings?.reminderAttendanceMorning === false) continue;

    const tz = u.timezone || "Asia/Jakarta";
    const zonedNow = toZonedTime(new Date(), tz);
    const today = getTodayDate(tz);

    if (!isScheduledReminderDay(zonedNow, u.settings?.reminderDays || "all")) {
      continue;
    }

    if (u.settings?.lastMorningReminderDate === today) {
      continue;
    }

    const currentTimeStr = format(zonedNow, "HH:mm");
    const targetReminderTime = u.settings?.reminderAttendanceTime || "07:30";

    if (forceWindow || currentTimeStr === targetReminderTime) {
      const existing = await db
        .select()
        .from(attendances)
        .where(and(eq(attendances.userId, u.id), eq(attendances.workDate, today)))
        .limit(1);

      if (existing.length === 0) {
        const kb = new InlineKeyboard()
          .text("✅ Berangkat Kerja", "act:berangkat")
          .text("🏖️ Tidak Masuk", "act:tidak_masuk");

        const html =
          `🌅 <b>Selamat Pagi, ${escapeHtml(u.firstName)}!</b>\n\n` +
          `Hari ini <b>${formatDisplayDate(today, tz)}</b>.\n` +
          `Apakah kamu berangkat kerja hari ini?\n\n` +
          `<i>Cukup tap tombol di bawah untuk mencatat:</i>`;

        try {
          await bot.api.sendMessage(u.telegramId, html, {
            parse_mode: "HTML",
            reply_markup: kb,
          });
          await updateUserSettings(u.id, { lastMorningReminderDate: today });
          sentCount++;
        } catch (err) {
          console.warn(`Gagal mengirim pengingat absen ke user ${u.telegramId}:`, err);
        }
      } else {
        await updateUserSettings(u.id, { lastMorningReminderDate: today });
      }
    }
  }

  return sentCount;
}

/**
 * Mengirimkan ringkasan malam (status absen + pengeluaran pribadi + gabungan keluarga hari ini).
 * Dilengkapi idempotensi harian (lastNightSummaryDate).
 */
export async function sendNightSummaryReminders(
  bot: Bot,
  forceWindow: boolean = false
): Promise<number> {
  const allUsers = await db.select().from(users);
  let sentCount = 0;

  for (const u of allUsers) {
    if (u.settings?.enableNightSummary === false) continue;

    const tz = u.timezone || "Asia/Jakarta";
    const zonedNow = toZonedTime(new Date(), tz);
    const today = getTodayDate(tz);

    if (u.settings?.lastNightSummaryDate === today) {
      continue;
    }

    const currentTimeStr = format(zonedNow, "HH:mm");
    const targetSummaryTime = u.settings?.dailySummaryTime || "21:00";

    if (forceWindow || currentTimeStr === targetSummaryTime) {
      const [summary, familySharedToday] = await Promise.all([
        getTodaySummary(u.id, tz),
        u.householdId
          ? getFamilyTodaySharedExpense(u.householdId, tz)
          : Promise.resolve(0),
      ]);

      if (
        summary.transactions.length > 0 ||
        summary.attendanceStatus !== "belum absen" ||
        familySharedToday > 0
      ) {
        let html =
          `🌙 <b>RINGKASAN MALAM HARI INI</b>\n` +
          `📅 ${formatDisplayDate(summary.today, tz)}\n\n` +
          `🚗 <b>Status Kehadiran:</b> ${getAttendanceBadge(summary.attendanceStatus)}\n` +
          `💸 <b>Pengeluaran Hari Ini:</b> ${formatRupiah(summary.totalExpense)}\n`;

        if (summary.totalIncome > 0) {
          html += `💵 <b>Pemasukan Hari Ini:</b> ${formatRupiah(summary.totalIncome)}\n`;
        }
        if (familySharedToday > 0) {
          html += `👨‍👩‍👧 <b>Pengeluaran Gabungan Keluarga:</b> ${formatRupiah(familySharedToday)}\n`;
        }

        const kb = new InlineKeyboard();
        if (u.householdId) {
          kb.text("👨‍👩‍👧 Ringkasan Keluarga", "act:keluarga");
        } else {
          kb.text("📊 Laporan Bulanan", "act:laporan");
        }
        kb.text("🏠 Dashboard", "act:dashboard");

        try {
          await bot.api.sendMessage(u.telegramId, html, {
            parse_mode: "HTML",
            reply_markup: kb,
          });
          await updateUserSettings(u.id, { lastNightSummaryDate: today });
          sentCount++;
        } catch (err) {
          console.warn(`Gagal mengirim rekap malam ke user ${u.telegramId}:`, err);
        }
      }
    }
  }

  return sentCount;
}

/**
 * Mengirimkan pengingat hari gajian masing-masing beserta tombol 1-tap Terima & Bagi Gaji.
 * Dilengkapi idempotensi bulanan (lastPaydayReminderMonth).
 */
export async function sendPaydayNotification(
  bot: Bot,
  forceWindow: boolean = false
): Promise<number> {
  const allUsers = await db.select().from(users);
  let sentCount = 0;

  for (const u of allUsers) {
    const tz = u.timezone || "Asia/Jakarta";
    const zonedNow = toZonedTime(new Date(), tz);
    const currentMonth = getCurrentMonthPeriod(tz);

    if (u.settings?.lastPaydayReminderMonth === currentMonth) {
      continue;
    }

    const currentTimeStr = format(zonedNow, "HH:mm");

    if (forceWindow || currentTimeStr === "08:00") {
      const [profile] = await db
        .select()
        .from(salaryProfiles)
        .where(eq(salaryProfiles.userId, u.id))
        .limit(1);

      if (profile && isPaydayOnDate(profile.payDay, zonedNow)) {
        const est = await calculateSalaryEstimation(u.id, currentMonth, tz);

        const html =
          `🎉 <b>SELAMAT HARI GAJIAN, ${escapeHtml(u.firstName)}!</b>\n\n` +
          `Hari ini adalah jadwal penerimaan gajimu (tanggal ${profile.payDay}).\n` +
          `💰 <b>Estimasi Gaji Bersih:</b> ${formatRupiah(est.netEstimatedSalary)}\n` +
          `📅 <b>Kehadiran Bulan Ini:</b> ${est.daysWorked} hari berangkat\n\n` +
          `<i>Tap tombol di bawah untuk langsung membagi gaji ke dompet pribadi, Kas Keluarga, dan Tabunganmu:</i>`;

        const kb = new InlineKeyboard();
        if (est.netEstimatedSalary > 0) {
          kb.text(
            `💸 Terima & Bagi Gaji (${formatRupiah(est.netEstimatedSalary)})`,
            `flow:split:preview:${est.netEstimatedSalary}:${est.periodMonth}`
          ).row();
        }
        kb.text("💰 Buka Menu Gaji & Tabungan", "act:gaji_hub");

        try {
          await bot.api.sendMessage(u.telegramId, html, {
            parse_mode: "HTML",
            reply_markup: kb,
          });
          await updateUserSettings(u.id, { lastPaydayReminderMonth: currentMonth });
          sentCount++;
        } catch (err) {
          console.warn(`Gagal mengirim pengingat gajian ke user ${u.telegramId}:`, err);
        }
      }
    }
  }

  return sentCount;
}

/**
 * Memulai runner scheduler berkala (setiap 60 detik) untuk mode lokal dev / long-polling
 */
export function startLocalScheduler(bot: Bot) {
  console.log("⏰ Scheduler lokal aktif (Absen 07:30, Gajian 08:00, Rekap Malam 21:00)");

  setInterval(async () => {
    try {
      await sendMorningAttendanceReminders(bot, false);
      await sendPaydayNotification(bot, false);
      await sendNightSummaryReminders(bot, false);
    } catch (err) {
      console.error("Error pada background scheduler:", err);
    }
  }, 60_000);
}
