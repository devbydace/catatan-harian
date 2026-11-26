import { Bot, InputFile, InlineKeyboard } from "grammy";
import { autoRetry } from "@grammyjs/auto-retry";
import { limit } from "@grammyjs/ratelimiter";
import { eq, and } from "drizzle-orm";
import { env, isUserAllowed } from "../config/env.js";
import { db } from "../db/index.js";
import { categories, wallets, transactions } from "../db/schema.js";
import {
  getOrCreateUser,
  updateUserDefaultWallet,
  updateUserSettings,
  createCustomCategory,
} from "./modules/user.js";
import { safeAnswerCallback, safeEditMessageHtml } from "./helpers.js";
import {
  getMainMenuKeyboard,
  getDashboardKeyboard,
  getTidakMasukKeyboard,
  getStatusAbsenTanggalKeyboard,
  getBackdateAttendanceKeyboard,
  getOngkosBerangkatKeyboard,
  getTransactionActionKeyboard,
  getRecentTransactionsKeyboard,
  getMonthNavigationKeyboard,
  getFlowTypeKeyboard,
  getFlowCategoryKeyboard,
  getFlowAmountKeyboard,
  getFlowWalletKeyboard,
  getAdjustWalletSelectKeyboard,
  getAdjustWalletAmountKeyboard,
  getTransferFromKeyboard,
  getTransferToKeyboard,
  getTransferAmountKeyboard,
  getSetGajiBaseKeyboard,
  getSetGajiAllowanceKeyboard,
  getSetGajiPaydayKeyboard,
  getSetGajiDeductionKeyboard,
  getClaimSalaryWalletKeyboard,
  getBudgetCategoryKeyboard,
  getBudgetAmountKeyboard,
  getSettingsKeyboard,
} from "./keyboards.js";
import {
  createQuickTransaction,
  getUserBalances,
  adjustWalletBalance,
  getTodaySummary,
  getRecentTransactions,
  updateTransactionCategory,
  deleteTransaction,
  transferFunds,
  getMonthlyCategoryReport,
  generateTransactionsCsv,
} from "./modules/finance.js";
import {
  logAttendance,
  getAttendanceMonthSummary,
  logTransportCost,
} from "./modules/attendance.js";
import {
  calculateSalaryEstimation,
  updateSalaryProfile,
  recordSalaryPayout,
} from "./modules/salary.js";
import {
  getBudgetSummary,
  setCategoryBudget,
  checkBudgetAlert,
} from "./modules/budget.js";
import { parseQuickTransaction, formatRupiah } from "../lib/money-parser.js";
import {
  getTodayDate,
  getRelativeDate,
  formatDisplayDate,
  formatPeriodLabel,
  getCurrentMonthPeriod,
  buildAttendanceCalendarGrid,
} from "../lib/date.js";
import {
  escapeHtml,
  getWalletIcon,
  getAttendanceBadge,
  getReminderDaysLabel,
  renderProgressBar,
} from "../lib/format.js";

export const BOT_COMMANDS = [
  { command: "menu", description: "🎛️ Buka Dashboard Menu Lengkap" },
  { command: "saldo", description: "💳 Cek & Sesuaikan Saldo Dompet" },
  { command: "hariini", description: "📊 Ringkasan Keuangan & Absen Hari Ini" },
  { command: "riwayat", description: "🧾 Lihat & Hapus Transaksi Terakhir" },
  { command: "gaji", description: "💼 Info, Klaim & Estimasi Gaji" },
  { command: "rekapabsen", description: "📅 Kalender & Absen Susulan" },
  { command: "budget", description: "🎯 Cek & Atur Anggaran Kategori" },
  { command: "laporan", description: "📈 Laporan Bulanan per Kategori" },
  { command: "pengaturan", description: "⚙️ Dompet Default, Pengingat & Kategori" },
  { command: "export", description: "📁 Unduh Transaksi (Excel/CSV)" },
  { command: "bantuan", description: "📖 Panduan Penggunaan" },
];

/**
 * Helper menyusun teks HTML Dashboard Utama (seluruh query berjalan paralel)
 */
async function buildDashboardHtml(userId: number, timezone: string): Promise<string> {
  const [summary, balancesRes, est] = await Promise.all([
    getTodaySummary(userId, timezone),
    getUserBalances(userId),
    calculateSalaryEstimation(userId, undefined, timezone),
  ]);

  const paydayInfo =
    est.daysUntilPayday === 0
      ? "🎉 <b>Hari ini jadwal gajianmu!</b>"
      : `⏳ Gajian: <b>H-${est.daysUntilPayday}</b> (tgl ${est.payDay})`;

  let safeSpendLine = "";
  if (balancesRes.grandTotal > 0 && est.daysUntilPayday > 0) {
    const safePerDay = Math.floor(balancesRes.grandTotal / est.daysUntilPayday);
    safeSpendLine = `\n🛡️ <b>Batas Aman s/d Gajian:</b> ${formatRupiah(safePerDay)}/hari`;
  }

  return (
    `🎛️ <b>DASHBOARD UTAMA</b>\n` +
    `📅 ${formatDisplayDate(summary.today, timezone)}\n\n` +
    `🚗 <b>Status Absen:</b> ${getAttendanceBadge(summary.attendanceStatus)}\n` +
    `💰 <b>Total Saldo:</b> ${formatRupiah(balancesRes.grandTotal)}\n` +
    `💸 <b>Keluar Hari Ini:</b> ${formatRupiah(summary.totalExpense)}` +
    (summary.totalIncome > 0 ? ` | 💵 +${formatRupiah(summary.totalIncome)}` : "") +
    `\n💼 <b>Estimasi Gaji (${est.daysWorked} hadir):</b> ${formatRupiah(est.netEstimatedSalary)}\n` +
    `${paydayInfo}${safeSpendLine}\n\n` +
    `<i>Pilih tombol di bawah atau ketik langsung (mis. <code>kopi 18rb @ewallet</code>):</i>`
  );
}

async function buildSaldoView(userId: number, defaultWalletId?: number | null) {
  const { wallets: userWallets, grandTotal } = await getUserBalances(userId);
  let html = "💳 <b>SALDO DOMPET &amp; REKENING</b>\n\n";
  for (const w of userWallets) {
    const defBadge = w.id === defaultWalletId ? " <i>(Default)</i>" : "";
    html += `${getWalletIcon(w.type)} <b>${escapeHtml(w.name)}</b>${defBadge}: ${formatRupiah(w.balance)}\n`;
  }
  html += `\n━━━━━━━━━━━━━━━\n💰 <b>Total Saldo:</b> ${formatRupiah(grandTotal)}`;

  const kb = new InlineKeyboard()
    .text("⚖️ Sesuaikan Saldo", "flow:adj:start")
    .text("🔄 Pindah Saldo", "flow:tr:start")
    .row()
    .text("🔙 Menu Utama", "act:dashboard");

  return { html, kb };
}

async function buildTodayView(userId: number, timezone: string) {
  const summary = await getTodaySummary(userId, timezone);
  let html =
    `📊 <b>RINGKASAN HARI INI</b>\n` +
    `📅 ${formatDisplayDate(summary.today, timezone)}\n\n` +
    `🚗 <b>Status Kehadiran:</b> ${getAttendanceBadge(summary.attendanceStatus)}\n\n` +
    `💸 <b>Pengeluaran:</b> ${formatRupiah(summary.totalExpense)}\n` +
    `💵 <b>Pemasukan:</b> ${formatRupiah(summary.totalIncome)}\n\n`;

  if (summary.transactions.length > 0) {
    html += `📝 <b>Transaksi Hari Ini:</b>\n`;
    summary.transactions.forEach((tx, idx) => {
      const sign = tx.type === "income" ? "+" : tx.type === "transfer" ? "⇄ " : "-";
      const emoji = tx.categoryEmoji || (tx.type === "transfer" ? "🔄" : "📝");
      html += `${idx + 1}. ${emoji} ${escapeHtml(tx.note || "-")} (<i>${escapeHtml(tx.walletName)}</i>): <b>${sign}${formatRupiah(tx.amount)}</b>\n`;
    });
  } else {
    html += `<i>Belum ada transaksi yang dicatat hari ini.</i>`;
  }

  const kb = new InlineKeyboard()
    .text("💸 Catat Uang", "flow:catat:start")
    .text("🧾 Kelola / Hapus", "act:riwayat")
    .row()
    .text("🔙 Menu Utama", "act:dashboard");

  return { html, kb };
}

async function buildGajiView(userId: number, timezone: string) {
  const est = await calculateSalaryEstimation(userId, undefined, timezone);

  let html = `💼 <b>INFO &amp; ESTIMASI GAJI (${formatPeriodLabel(est.periodMonth)})</b>\n\n`;
  html += `• Tipe Gaji: <b>${est.payType === "daily" ? "Upah Harian" : "Gaji Bulanan (Utuh)"}</b>\n`;
  html += `• Hari Berangkat Kerja: <b>${est.daysWorked} hari</b>\n`;
  html += `• Gaji/Upah Pokok: <b>${formatRupiah(est.totalBase)}</b>\n`;

  if (est.allowancePerWorkDay > 0) {
    html += `• Tunjangan Harian (${formatRupiah(est.allowancePerWorkDay)}/hari): <b>+${formatRupiah(
      est.totalAllowance
    )}</b>\n`;
  }

  if (est.totalDeductions > 0) {
    html += `• Potongan Rutin: <b>-${formatRupiah(est.totalDeductions)}</b>\n`;
  }

  html += `• Jadwal Gajian: <b>Tanggal ${est.payDay}</b> (${
    est.daysUntilPayday === 0 ? "Hari ini! 🎉" : `H-${est.daysUntilPayday}`
  })\n`;
  html += `━━━━━━━━━━━━━━━\n`;
  html += `💰 <b>Estimasi Gaji Bersih: ${formatRupiah(est.netEstimatedSalary)}</b>\n\n`;
  html += `<i>Gaji pokok bulanan dihitung utuh, ditambah tunjangan per hari berangkat kerja.</i>`;

  const kb = new InlineKeyboard();
  if (est.netEstimatedSalary > 0) {
    kb.text(
      `💰 Catat Gaji Masuk (${formatRupiah(est.netEstimatedSalary)})`,
      `flow:gaji:claim:${est.netEstimatedSalary}:${est.periodMonth}`
    ).row();
  }
  kb.text("⚙️ Atur Pokok & Tunjangan", "flow:setgaji:start")
    .text("➖ Potongan Rutin", "flow:sg:ded:start")
    .row()
    .text("🔙 Menu Utama", "act:dashboard");

  return { html, kb };
}

async function buildRekapAbsenView(userId: number, periodMonth: string) {
  const summary = await getAttendanceMonthSummary(userId, periodMonth);
  const grid = buildAttendanceCalendarGrid(periodMonth, summary.statusByDate);

  let html = `📅 <b>KALENDER &amp; REKAP KEHADIRAN</b>\n`;
  html += `Periode: <b>${formatPeriodLabel(periodMonth)}</b>\n\n`;
  html += `<pre>${escapeHtml(grid)}</pre>\n`;
  html += `<i>Ket: ✓=Berangkat | L=Libur | I=Izin | S=Sakit | C=Cuti | ·=Belum</i>\n\n`;
  html += `🚗 Berangkat: <b>${summary.berangkat} hari</b> | 🏖️ Libur: <b>${summary.libur}</b>\n`;
  html += `📝 Izin: <b>${summary.izin}</b> | 🤒 Sakit: <b>${summary.sakit}</b> | ✈️ Cuti: <b>${summary.cuti}</b>\n`;

  if (summary.totalTransportCost > 0) {
    html += `🛵 Total Ongkos Tercatat: <b>${formatRupiah(summary.totalTransportCost)}</b>\n`;
  }

  const kb = getMonthNavigationKeyboard("act:rekapabsen", periodMonth, [
    { label: "📅 Absen Susulan / Koreksi Tgl", data: "flow:abs:menu" },
  ]);

  return { html, kb };
}

async function buildLaporanView(userId: number, periodMonth: string, timezone: string) {
  const report = await getMonthlyCategoryReport(userId, periodMonth, timezone);
  const netIcon = report.netSavings >= 0 ? "📈" : "📉";

  let html = `📊 <b>LAPORAN KEUANGAN (${formatPeriodLabel(report.periodMonth)})</b>\n\n`;
  html += `💵 <b>Total Pemasukan:</b> ${formatRupiah(report.totalIncome)}\n`;
  html += `💸 <b>Total Pengeluaran:</b> ${formatRupiah(report.totalExpense)}\n`;
  html += `${netIcon} <b>Selisih Bersih:</b> ${formatRupiah(report.netSavings)}\n`;
  html += `📝 <b>Jumlah Transaksi:</b> ${report.transactionCount}\n\n`;

  if (report.categories.length > 0) {
    html += `📂 <b>Rincian Pengeluaran per Kategori:</b>\n`;
    for (const cat of report.categories) {
      html += `• ${cat.emoji} <b>${escapeHtml(cat.name)}</b>: ${formatRupiah(cat.amount)} (${cat.percentage}%)\n`;
    }
  } else {
    html += `<i>Belum ada transaksi pengeluaran di periode ini.</i>\n`;
  }

  const kb = getMonthNavigationKeyboard("act:laporan", periodMonth, [
    { label: "🧾 Riwayat", data: "act:riwayat" },
    { label: "📁 Unduh CSV", data: `act:export:${periodMonth}` },
  ]);

  return { html, kb };
}

async function buildRiwayatView(userId: number, timezone: string) {
  const recent = await getRecentTransactions(userId, 8, timezone);

  let html = `🧾 <b>RIWAYAT TRANSAKSI TERAKHIR</b>\n\n`;
  if (recent.length === 0) {
    html += `<i>Belum ada transaksi tercatat.</i>`;
  } else {
    recent.forEach((tx, idx) => {
      const sign =
        tx.type === "income"
          ? "+"
          : tx.type === "expense"
          ? "-"
          : tx.type === "transfer"
          ? "⇄ "
          : "⚖️ ";
      const walletLabel =
        tx.type === "transfer" && tx.toWalletName
          ? `${tx.walletName} → ${tx.toWalletName}`
          : tx.walletName;
      const badge = tx.categoryEmoji || (tx.type === "transfer" ? "🔄" : tx.type === "adjustment" ? "⚖️" : "📝");
      html +=
        `<b>#${idx + 1}</b> [${tx.dateStr}] ${badge} ${escapeHtml(tx.note || "-")}\n` +
        `   <i>${escapeHtml(walletLabel)}</i> • <b>${sign}${formatRupiah(tx.amount)}</b>\n`;
    });
    html += `\n<i>Klik tombol nomor di bawah untuk menghapus transaksi yang salah:</i>`;
  }

  const kb = getRecentTransactionsKeyboard(recent);
  return { html, kb };
}

async function buildBudgetView(userId: number, timezone: string) {
  const currentMonth = getCurrentMonthPeriod(timezone);
  const summary = await getBudgetSummary(userId, currentMonth, timezone);

  let html = `🎯 <b>STATUS ANGGARAN (${formatPeriodLabel(currentMonth)})</b>\n\n`;
  if (summary.budgets.length === 0) {
    html +=
      `<i>Belum ada anggaran kategori yang diatur.</i>\n\n` +
      `💡 Tap tombol di bawah untuk menentukan batas pengeluaran bulanan (misal Makan &amp; Minum: Rp1.500.000).`;
  } else {
    for (const b of summary.budgets) {
      const bar = renderProgressBar(b.percentage, 8);
      const statusIcon = b.isOverBudget ? "🚨" : b.percentage >= 80 ? "⚠️" : "✅";
      html +=
        `${b.emoji} <b>${escapeHtml(b.name)}</b>\n` +
        `<code>[${bar}]</code> ${b.percentage}%\n` +
        `💸 Terpakai: ${formatRupiah(b.spent)} / ${formatRupiah(b.budget)}\n` +
        `${statusIcon} Sisa: ${formatRupiah(b.remaining)}\n\n`;
    }
  }

  const kb = new InlineKeyboard()
    .text("🎯 Atur / Ubah Anggaran", "flow:bg:start")
    .text("🔙 Menu Utama", "act:dashboard");

  return { html, kb };
}

async function buildSettingsView(user: {
  id: number;
  defaultWalletId: number | null;
  settings: any;
}) {
  const userWallets = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, user.id), eq(wallets.isArchived, false)));

  const defWallet =
    userWallets.find((w) => w.id === user.defaultWalletId) || userWallets[0];

  const morningOn = user.settings?.reminderAttendanceMorning !== false;
  const nightOn = user.settings?.enableNightSummary !== false;
  const daysLabel = getReminderDaysLabel(user.settings?.reminderDays);

  const html =
    `⚙️ <b>PENGATURAN PENGGUNA</b>\n\n` +
    `💳 <b>Dompet Default:</b> ${defWallet ? `${getWalletIcon(defWallet.type)} ${escapeHtml(defWallet.name)}` : "-"}\n` +
    `<i>(Dipakai otomatis untuk input cepat tanpa @tag dan ongkos absen)</i>\n\n` +
    `🌅 <b>Pengingat Absen Pagi (07:30 WIB):</b> ${morningOn ? "Aktif ✅" : "Nonaktif 🔕"}\n` +
    `📅 <b>Jadwal Hari Pengingat:</b> ${daysLabel}\n` +
    `🌙 <b>Rekap Malam Otomatis (21:00 WIB):</b> ${nightOn ? "Aktif ✅" : "Nonaktif 🔕"}\n\n` +
    `<i>Klik tombol di bawah untuk menyesuaikan preferensimu:</i>`;

  const kb = getSettingsKeyboard(morningOn, nightOn);
  return { html, kb };
}

function parseFlexibleMoneyInput(rawText: string): { amount: number | null; allowZero: boolean } {
  const clean = rawText.trim();
  if (clean === "0" || /^rp\.?\s*0$/i.test(clean)) {
    return { amount: 0, allowZero: true };
  }
  const parsed = parseQuickTransaction(`nominal ${clean}`);
  return { amount: parsed ? parsed.amount : null, allowZero: false };
}

export function createBot() {
  const bot = new Bot(env.BOT_TOKEN);

  // 1. Auto-retry jika terkena rate limit Telegram (Error 429)
  bot.api.config.use(autoRetry());

  // 2. Global Error Boundary (wajib di mode Webhook karena bot.catch hanya aktif pada long-polling!)
  bot.use(async (ctx, next) => {
    try {
      await next();
    } catch (err) {
      console.error("❌ Error pada handler bot:", err);
      if (ctx.callbackQuery) {
        await safeAnswerCallback(
          ctx,
          "⚠️ Terjadi kendala sesaat, silakan coba lagi.",
          true
        );
      } else if (ctx.chat?.type === "private") {
        await ctx
          .reply("⚠️ Maaf, terjadi gangguan sesaat. Silakan coba ulangi perintahmu.")
          .catch(() => {});
      }
    }
  });

  // 3. Rate limiter ramah-GUI (longgar untuk tap tombol cepat, ketat untuk spam teks)
  bot.use(
    limit({
      timeFrame: 1000,
      limit: 6,
      onLimitExceeded: async (ctx) => {
        if (ctx.callbackQuery) {
          await safeAnswerCallback(ctx, "⏳ Terlalu cepat, tunggu sebentar...");
        } else {
          await ctx.reply("⚠️ Santai sejenak! Terlalu banyak pesan dalam satu detik.");
        }
      },
      keyGenerator: (ctx) => ctx.from?.id.toString(),
    })
  );

  // 4. Middleware Keamanan: Hanya izinkan Private Chat
  bot.use(async (ctx, next) => {
    if (ctx.chat && ctx.chat.type !== "private") {
      await ctx.reply(
        "🔒 Demi keamanan dan privasi finansial, bot ini hanya dapat digunakan di Private Chat."
      );
      return;
    }
    return next();
  });

  // 5. Middleware Whitelist & Inisialisasi User
  bot.use(async (ctx, next) => {
    if (!ctx.from) return;

    if (!isUserAllowed(ctx.from.id)) {
      if (ctx.callbackQuery) {
        await safeAnswerCallback(ctx, "⛔ Akses ditolak.", true);
      } else {
        await ctx.reply("⛔ Maaf, Anda tidak memiliki akses untuk menggunakan bot ini.");
      }
      return;
    }

    const user = await getOrCreateUser(ctx.from);
    (ctx as any).dbUser = user;
    return next();
  });

  // ===========================================================================
  // COMMAND HANDLERS
  // ===========================================================================

  bot.command("start", async (ctx) => {
    const user = (ctx as any).dbUser;
    const html = await buildDashboardHtml(user.id, user.timezone);

    await ctx.reply(html, {
      parse_mode: "HTML",
      reply_markup: getDashboardKeyboard(),
    });

    await ctx.reply("💡 Menu keyboard tombol cepat juga tersedia di bawah layar kamu:", {
      reply_markup: getMainMenuKeyboard(),
    });
  });

  bot.command("menu", async (ctx) => {
    const user = (ctx as any).dbUser;
    const html = await buildDashboardHtml(user.id, user.timezone);
    await ctx.reply(html, {
      parse_mode: "HTML",
      reply_markup: getDashboardKeyboard(),
    });
  });

  bot.command("saldo", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildSaldoView(user.id, user.defaultWalletId);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("hariini", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildTodayView(user.id, user.timezone);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("riwayat", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildRiwayatView(user.id, user.timezone);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("gaji", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildGajiView(user.id, user.timezone);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("rekapabsen", async (ctx) => {
    const user = (ctx as any).dbUser;
    const arg = ctx.match.trim();
    const periodMonth = /^\d{4}-\d{2}$/.test(arg) ? arg : getCurrentMonthPeriod(user.timezone);
    const { html, kb } = await buildRekapAbsenView(user.id, periodMonth);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("transfer", async (ctx) => {
    const user = (ctx as any).dbUser;
    const args = ctx.match.trim().split(/\s+/).filter(Boolean);

    if (args.length < 3) {
      const userWallets = await db
        .select()
        .from(wallets)
        .where(and(eq(wallets.userId, user.id), eq(wallets.isArchived, false)));

      await ctx.reply(
        "🔄 <b>PILIH DOMPET ASAL:</b>\n\nSilakan pilih dompet yang ingin dikurangi saldonya:",
        {
          parse_mode: "HTML",
          reply_markup: getTransferFromKeyboard(userWallets),
        }
      );
      return;
    }

    const rawAmount = args[0] || "";
    const fromWalletName = args[1] || "";
    const toWalletName = args[2] || "";

    const parsed = parseQuickTransaction(`transfer ${rawAmount}`);
    if (!parsed || parsed.amount <= 0) {
      await ctx.reply(
        "❌ Nominal transfer tidak valid. Contoh: <code>/transfer 100rb jago ewallet</code>",
        { parse_mode: "HTML" }
      );
      return;
    }

    try {
      const res = await transferFunds(user.id, fromWalletName, toWalletName, parsed.amount);
      const kb = new InlineKeyboard();
      if (res.transaction) {
        kb.text("🗑️ Batalkan (Undo)", `tx:delete:${res.transaction.id}`).row();
      }
      kb.text("💳 Cek Saldo", "act:saldo").text("🎛️ Menu Utama", "act:dashboard");

      await ctx.reply(
        `✅ <b>Transfer Saldo Berhasil!</b>\n\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(res.amount)}\n` +
          `📤 <b>Dari:</b> ${escapeHtml(res.fromName)}\n` +
          `📥 <b>Ke:</b> ${escapeHtml(res.toName)}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
    } catch (err: any) {
      await ctx.reply(`❌ ${escapeHtml(err?.message || "Gagal melakukan transfer.")}`);
    }
  });

  bot.command("setgaji", async (ctx) => {
    await ctx.reply(
      "⚙️ <b>PENGATURAN GAJI:</b>\n\nSilakan pilih gaji pokok bulanan atau upah harianmu:",
      {
        parse_mode: "HTML",
        reply_markup: getSetGajiBaseKeyboard(),
      }
    );
  });

  bot.command("budget", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildBudgetView(user.id, user.timezone);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("laporan", async (ctx) => {
    const user = (ctx as any).dbUser;
    const arg = ctx.match.trim();
    const targetMonth = /^\d{4}-\d{2}$/.test(arg) ? arg : getCurrentMonthPeriod(user.timezone);
    const { html, kb } = await buildLaporanView(user.id, targetMonth, user.timezone);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("pengaturan", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildSettingsView(user);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("export", async (ctx) => {
    const user = (ctx as any).dbUser;
    const arg = ctx.match.trim();
    const targetMonth = /^\d{4}-\d{2}$/.test(arg) ? arg : undefined;

    const csvText = await generateTransactionsCsv(user.id, targetMonth, user.timezone);
    const filename = targetMonth ? `transaksi-${targetMonth}.csv` : "semua-transaksi.csv";

    const buffer = Buffer.from(csvText, "utf-8");
    const inputFile = new InputFile(buffer, filename);

    await ctx.replyWithDocument(inputFile, {
      caption: `📁 <b>Export Transaksi Selesai!</b>\nPeriode: <b>${targetMonth ? formatPeriodLabel(targetMonth) : "Semua Waktu"}</b>\nFile siap dibuka di Microsoft Excel atau Google Sheets.`,
      parse_mode: "HTML",
    });
  });

  bot.command("bantuan", async (ctx) => {
    const help =
      `📖 <b>PANDUAN LENGKAP DAILYWORK BOT</b>\n\n` +
      `💡 <b>1. Pakai 100% Tombol (Tanpa Mengetik):</b>\n` +
      `• Tap <b>🎛️ Dashboard Menu Lengkap</b> untuk akses semua fitur.\n` +
      `• <b>⚖️ Sesuaikan Saldo:</b> atur saldo nyata di <b>Tunai</b>, <b>Bank Jago</b>, <b>E-Wallet</b>, dan <b>Lain-lain</b>.\n` +
      `• <b>💸 Catat Uang:</b> pilih kategori &amp; nominal cepat atau tap <b>✏️ Nominal &amp; Catatan Bebas</b>.\n` +
      `• <b>📅 Absen Susulan:</b> koreksi kehadiran kemarin/tanggal lalu dari menu Rekap Absen.\n` +
      `• <b>💰 Klaim Gaji 1-Tap:</b> catat gaji masuk ke rekening langsung dari menu Info Gaji.\n\n` +
      `⚡ <b>2. Ketik Cepat (Opsional):</b>\n` +
      `• <code>kopi susu 18rb @ewallet</code>\n` +
      `• <code>bensin 25k @jago</code>\n` +
      `• <code>+bonus proyek 750rb @jago</code>\n` +
      `• <code>kemarin parkir 5rb</code> <i>(otomatis tercatat tanggal kemarin)</i>\n` +
      `• <code>25/11 makan malam 35rb @tunai</code>`;

    const kb = new InlineKeyboard().text("🎛️ Buka Dashboard Utama", "act:dashboard");
    await ctx.reply(help, { parse_mode: "HTML", reply_markup: kb });
  });

  // ===========================================================================
  // MENU BUTTON, FORCE-REPLY CUSTOM INPUTS & NATURAL TEXT HANDLER
  // ===========================================================================

  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    const user = (ctx as any).dbUser;
    const today = getTodayDate(user.timezone);

    // 1. Reply Keyboard: Dashboard Menu Lengkap
    if (text === "🎛️ Dashboard Menu Lengkap") {
      const dashboardHtml = await buildDashboardHtml(user.id, user.timezone);
      await ctx.reply(dashboardHtml, {
        parse_mode: "HTML",
        reply_markup: getDashboardKeyboard(),
      });
      return;
    }

    // 2. Reply Keyboard: Berangkat Kerja
    if (text === "🚗 Berangkat Kerja") {
      const { isUpdate } = await logAttendance(user.id, today, "berangkat");
      const title = isUpdate
        ? "🔄 Status kehadiran diperbarui!"
        : "✅ Berhasil absen berangkat kerja!";

      await ctx.reply(
        `<b>${title}</b>\n📅 Tanggal: <b>${formatDisplayDate(today, user.timezone)}</b>\nStatus: <b>🚗 Berangkat Kerja</b>\n\n` +
          `Apakah ingin sekalian mencatat ongkos/bensin hari ini?`,
        {
          parse_mode: "HTML",
          reply_markup: getOngkosBerangkatKeyboard(today),
        }
      );
      return;
    }

    // 3. Reply Keyboard: Tidak Masuk
    if (text === "🏖️ Tidak Masuk") {
      await ctx.reply(
        `📅 Tanggal: <b>${formatDisplayDate(today, user.timezone)}</b>\nPilih keterangan tidak masuk kerja hari ini:`,
        {
          parse_mode: "HTML",
          reply_markup: getTidakMasukKeyboard(today),
        }
      );
      return;
    }

    // 4. Reply Keyboard: Catat Keuangan
    if (text === "💸 Catat Keuangan") {
      await ctx.reply(
        "💸 <b>PILIH JENIS TRANSAKSI:</b>\n\nSilakan pilih apakah ingin mencatat Pengeluaran atau Pemasukan:",
        {
          parse_mode: "HTML",
          reply_markup: getFlowTypeKeyboard(),
        }
      );
      return;
    }

    // 5. Reply Keyboard: Laporan Hari Ini
    if (text === "📊 Laporan Hari Ini") {
      const { html, kb } = await buildTodayView(user.id, user.timezone);
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
      return;
    }

    // 6. Reply Keyboard: Saldo Dompet
    if (text === "💳 Saldo Dompet") {
      const { html, kb } = await buildSaldoView(user.id, user.defaultWalletId);
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
      return;
    }

    // 7. Reply Keyboard: Info & Estimasi Gaji
    if (text === "💼 Info & Estimasi Gaji") {
      const { html, kb } = await buildGajiView(user.id, user.timezone);
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
      return;
    }

    // =========================================================================
    // 8. PENANGANAN BALASAN FORCE-REPLY UNTUK SEMUA INPUT CUSTOM
    // =========================================================================
    const replyTo = ctx.message.reply_to_message?.text || "";

    // 8A. Custom Nominal & Catatan pada Wizard Catat Uang: [CATAT:type:catId]
    if (replyTo.includes("[CATAT:")) {
      const match = replyTo.match(/\[CATAT:(expense|income):(\d+)\]/);
      const txType = (match?.[1] || "expense") as "expense" | "income";
      const catId = parseInt(match?.[2] || "0", 10);

      const prefix = txType === "income" ? "+" : "-";
      const cleanInput = text.replace(/^[+-]\s*/, "");
      const parsed = parseQuickTransaction(`${prefix}${cleanInput}`);

      if (!parsed || parsed.amount <= 0) {
        await ctx.reply(
          "❌ Nominal belum terbaca. Contoh ketik: <code>18rb kopi susu</code> atau <code>25.000 @jago</code>",
          { parse_mode: "HTML" }
        );
        return;
      }

      const [catRows, txResult] = await Promise.all([
        db.select().from(categories).where(eq(categories.id, catId)).limit(1),
        createQuickTransaction(user.id, parsed, user.defaultWalletId, user.timezone),
      ]);

      const chosenCat = catRows[0];
      if (chosenCat && txResult.transaction.categoryId !== chosenCat.id) {
        await updateTransactionCategory(txResult.transaction.id, user.id, chosenCat.id);
      }

      const finalNote =
        parsed.note === "Pengeluaran" || parsed.note === "Pemasukan"
          ? chosenCat?.name || parsed.note
          : parsed.note;

      if (finalNote !== txResult.transaction.note) {
        await db
          .update(transactions)
          .set({ note: finalNote })
          .where(eq(transactions.id, txResult.transaction.id));
      }

      const icon = txType === "income" ? "💰 <b>Pemasukan Tercatat!</b>" : "✅ <b>Pengeluaran Tercatat!</b>";
      let response =
        `${icon}\n\n` +
        `📝 <b>Catatan:</b> ${escapeHtml(finalNote)}\n` +
        `💵 <b>Nominal:</b> ${formatRupiah(parsed.amount)}\n` +
        `📂 <b>Kategori:</b> ${chosenCat ? `${chosenCat.emoji} ${escapeHtml(chosenCat.name)}` : escapeHtml(txResult.categoryName)}\n` +
        `💳 <b>Dompet:</b> ${escapeHtml(txResult.walletName)}`;

      if (txResult.isBackdated) {
        response += `\n📅 <b>Tanggal:</b> ${formatDisplayDate(txResult.effectiveDate, user.timezone)}`;
      }

      if (txType === "expense" && (chosenCat?.id || txResult.transaction.categoryId)) {
        const alert = await checkBudgetAlert(
          user.id,
          chosenCat?.id || txResult.transaction.categoryId!,
          txResult.effectiveDate.slice(0, 7),
          user.timezone
        );
        if (alert) response += `\n\n${alert}`;
      }

      await ctx.reply(response, {
        parse_mode: "HTML",
        reply_markup: getTransactionActionKeyboard(txResult.transaction.id),
      });
      return;
    }

    // 8B. Custom Penyesuaian Saldo Dompet: [ADJ:walletId]
    if (replyTo.includes("[ADJ:")) {
      const match = replyTo.match(/\[ADJ:(\d+)\]/);
      const walletId = parseInt(match?.[1] || "0", 10);
      const { amount, allowZero } = parseFlexibleMoneyInput(text);

      if (amount === null || (!allowZero && amount < 0)) {
        await ctx.reply(
          "❌ Nominal saldo tidak valid. Contoh: <code>1.250.000</code>, <code>450rb</code>, atau <code>0</code>.",
          { parse_mode: "HTML" }
        );
        return;
      }

      const adj = await adjustWalletBalance(user.id, walletId, amount);
      const kb = new InlineKeyboard();
      if (adj.transaction) {
        kb.text("🗑️ Batalkan Penyesuaian", `tx:delete:${adj.transaction.id}`).row();
      }
      kb.text("💳 Lihat Semua Saldo", "act:saldo").text("🎛️ Menu Utama", "act:dashboard");

      const deltaStr =
        adj.delta > 0 ? `+${formatRupiah(adj.delta)}` : formatRupiah(adj.delta);

      await ctx.reply(
        `✅ <b>Saldo Dompet Berhasil Disesuaikan!</b>\n\n` +
          `💳 <b>Dompet:</b> ${escapeHtml(adj.walletName)}\n` +
          `📊 <b>Saldo Sebelumnya:</b> ${formatRupiah(adj.previousBalance)}\n` +
          `💰 <b>Saldo Sekarang:</b> ${formatRupiah(adj.newBalance)}\n` +
          `⚖️ <b>Selisih Penyesuaian:</b> ${deltaStr}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 8C. Custom Nominal Transfer: [TR:fromId:toId]
    if (replyTo.includes("[TR:")) {
      const match = replyTo.match(/\[TR:(\d+):(\d+)\]/);
      const fromId = parseInt(match?.[1] || "0", 10);
      const toId = parseInt(match?.[2] || "0", 10);
      const parsed = parseQuickTransaction(`transfer ${text}`);

      if (!parsed || parsed.amount <= 0 || !fromId || !toId) {
        await ctx.reply("❌ Nominal transfer tidak valid. Contoh: <code>150rb</code> atau <code>500.000</code>", {
          parse_mode: "HTML",
        });
        return;
      }

      const [fromWRows, toWRows] = await Promise.all([
        db.select().from(wallets).where(eq(wallets.id, fromId)).limit(1),
        db.select().from(wallets).where(eq(wallets.id, toId)).limit(1),
      ]);
      const fromW = fromWRows[0];
      const toW = toWRows[0];

      const [tx] = await db
        .insert(transactions)
        .values({
          userId: user.id,
          walletId: fromId,
          toWalletId: toId,
          type: "transfer",
          amount: parsed.amount,
          note: `Transfer ${fromW?.name || ""} -> ${toW?.name || ""}`,
          source: "transfer",
        })
        .returning();

      const kb = new InlineKeyboard();
      if (tx) kb.text("🗑️ Batalkan (Undo)", `tx:delete:${tx.id}`).row();
      kb.text("💳 Cek Saldo", "act:saldo").text("🎛️ Menu Utama", "act:dashboard");

      await ctx.reply(
        `✅ <b>Transfer Saldo Berhasil!</b>\n\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(parsed.amount)}\n` +
          `📤 <b>Dari:</b> ${escapeHtml(fromW?.name || "-")}\n` +
          `📥 <b>Ke:</b> ${escapeHtml(toW?.name || "-")}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 8D. Custom Ongkos Berangkat Kerja: [ONGKOS:YYYY-MM-DD]
    if (replyTo.includes("[ONGKOS:")) {
      const match = replyTo.match(/\[ONGKOS:(\d{4}-\d{2}-\d{2})\]/);
      const workDate = match?.[1] || today;
      const parsed = parseQuickTransaction(`ongkos ${text}`);

      if (!parsed || parsed.amount <= 0) {
        await ctx.reply("❌ Nominal ongkos tidak valid. Contoh: <code>12rb</code> atau <code>18.000</code>", {
          parse_mode: "HTML",
        });
        return;
      }

      let walletToUse = user.defaultWalletId;
      if (parsed.walletName) {
        const userWallets = await db
          .select()
          .from(wallets)
          .where(and(eq(wallets.userId, user.id), eq(wallets.isArchived, false)));
        const matched = userWallets.find((w) =>
          w.name.toLowerCase().replace(/[-_ ]/g, "").includes(parsed.walletName!.replace(/[-_ ]/g, ""))
        );
        if (matched) walletToUse = matched.id;
      }

      const res = await logTransportCost(
        user.id,
        workDate,
        parsed.amount,
        walletToUse,
        user.timezone
      );

      const kb = res.transaction
        ? getTransactionActionKeyboard(res.transaction.id)
        : new InlineKeyboard().text("🎛️ Menu Utama", "act:dashboard");

      await ctx.reply(
        `✅ <b>Ongkos Berangkat Tercatat!</b>\n` +
          `📅 Tanggal: <b>${formatDisplayDate(workDate, user.timezone)}</b>\n` +
          `🛵 Biaya Ongkos: <b>${formatRupiah(parsed.amount)}</b>\n` +
          `💳 Dompet: <b>${escapeHtml(res.walletName)}</b>`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 8E. Custom Pilih Tanggal Absen Susulan: [ABSEN_TGL]
    if (replyTo.includes("[ABSEN_TGL]")) {
      const currentPeriod = getCurrentMonthPeriod(user.timezone);
      const [curYearStr, curMonthStr] = currentPeriod.split("-");
      let targetDate: string | null = null;

      if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        targetDate = text;
      } else if (/^\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?$/.test(text)) {
        const p = text.split(/[\/\-]/);
        const d = parseInt(p[0] || "0", 10);
        const m = parseInt(p[1] || "0", 10);
        const y = p[2] ? (p[2].length === 2 ? 2000 + parseInt(p[2], 10) : parseInt(p[2], 10)) : parseInt(curYearStr || "2026", 10);
        const maxD = new Date(y, m, 0).getDate();
        if (m >= 1 && m <= 12 && d >= 1 && d <= maxD) {
          targetDate = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        }
      } else if (/^\d{1,2}$/.test(text)) {
        const d = parseInt(text, 10);
        const y = parseInt(curYearStr || "2026", 10);
        const m = parseInt(curMonthStr || "1", 10);
        const maxD = new Date(y, m, 0).getDate();
        if (d >= 1 && d <= maxD) {
          targetDate = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        }
      }

      if (!targetDate) {
        await ctx.reply(
          "❌ Format tanggal tidak dikenali. Ketik angka tanggal bulan ini (mis. <code>15</code>) atau <code>20/11</code>.",
          { parse_mode: "HTML" }
        );
        return;
      }

      await ctx.reply(
        `📅 Tanggal dipilih: <b>${formatDisplayDate(targetDate, user.timezone)}</b>\n\nPilih status kehadiran untuk tanggal tersebut:`,
        {
          parse_mode: "HTML",
          reply_markup: getStatusAbsenTanggalKeyboard(targetDate),
        }
      );
      return;
    }

    // 8F. Custom Gaji Pokok, Tunjangan, Tanggal Gajian, & Potongan Rutin
    if (replyTo.includes("MASUKKAN GAJI POKOK CUSTOM")) {
      const parsed = parseQuickTransaction(`gaji ${text}`);
      const baseAmount = parsed?.amount || 0;
      if (baseAmount <= 0) {
        await ctx.reply(
          "❌ Nominal tidak valid. Contoh: <code>4.5jt</code>, <code>2.474.000</code>, atau <code>175rb harian</code>.",
          { parse_mode: "HTML" }
        );
        return;
      }
      const isDaily = text.toLowerCase().includes("harian") || text.toLowerCase().includes("hari");
      const payType = isDaily ? "daily" : "monthly";

      await ctx.reply(
        `✅ Gaji Pokok: <b>${formatRupiah(baseAmount)}</b> (${isDaily ? "Upah Harian" : "Gaji Bulanan"})\n\n` +
          `Langkah 2/3: Pilih atau masukkan uang makan/transport per hari berangkat:`,
        {
          parse_mode: "HTML",
          reply_markup: getSetGajiAllowanceKeyboard(baseAmount, payType),
        }
      );
      return;
    }

    if (replyTo.includes("MASUKKAN TUNJANGAN HARIAN CUSTOM")) {
      const match = replyTo.match(/\[(\d+):([a-z]+)\]/);
      const baseAmount = match ? parseInt(match[1] || "0", 10) : 0;
      const payType = match ? match[2] || "monthly" : "monthly";

      const { amount } = parseFlexibleMoneyInput(text);
      const allowance = amount !== null && amount >= 0 ? amount : 0;

      await ctx.reply(
        `✅ Tunjangan: <b>${formatRupiah(allowance)} / hari</b>\n\n` +
          `Langkah 3/3: Pilih tanggal penerimaan gaji:`,
        {
          parse_mode: "HTML",
          reply_markup: getSetGajiPaydayKeyboard(baseAmount, payType, allowance),
        }
      );
      return;
    }

    if (replyTo.includes("MASUKKAN TANGGAL GAJIAN CUSTOM")) {
      const match = replyTo.match(/\[(\d+):([a-z]+):(\d+)\]/);
      const baseAmount = match ? parseInt(match[1] || "0", 10) : 0;
      const payType = (match ? match[2] || "monthly" : "monthly") as "monthly" | "daily";
      const allowance = match ? parseInt(match[3] || "0", 10) : 0;

      let payDay = parseInt(text.replace(/\D/g, ""), 10);
      if (isNaN(payDay) || payDay < 1 || payDay > 31) {
        payDay = 25;
      }

      await updateSalaryProfile(user.id, {
        payType,
        baseAmount,
        allowancePerWorkDay: allowance,
        payDay,
      });

      const kb = new InlineKeyboard()
        .text("💼 Cek Estimasi Gaji", "act:gaji")
        .text("🎛️ Menu Utama", "act:dashboard");

      await ctx.reply(
        `✅ <b>Profil Gaji Berhasil Disimpan!</b>\n\n` +
          `• Tipe: <b>${payType === "daily" ? "Upah Harian" : "Gaji Bulanan"}</b>\n` +
          `• Pokok: <b>${formatRupiah(baseAmount)}</b>\n` +
          `• Tunjangan Hari Berangkat: <b>${formatRupiah(allowance)}/hari</b>\n` +
          `• Tanggal Gajian: <b>Tiap tanggal ${payDay}</b>`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    if (replyTo.includes("[POTONGAN_GAJI]")) {
      const { amount, allowZero } = parseFlexibleMoneyInput(text);
      if (amount === null || (!allowZero && amount < 0)) {
        await ctx.reply("❌ Nominal potongan tidak valid. Contoh: <code>150rb</code> atau <code>0</code>.", {
          parse_mode: "HTML",
        });
        return;
      }

      await updateSalaryProfile(user.id, { fixedDeductions: amount });
      const kb = new InlineKeyboard()
        .text("💼 Cek Info Gaji", "act:gaji")
        .text("🎛️ Menu Utama", "act:dashboard");

      await ctx.reply(
        `✅ <b>Potongan Rutin Bulanan Disimpan:</b> ${formatRupiah(amount)}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 8G. Custom Anggaran Kategori
    if (replyTo.includes("MASUKKAN ANGGARAN CUSTOM")) {
      const match = replyTo.match(/\[(\d+)\]/);
      const catId = match ? parseInt(match[1] || "0", 10) : 0;
      const { amount, allowZero } = parseFlexibleMoneyInput(text);

      if (amount === null || !catId || (!allowZero && amount < 0)) {
        await ctx.reply("❌ Nominal anggaran tidak valid. Contoh: <code>1.5jt</code> atau <code>750rb</code>.", {
          parse_mode: "HTML",
        });
        return;
      }

      const currentMonth = getCurrentMonthPeriod(user.timezone);
      await setCategoryBudget(user.id, catId, amount, currentMonth);
      const [cat] = await db.select().from(categories).where(eq(categories.id, catId)).limit(1);

      const kb = new InlineKeyboard()
        .text("🎯 Cek Status Anggaran", "act:budget")
        .text("🎛️ Menu Utama", "act:dashboard");

      const statusMsg =
        amount === 0
          ? `🗑️ Batas anggaran untuk ${cat?.emoji || "📁"} <b>${escapeHtml(cat?.name || "Kategori")}</b> telah dihapus.`
          : `✅ <b>Anggaran Bulanan Berhasil Disimpan!</b>\n\n` +
            `📂 Kategori: ${cat?.emoji || "📁"} <b>${escapeHtml(cat?.name || "Kategori")}</b>\n` +
            `🎯 Batas Anggaran: <b>${formatRupiah(amount)} / bulan</b>`;

      await ctx.reply(statusMsg, { parse_mode: "HTML", reply_markup: kb });
      return;
    }

    // 8H. Custom Tambah Kategori Baru: [ADDCAT:expense|income]
    if (replyTo.includes("[ADDCAT:")) {
      const match = replyTo.match(/\[ADDCAT:(expense|income)\]/);
      const kind = (match?.[1] || "expense") as "expense" | "income";

      const tokens = text.split(/\s+/).filter(Boolean);
      let emoji = kind === "income" ? "💵" : "🏷️";
      let catName = text;

      if (tokens.length >= 2 && tokens[0] && !/^[a-zA-Z0-9]+$/.test(tokens[0])) {
        emoji = tokens[0];
        catName = tokens.slice(1).join(" ");
      }

      if (!catName.trim()) {
        await ctx.reply("❌ Nama kategori tidak boleh kosong. Contoh: <code>☕ Nongkrong</code>", {
          parse_mode: "HTML",
        });
        return;
      }

      const created = await createCustomCategory(user.id, kind, emoji, catName);
      const kb = new InlineKeyboard()
        .text("💸 Catat Uang Sekarang", `flow:catat:type:${kind}`)
        .text("⚙️ Pengaturan", "act:settings");

      await ctx.reply(
        `✅ <b>Kategori Baru Ditambahkan!</b>\n\n` +
          `${created?.emoji || emoji} <b>${escapeHtml(created?.name || catName)}</b> (${
            kind === "income" ? "Pemasukan" : "Pengeluaran"
          })`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // =========================================================================
    // 9. NATURAL QUICK TRANSACTION PARSER (termasuk backdate "kemarin", "25/11")
    // =========================================================================
    const parsed = parseQuickTransaction(text);
    if (parsed) {
      const result = await createQuickTransaction(
        user.id,
        parsed,
        user.defaultWalletId,
        user.timezone
      );
      const isIncome = parsed.type === "income";
      const icon = isIncome ? "💰 <b>Pemasukan Tercatat!</b>" : "✅ <b>Pengeluaran Tercatat!</b>";

      let response =
        `${icon}\n\n` +
        `📝 <b>Catatan:</b> ${escapeHtml(parsed.note)}\n` +
        `💵 <b>Nominal:</b> ${formatRupiah(parsed.amount)}\n` +
        `📂 <b>Kategori:</b> ${escapeHtml(result.categoryName)}\n` +
        `💳 <b>Dompet:</b> ${escapeHtml(result.walletName)}`;

      if (result.isBackdated) {
        response += `\n📅 <b>Tanggal:</b> ${formatDisplayDate(result.effectiveDate, user.timezone)}`;
      }

      if (result.transaction.categoryId && parsed.type === "expense") {
        const alert = await checkBudgetAlert(
          user.id,
          result.transaction.categoryId,
          result.effectiveDate.slice(0, 7),
          user.timezone
        );
        if (alert) {
          response += `\n\n${alert}`;
        }
      }

      await ctx.reply(response, {
        parse_mode: "HTML",
        reply_markup: getTransactionActionKeyboard(result.transaction.id),
      });
      return;
    }

    // Fallback ramah jika pesan tidak mengandung nominal uang
    const kb = new InlineKeyboard().text("🎛️ Buka Dashboard Menu", "act:dashboard");
    await ctx.reply(
      `💡 Gunakan tombol menu di bawah, atau ketik catatan disertai nominal (contoh: <code>kopi 18rb @ewallet</code>):`,
      { parse_mode: "HTML", reply_markup: kb }
    );
  });

  // ===========================================================================
  // CALLBACK QUERY HANDLERS (Interaksi Tombol Inline)
  // ===========================================================================

  bot.on("callback_query:data", async (ctx) => {
    const data = ctx.callbackQuery.data;
    const user = (ctx as any).dbUser;
    const today = getTodayDate(user.timezone);

    // -------------------------------------------------------------------------
    // A. NAVIGASI DASHBOARD & VIEW UTAMA
    // -------------------------------------------------------------------------

    if (data === "act:dashboard") {
      await safeAnswerCallback(ctx);
      const html = await buildDashboardHtml(user.id, user.timezone);
      await safeEditMessageHtml(ctx, html, getDashboardKeyboard());
      return;
    }

    if (data === "act:berangkat") {
      const { isUpdate } = await logAttendance(user.id, today, "berangkat");
      const title = isUpdate
        ? "🔄 Status kehadiran diperbarui!"
        : "✅ Berhasil absen berangkat kerja!";

      await safeAnswerCallback(ctx, "Absen Berangkat Tercatat!");
      await safeEditMessageHtml(
        ctx,
        `<b>${title}</b>\n📅 Tanggal: <b>${formatDisplayDate(today, user.timezone)}</b>\nStatus: <b>🚗 Berangkat Kerja</b>\n\n` +
          `Apakah ingin sekalian mencatat ongkos/bensin hari ini?`,
        getOngkosBerangkatKeyboard(today)
      );
      return;
    }

    if (data === "act:tidak_masuk") {
      await safeAnswerCallback(ctx);
      await safeEditMessageHtml(
        ctx,
        `📅 Tanggal: <b>${formatDisplayDate(today, user.timezone)}</b>\nPilih keterangan tidak masuk kerja hari ini:`,
        getTidakMasukKeyboard(today)
      );
      return;
    }

    if (data === "act:saldo") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildSaldoView(user.id, user.defaultWalletId);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:riwayat") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildRiwayatView(user.id, user.timezone);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:gaji") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildGajiView(user.id, user.timezone);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:rekapabsen" || data.startsWith("act:rekapabsen:")) {
      await safeAnswerCallback(ctx);
      const periodMonth = data.startsWith("act:rekapabsen:")
        ? data.replace("act:rekapabsen:", "")
        : getCurrentMonthPeriod(user.timezone);
      const { html, kb } = await buildRekapAbsenView(user.id, periodMonth);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:laporan" || data.startsWith("act:laporan:")) {
      await safeAnswerCallback(ctx);
      const targetMonth = data.startsWith("act:laporan:")
        ? data.replace("act:laporan:", "")
        : getCurrentMonthPeriod(user.timezone);
      const { html, kb } = await buildLaporanView(user.id, targetMonth, user.timezone);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:export" || data.startsWith("act:export:")) {
      await safeAnswerCallback(ctx, "Menyiapkan file CSV...");
      const targetMonth = data.startsWith("act:export:")
        ? data.replace("act:export:", "")
        : getCurrentMonthPeriod(user.timezone);
      const csvText = await generateTransactionsCsv(user.id, targetMonth, user.timezone);
      const filename = `transaksi-${targetMonth}.csv`;

      const buffer = Buffer.from(csvText, "utf-8");
      const inputFile = new InputFile(buffer, filename);

      await ctx.replyWithDocument(inputFile, {
        caption: `📁 <b>Export Transaksi Selesai!</b>\nPeriode: <b>${formatPeriodLabel(targetMonth)}</b>\nFile dapat langsung dibuka di Excel atau Google Sheets.`,
        parse_mode: "HTML",
      });
      return;
    }

    if (data === "act:budget") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildBudgetView(user.id, user.timezone);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:settings") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildSettingsView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    // -------------------------------------------------------------------------
    // B. WIZARD CATAT UANG (flow:catat:*)
    // -------------------------------------------------------------------------

    if (data === "flow:catat:start") {
      await safeAnswerCallback(ctx);
      await safeEditMessageHtml(
        ctx,
        "💸 <b>CATAT UANG VIA TOMBOL</b>\n\nLangkah 1/4: Pilih tipe transaksi:",
        getFlowTypeKeyboard()
      );
      return;
    }

    if (data.startsWith("flow:catat:type:")) {
      await safeAnswerCallback(ctx);
      const type = data.replace("flow:catat:type:", "") as "expense" | "income";

      const userCats = await db
        .select()
        .from(categories)
        .where(
          and(
            eq(categories.userId, user.id),
            eq(categories.kind, type),
            eq(categories.isArchived, false)
          )
        );

      await safeEditMessageHtml(
        ctx,
        `Langkah 2/4: Pilih Kategori <b>${type === "expense" ? "Pengeluaran" : "Pemasukan"}</b>:`,
        getFlowCategoryKeyboard(type, userCats)
      );
      return;
    }

    if (data.startsWith("flow:catat:cat:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const type = parts[3] || "expense";
      const catId = parseInt(parts[4] || "0", 10);

      const [cat] = await db.select().from(categories).where(eq(categories.id, catId)).limit(1);

      await safeEditMessageHtml(
        ctx,
        `Langkah 3/4: Pilih Nominal untuk ${cat?.emoji || "📁"} <b>${escapeHtml(cat?.name || "Kategori")}</b>:`,
        getFlowAmountKeyboard(type, catId)
      );
      return;
    }

    if (data.startsWith("flow:catat:custom:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const type = parts[3] || "expense";
      const catId = parts[4] || "0";
      const [cat] = await db
        .select()
        .from(categories)
        .where(eq(categories.id, parseInt(catId, 10)))
        .limit(1);

      await ctx.reply(
        `✏️ <b>MASUKKAN NOMINAL &amp; CATATAN</b> [CATAT:${type}:${catId}]\n` +
          `Kategori: ${cat?.emoji || "📁"} <b>${escapeHtml(cat?.name || "-")}</b>\n\n` +
          `Balas pesan ini dengan nominal (boleh disertai catatan &amp; tag dompet):\n` +
          `• <code>18rb kopi susu</code>\n` +
          `• <code>32.500 makan siang @jago</code>\n` +
          `• <code>kemarin 15rb parkir</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:catat:amt:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const type = parts[3] || "expense";
      const catId = parseInt(parts[4] || "0", 10);
      const amount = parseInt(parts[5] || "0", 10);

      const userWallets = await db
        .select()
        .from(wallets)
        .where(and(eq(wallets.userId, user.id), eq(wallets.isArchived, false)));

      await safeEditMessageHtml(
        ctx,
        `Langkah 4/4: Simpan nominal <b>${formatRupiah(amount)}</b> ke dompet/rekening mana?`,
        getFlowWalletKeyboard(type, catId, amount, userWallets)
      );
      return;
    }

    if (data.startsWith("flow:catat:save:")) {
      const parts = data.split(":");
      const type = parts[3] as "expense" | "income";
      const catId = parseInt(parts[4] || "0", 10);
      const amount = parseInt(parts[5] || "0", 10);
      const walletId = parseInt(parts[6] || "0", 10);

      const [catRows, walletRows] = await Promise.all([
        db.select().from(categories).where(eq(categories.id, catId)).limit(1),
        db.select().from(wallets).where(eq(wallets.id, walletId)).limit(1),
      ]);
      const cat = catRows[0];
      const w = walletRows[0];

      const [created] = await db
        .insert(transactions)
        .values({
          userId: user.id,
          walletId,
          categoryId: catId,
          type,
          amount,
          note: cat?.name || (type === "income" ? "Pemasukan" : "Pengeluaran"),
          source: "chat",
        })
        .returning();

      await safeAnswerCallback(ctx, "Transaksi Berhasil Dicatat!");

      const icon = type === "income" ? "💰 <b>Pemasukan Tercatat!</b>" : "✅ <b>Pengeluaran Tercatat!</b>";
      let html =
        `${icon}\n\n` +
        `💵 <b>Nominal:</b> ${formatRupiah(amount)}\n` +
        `📂 <b>Kategori:</b> ${cat?.emoji || "📁"} ${escapeHtml(cat?.name || "-")}\n` +
        `💳 <b>Dompet:</b> ${escapeHtml(w?.name || "-")}`;

      if (type === "expense" && catId) {
        const alert = await checkBudgetAlert(
          user.id,
          catId,
          getCurrentMonthPeriod(user.timezone),
          user.timezone
        );
        if (alert) html += `\n\n${alert}`;
      }

      const kb = created
        ? getTransactionActionKeyboard(created.id)
        : new InlineKeyboard().text("🎛️ Menu Utama", "act:dashboard");

      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    // -------------------------------------------------------------------------
    // C. WIZARD SESUAIKAN SALDO DOMPET (flow:adj:*)
    // -------------------------------------------------------------------------

    if (data === "flow:adj:start") {
      await safeAnswerCallback(ctx);
      const { wallets: userBalances } = await getUserBalances(user.id);
      let html =
        `⚖️ <b>SESUAIKAN SALDO DOMPET</b>\n\n` +
        `Pilih dompet yang ingin kamu samakan dengan saldo aslinya saat ini:\n\n`;
      for (const w of userBalances) {
        html += `${getWalletIcon(w.type)} <b>${escapeHtml(w.name)}:</b> ${formatRupiah(w.balance)}\n`;
      }
      await safeEditMessageHtml(ctx, html, getAdjustWalletSelectKeyboard(userBalances));
      return;
    }

    if (data.startsWith("flow:adj:w:")) {
      await safeAnswerCallback(ctx);
      const walletId = parseInt(data.replace("flow:adj:w:", ""), 10);
      const { wallets: userBalances } = await getUserBalances(user.id);
      const w = userBalances.find((item) => item.id === walletId);

      await safeEditMessageHtml(
        ctx,
        `⚖️ <b>SESUAIKAN SALDO: ${escapeHtml(w?.name || "Dompet")}</b>\n` +
          `Saldo tercatat saat ini: <b>${formatRupiah(w?.balance || 0)}</b>\n\n` +
          `Pilih saldo riil terbaru atau klik tombol Custom:`,
        getAdjustWalletAmountKeyboard(walletId)
      );
      return;
    }

    if (data.startsWith("flow:adj:custom:")) {
      await safeAnswerCallback(ctx);
      const walletId = parseInt(data.replace("flow:adj:custom:", ""), 10);
      const [w] = await db.select().from(wallets).where(eq(wallets.id, walletId)).limit(1);

      await ctx.reply(
        `✏️ <b>MASUKKAN SALDO RIIL</b> [ADJ:${walletId}]\n` +
          `Dompet: <b>${escapeHtml(w?.name || "Dompet")}</b>\n\n` +
          `Balas pesan ini dengan jumlah uang nyata di dompet/rekening ini sekarang.\n` +
          `Contoh: <code>1.250.000</code>, <code>350rb</code>, atau <code>0</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:adj:save:")) {
      const parts = data.split(":");
      const walletId = parseInt(parts[3] || "0", 10);
      const targetBalance = parseInt(parts[4] || "0", 10);

      const adj = await adjustWalletBalance(user.id, walletId, targetBalance);
      await safeAnswerCallback(ctx, "Saldo diperbarui!");

      const kb = new InlineKeyboard();
      if (adj.transaction) {
        kb.text("🗑️ Batalkan Penyesuaian", `tx:delete:${adj.transaction.id}`).row();
      }
      kb.text("💳 Lihat Semua Saldo", "act:saldo").text("🎛️ Menu Utama", "act:dashboard");

      const deltaStr = adj.delta > 0 ? `+${formatRupiah(adj.delta)}` : formatRupiah(adj.delta);

      await safeEditMessageHtml(
        ctx,
        `✅ <b>Saldo Dompet Berhasil Disesuaikan!</b>\n\n` +
          `💳 <b>Dompet:</b> ${escapeHtml(adj.walletName)}\n` +
          `📊 <b>Saldo Sebelumnya:</b> ${formatRupiah(adj.previousBalance)}\n` +
          `💰 <b>Saldo Sekarang:</b> ${formatRupiah(adj.newBalance)}\n` +
          `⚖️ <b>Selisih Penyesuaian:</b> ${deltaStr}`,
        kb
      );
      return;
    }

    // -------------------------------------------------------------------------
    // D. WIZARD TRANSFER SALDO (flow:tr:*)
    // -------------------------------------------------------------------------

    if (data === "flow:tr:start") {
      await safeAnswerCallback(ctx);
      const userWallets = await db
        .select()
        .from(wallets)
        .where(and(eq(wallets.userId, user.id), eq(wallets.isArchived, false)));

      await safeEditMessageHtml(
        ctx,
        "🔄 <b>PINDAH / TRANSFER SALDO</b>\n\nLangkah 1/3: Pilih dompet asal (sumber dana):",
        getTransferFromKeyboard(userWallets)
      );
      return;
    }

    if (data.startsWith("flow:tr:from:")) {
      await safeAnswerCallback(ctx);
      const fromId = parseInt(data.replace("flow:tr:from:", ""), 10);
      const userWallets = await db
        .select()
        .from(wallets)
        .where(and(eq(wallets.userId, user.id), eq(wallets.isArchived, false)));

      await safeEditMessageHtml(
        ctx,
        "Langkah 2/3: Pilih dompet tujuan penerima saldo:",
        getTransferToKeyboard(fromId, userWallets)
      );
      return;
    }

    if (data.startsWith("flow:tr:to:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const fromId = parseInt(parts[3] || "0", 10);
      const toId = parseInt(parts[4] || "0", 10);

      await safeEditMessageHtml(
        ctx,
        "Langkah 3/3: Pilih nominal yang ingin dipindahkan:",
        getTransferAmountKeyboard(fromId, toId)
      );
      return;
    }

    if (data.startsWith("flow:tr:custom:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const fromId = parts[3] || "0";
      const toId = parts[4] || "0";

      await ctx.reply(
        `✏️ <b>NOMINAL TRANSFER CUSTOM</b> [TR:${fromId}:${toId}]\n\n` +
          `Balas pesan ini dengan nominal saldo yang ingin dipindahkan.\n` +
          `Contoh: <code>75rb</code> atau <code>350.000</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:tr:exec:")) {
      const parts = data.split(":");
      const fromId = parseInt(parts[3] || "0", 10);
      const toId = parseInt(parts[4] || "0", 10);
      const amount = parseInt(parts[5] || "0", 10);

      const [fromWRows, toWRows] = await Promise.all([
        db.select().from(wallets).where(eq(wallets.id, fromId)).limit(1),
        db.select().from(wallets).where(eq(wallets.id, toId)).limit(1),
      ]);
      const fromW = fromWRows[0];
      const toW = toWRows[0];

      const [tx] = await db
        .insert(transactions)
        .values({
          userId: user.id,
          walletId: fromId,
          toWalletId: toId,
          type: "transfer",
          amount,
          note: `Transfer ${fromW?.name || ""} -> ${toW?.name || ""}`,
          source: "transfer",
        })
        .returning();

      await safeAnswerCallback(ctx, "Transfer Berhasil!");

      const kb = new InlineKeyboard();
      if (tx) kb.text("🗑️ Batalkan (Undo)", `tx:delete:${tx.id}`).row();
      kb.text("💳 Cek Saldo", "act:saldo").text("🎛️ Menu Utama", "act:dashboard");

      await safeEditMessageHtml(
        ctx,
        `✅ <b>Transfer Saldo Berhasil!</b>\n\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(amount)}\n` +
          `📤 <b>Dari:</b> ${escapeHtml(fromW?.name || "-")}\n` +
          `📥 <b>Ke:</b> ${escapeHtml(toW?.name || "-")}`,
        kb
      );
      return;
    }

    // -------------------------------------------------------------------------
    // E. WIZARD ATUR GAJI, POTONGAN, & 1-TAP KLAIM GAJI (flow:sg:* & flow:gaji:*)
    // -------------------------------------------------------------------------

    if (data === "flow:setgaji:start") {
      await safeAnswerCallback(ctx);
      await safeEditMessageHtml(
        ctx,
        "⚙️ <b>PENGATURAN GAJI VIA TOMBOL</b>\n\nLangkah 1/3: Pilih gaji pokok bulanan atau upah harianmu:",
        getSetGajiBaseKeyboard()
      );
      return;
    }

    if (data.startsWith("flow:sg:base:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const baseAmount = parseInt(parts[3] || "0", 10);
      const payType = parts[4] || "monthly";

      await safeEditMessageHtml(
        ctx,
        `Gaji Pokok: <b>${formatRupiah(baseAmount)}</b> (${payType === "daily" ? "Harian" : "Bulanan"})\n\n` +
          `Langkah 2/3: Pilih tunjangan uang makan/transport per hari berangkat:`,
        getSetGajiAllowanceKeyboard(baseAmount, payType)
      );
      return;
    }

    if (data.startsWith("flow:sg:alw:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const baseAmount = parseInt(parts[3] || "0", 10);
      const payType = parts[4] || "monthly";
      const allowance = parseInt(parts[5] || "0", 10);

      await safeEditMessageHtml(
        ctx,
        `Pokok: <b>${formatRupiah(baseAmount)}</b>\nTunjangan: <b>${formatRupiah(allowance)}/hari</b>\n\n` +
          `Langkah 3/3: Pilih tanggal penerimaan gaji:`,
        getSetGajiPaydayKeyboard(baseAmount, payType, allowance)
      );
      return;
    }

    if (data === "flow:sg:custom:base") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `✏️ <b>MASUKKAN GAJI POKOK CUSTOM</b>\n\n` +
          `Balas pesan ini dengan nominal gaji pokok kamu:\n` +
          `• <code>2.474.000</code> atau <code>4.8jt</code> (Gaji Bulanan)\n` +
          `• <code>175rb harian</code> (Upah Harian)`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:sg:custom:alw:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const baseAmount = parts[4] || "0";
      const payType = parts[5] || "monthly";

      await ctx.reply(
        `✏️ <b>MASUKKAN TUNJANGAN HARIAN CUSTOM</b> [${baseAmount}:${payType}]\n\n` +
          `Balas pesan ini dengan nominal uang makan/transport per hari berangkat.\n` +
          `Contoh: <code>35rb</code> atau ketik <code>0</code> jika tidak ada.`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:sg:custom:day:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const baseAmount = parts[4] || "0";
      const payType = parts[5] || "monthly";
      const allowance = parts[6] || "0";

      await ctx.reply(
        `✏️ <b>MASUKKAN TANGGAL GAJIAN CUSTOM</b> [${baseAmount}:${payType}:${allowance}]\n\n` +
          `Balas pesan ini dengan tanggal penerimaan gaji (angka 1 s/d 31).\n` +
          `Contoh: <code>25</code> atau <code>30</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:sg:save:")) {
      const parts = data.split(":");
      const baseAmount = parseInt(parts[3] || "0", 10);
      const payType = parts[4] as "monthly" | "daily";
      const allowance = parseInt(parts[5] || "0", 10);
      const payDay = parseInt(parts[6] || "25", 10);

      await updateSalaryProfile(user.id, {
        payType,
        baseAmount,
        allowancePerWorkDay: allowance,
        payDay,
      });

      await safeAnswerCallback(ctx, "Profil Gaji Disimpan!");

      const kb = new InlineKeyboard()
        .text("💼 Cek Estimasi Gaji", "act:gaji")
        .text("🎛️ Menu Utama", "act:dashboard");

      await safeEditMessageHtml(
        ctx,
        `✅ <b>Profil Gaji Berhasil Disimpan!</b>\n\n` +
          `• Tipe: <b>${payType === "daily" ? "Upah Harian" : "Gaji Bulanan"}</b>\n` +
          `• Pokok: <b>${formatRupiah(baseAmount)}</b>\n` +
          `• Tunjangan Hari Berangkat: <b>${formatRupiah(allowance)}/hari</b>\n` +
          `• Tanggal Gajian: <b>Tiap tanggal ${payDay}</b>`,
        kb
      );
      return;
    }

    if (data === "flow:sg:ded:start") {
      await safeAnswerCallback(ctx);
      await safeEditMessageHtml(
        ctx,
        `➖ <b>POTONGAN RUTIN BULANAN</b>\n\nPilih total potongan tetap bulanan (mis. BPJS / Kasbon / Koperasi):`,
        getSetGajiDeductionKeyboard()
      );
      return;
    }

    if (data.startsWith("flow:sg:ded:save:")) {
      const amount = parseInt(data.replace("flow:sg:ded:save:", ""), 10);
      await updateSalaryProfile(user.id, { fixedDeductions: amount });
      await safeAnswerCallback(ctx, "Potongan rutin disimpan!");
      const { html, kb } = await buildGajiView(user.id, user.timezone);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "flow:sg:ded:custom") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `✏️ <b>MASUKKAN POTONGAN RUTIN</b> [POTONGAN_GAJI]\n\n` +
          `Balas pesan ini dengan total potongan tetap per bulan.\n` +
          `Contoh: <code>120rb</code> atau <code>0</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:gaji:claim:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const amount = parseInt(parts[3] || "0", 10);
      const periodMonth = parts[4] || getCurrentMonthPeriod(user.timezone);

      const userWallets = await db
        .select()
        .from(wallets)
        .where(and(eq(wallets.userId, user.id), eq(wallets.isArchived, false)));

      await safeEditMessageHtml(
        ctx,
        `💰 <b>CATAT GAJI MASUK KE DOMPET</b>\n\n` +
          `Nominal Gaji: <b>${formatRupiah(amount)}</b>\n` +
          `Periode: <b>${formatPeriodLabel(periodMonth)}</b>\n\n` +
          `Pilih rekening/dompet tempat gaji diterima:`,
        getClaimSalaryWalletKeyboard(amount, periodMonth, userWallets)
      );
      return;
    }

    if (data.startsWith("flow:gaji:pay:")) {
      const parts = data.split(":");
      const amount = parseInt(parts[3] || "0", 10);
      const periodMonth = parts[4] || getCurrentMonthPeriod(user.timezone);
      const walletId = parseInt(parts[5] || "0", 10);

      const res = await recordSalaryPayout(user.id, walletId, amount, periodMonth);
      await safeAnswerCallback(ctx, "Gaji berhasil dicatat ke saldo!");

      const kb = new InlineKeyboard();
      if (res.transaction) {
        kb.text("🗑️ Batalkan (Undo)", `tx:delete:${res.transaction.id}`).row();
      }
      kb.text("💳 Cek Saldo", "act:saldo").text("🎛️ Menu Utama", "act:dashboard");

      await safeEditMessageHtml(
        ctx,
        `🎉 <b>Gaji Berhasil Masuk ke Saldo!</b>\n\n` +
          `💵 <b>Nominal:</b> +${formatRupiah(amount)}\n` +
          `🏦 <b>Dompet Penerima:</b> ${escapeHtml(res.walletName)}\n` +
          `📅 <b>Periode:</b> ${formatPeriodLabel(periodMonth)}`,
        kb
      );
      return;
    }

    // -------------------------------------------------------------------------
    // F. WIZARD ATUR ANGGARAN (flow:bg:*)
    // -------------------------------------------------------------------------

    if (data === "flow:bg:start") {
      await safeAnswerCallback(ctx);
      const expenseCats = await db
        .select()
        .from(categories)
        .where(
          and(
            eq(categories.userId, user.id),
            eq(categories.kind, "expense"),
            eq(categories.isArchived, false)
          )
        );

      await safeEditMessageHtml(
        ctx,
        "🎯 <b>PILIH KATEGORI ANGGARAN:</b>\n\nPilih kategori pengeluaran yang ingin diberi batas bulanan:",
        getBudgetCategoryKeyboard(expenseCats)
      );
      return;
    }

    if (data.startsWith("flow:bg:cat:")) {
      await safeAnswerCallback(ctx);
      const catId = parseInt(data.replace("flow:bg:cat:", ""), 10);
      const [cat] = await db.select().from(categories).where(eq(categories.id, catId)).limit(1);

      await safeEditMessageHtml(
        ctx,
        `Pilih batas anggaran bulanan untuk ${cat?.emoji || "📁"} <b>${escapeHtml(cat?.name || "Kategori")}</b>:`,
        getBudgetAmountKeyboard(catId)
      );
      return;
    }

    if (data.startsWith("flow:bg:save:")) {
      const parts = data.split(":");
      const catId = parseInt(parts[3] || "0", 10);
      const amount = parseInt(parts[4] || "0", 10);

      const currentMonth = getCurrentMonthPeriod(user.timezone);
      await setCategoryBudget(user.id, catId, amount, currentMonth);
      const [cat] = await db.select().from(categories).where(eq(categories.id, catId)).limit(1);

      await safeAnswerCallback(ctx, amount > 0 ? "Anggaran disimpan!" : "Anggaran dihapus!");

      const kb = new InlineKeyboard()
        .text("🎯 Cek Status Anggaran", "act:budget")
        .text("🎛️ Menu Utama", "act:dashboard");

      const msg =
        amount <= 0
          ? `🗑️ Batas anggaran untuk ${cat?.emoji || "📁"} <b>${escapeHtml(cat?.name || "-")}</b> telah dihapus.`
          : `✅ <b>Anggaran Bulanan Berhasil Disimpan!</b>\n\n` +
            `📂 Kategori: ${cat?.emoji || "📁"} <b>${escapeHtml(cat?.name || "-")}</b>\n` +
            `🎯 Batas Anggaran: <b>${formatRupiah(amount)} / bulan</b>`;

      await safeEditMessageHtml(ctx, msg, kb);
      return;
    }

    if (data.startsWith("flow:bg:custom:")) {
      await safeAnswerCallback(ctx);
      const catId = data.replace("flow:bg:custom:", "");
      await ctx.reply(
        `✏️ <b>MASUKKAN ANGGARAN CUSTOM</b> [${catId}]\n\n` +
          `Balas pesan ini dengan batas nominal anggaran bulanan (ketik <code>0</code> untuk menghapus batas).\n` +
          `Contoh: <code>1.5jt</code> atau <code>750rb</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    // -------------------------------------------------------------------------
    // G. ABSEN SUSULAN, ABSEN TIDAK MASUK, & ONGKOS
    // -------------------------------------------------------------------------

    if (data === "flow:abs:menu") {
      await safeAnswerCallback(ctx);
      const yesterday = getRelativeDate(-1, user.timezone);
      const twoDaysAgo = getRelativeDate(-2, user.timezone);

      await safeEditMessageHtml(
        ctx,
        `📅 <b>ABSEN SUSULAN / KOREKSI TANGGAL</b>\n\n` +
          `Lupa mencatat absen kemarin atau ingin mengubah status di tanggal tertentu? Pilih tanggalnya:`,
        getBackdateAttendanceKeyboard(yesterday, twoDaysAgo)
      );
      return;
    }

    if (data.startsWith("flow:abs:pick:")) {
      await safeAnswerCallback(ctx);
      const workDate = data.replace("flow:abs:pick:", "");
      await safeEditMessageHtml(
        ctx,
        `📅 Tanggal: <b>${formatDisplayDate(workDate, user.timezone)}</b>\n\nPilih status kehadiran untuk tanggal tersebut:`,
        getStatusAbsenTanggalKeyboard(workDate)
      );
      return;
    }

    if (data === "flow:abs:custom") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `✏️ <b>PILIH TANGGAL ABSEN</b> [ABSEN_TGL]\n\n` +
          `Balas pesan ini dengan angka tanggal di bulan ini (contoh: <code>14</code>) atau tanggal lengkap (contoh: <code>14/11</code>):`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("absen:")) {
      const parts = data.split(":");
      const workDate = parts[1];
      const status = parts[2] as "berangkat" | "libur" | "izin" | "sakit" | "cuti";

      if (workDate && status) {
        await logAttendance(user.id, workDate, status);
        await safeAnswerCallback(ctx, `Status dicatat: ${status.toUpperCase()}`);

        if (status === "berangkat") {
          await safeEditMessageHtml(
            ctx,
            `✅ <b>Absen Berangkat Tercatat!</b>\n` +
              `📅 Tanggal: <b>${formatDisplayDate(workDate, user.timezone)}</b>\n` +
              `Status: <b>🚗 Berangkat Kerja</b>\n\n` +
              `Apakah ingin sekalian mencatat ongkos untuk tanggal ini?`,
            getOngkosBerangkatKeyboard(workDate)
          );
          return;
        }

        const kb = new InlineKeyboard()
          .text("📅 Lihat Kalender Absen", `act:rekapabsen:${workDate.slice(0, 7)}`)
          .text("🎛️ Menu Utama", "act:dashboard");

        await safeEditMessageHtml(
          ctx,
          `✅ <b>Status Kehadiran Tercatat!</b>\n` +
            `📅 Tanggal: <b>${formatDisplayDate(workDate, user.timezone)}</b>\n` +
            `Status: <b>${getAttendanceBadge(status)}</b>`,
          kb
        );
      }
      return;
    }

    if (data.startsWith("ongkos:")) {
      const parts = data.split(":");
      if (parts[1] === "skip") {
        await safeAnswerCallback(ctx, "Ongkos dilewati");
        const kb = new InlineKeyboard()
          .text("📅 Rekap Absen", "act:rekapabsen")
          .text("🎛️ Menu Utama", "act:dashboard");
        await safeEditMessageHtml(ctx, "✅ <b>Absen Berangkat Tercatat (Tanpa Ongkos)!</b>", kb);
        return;
      }

      if (parts[1] === "custom") {
        await safeAnswerCallback(ctx);
        const workDate = parts[2] || today;
        await ctx.reply(
          `✏️ <b>MASUKKAN ONGKOS CUSTOM</b> [ONGKOS:${workDate}]\n\n` +
            `Balas pesan ini dengan nominal ongkos/bensin (contoh: <code>12rb</code> atau <code>25rb @jago</code>):`,
          {
            parse_mode: "HTML",
            reply_markup: { force_reply: true, selective: true },
          }
        );
        return;
      }

      const workDate = parts[1];
      const amount = parseInt(parts[2] || "0", 10);

      if (workDate && amount > 0) {
        const res = await logTransportCost(
          user.id,
          workDate,
          amount,
          user.defaultWalletId,
          user.timezone
        );
        await safeAnswerCallback(ctx, `Ongkos ${formatRupiah(amount)} dicatat!`);

        const kb = res.transaction
          ? getTransactionActionKeyboard(res.transaction.id)
          : new InlineKeyboard().text("🎛️ Menu Utama", "act:dashboard");

        await safeEditMessageHtml(
          ctx,
          `✅ <b>Absen &amp; Ongkos Berangkat Tercatat!</b>\n` +
            `📅 Tanggal: <b>${formatDisplayDate(workDate, user.timezone)}</b>\n` +
            `🛵 Biaya Ongkos: <b>${formatRupiah(amount)}</b> (Transportasi)\n` +
            `💳 Dompet: <b>${escapeHtml(res.walletName)}</b>`,
          kb
        );
      }
      return;
    }

    // -------------------------------------------------------------------------
    // H. AKSI CEPAT TRANSAKSI (Ganti Dompet, Ganti Kategori, Hapus / Undo)
    // -------------------------------------------------------------------------

    if (data.startsWith("tx:chwal:")) {
      await safeAnswerCallback(ctx);
      const txId = parseInt(data.replace("tx:chwal:", ""), 10);
      const userWallets = await db
        .select()
        .from(wallets)
        .where(and(eq(wallets.userId, user.id), eq(wallets.isArchived, false)));

      const kb = new InlineKeyboard();
      let col = 0;
      for (const w of userWallets) {
        kb.text(`${getWalletIcon(w.type)} ${w.name}`, `tx:setwal:${txId}:${w.id}`);
        col++;
        if (col % 2 === 0) kb.row();
      }
      if (col % 2 !== 0) kb.row();
      kb.text("🔙 Menu Utama", "act:dashboard");

      await safeEditMessageHtml(
        ctx,
        "💳 <b>PILIH DOMPET BARU UNTUK TRANSAKSI INI:</b>",
        kb
      );
      return;
    }

    if (data.startsWith("tx:setwal:")) {
      const parts = data.split(":");
      const txId = parseInt(parts[2] || "0", 10);
      const walletId = parseInt(parts[3] || "0", 10);

      const [updatedRows, walletRows] = await Promise.all([
        db
          .update(transactions)
          .set({ walletId })
          .where(and(eq(transactions.id, txId), eq(transactions.userId, user.id)))
          .returning(),
        db.select().from(wallets).where(eq(wallets.id, walletId)).limit(1),
      ]);

      const updated = updatedRows[0];
      const w = walletRows[0];
      await safeAnswerCallback(ctx, "Dompet diperbarui!");

      await safeEditMessageHtml(
        ctx,
        `✅ <b>Dompet Transaksi Diperbarui!</b>\n\n` +
          `📝 <b>Catatan:</b> ${escapeHtml(updated?.note || "-")}\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(updated?.amount || 0)}\n` +
          `💳 <b>Dompet Baru:</b> ${escapeHtml(w?.name || "-")}`,
        getTransactionActionKeyboard(txId)
      );
      return;
    }

    if (data.startsWith("tx:chcat:")) {
      await safeAnswerCallback(ctx);
      const txId = parseInt(data.replace("tx:chcat:", ""), 10);
      const [tx] = await db
        .select()
        .from(transactions)
        .where(and(eq(transactions.id, txId), eq(transactions.userId, user.id)))
        .limit(1);

      const kind = tx?.type === "income" ? "income" : "expense";
      const userCats = await db
        .select()
        .from(categories)
        .where(
          and(
            eq(categories.userId, user.id),
            eq(categories.kind, kind),
            eq(categories.isArchived, false)
          )
        );

      const kb = new InlineKeyboard();
      let col = 0;
      for (const c of userCats) {
        kb.text(`${c.emoji} ${c.name}`, `tx:setcat:${txId}:${c.id}`);
        col++;
        if (col % 2 === 0) kb.row();
      }
      if (col % 2 !== 0) kb.row();
      kb.text("🔙 Menu Utama", "act:dashboard");

      await safeEditMessageHtml(
        ctx,
        "📂 <b>PILIH KATEGORI BARU UNTUK TRANSAKSI INI:</b>",
        kb
      );
      return;
    }

    if (data.startsWith("tx:setcat:")) {
      const parts = data.split(":");
      const txId = parseInt(parts[2] || "0", 10);
      const catId = parseInt(parts[3] || "0", 10);

      const [updated, catRows] = await Promise.all([
        updateTransactionCategory(txId, user.id, catId),
        db.select().from(categories).where(eq(categories.id, catId)).limit(1),
      ]);
      const cat = catRows[0];
      await safeAnswerCallback(ctx, "Kategori diperbarui!");

      await safeEditMessageHtml(
        ctx,
        `✅ <b>Kategori Transaksi Diperbarui!</b>\n\n` +
          `📝 <b>Catatan:</b> ${escapeHtml(updated?.note || "-")}\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(updated?.amount || 0)}\n` +
          `📂 <b>Kategori Baru:</b> ${cat?.emoji || "📁"} ${escapeHtml(cat?.name || "-")}`,
        getTransactionActionKeyboard(txId)
      );
      return;
    }

    if (data.startsWith("tx:delete:")) {
      const txId = parseInt(data.replace("tx:delete:", ""), 10);
      if (txId) {
        const deleted = await deleteTransaction(txId, user.id);
        if (deleted) {
          await safeAnswerCallback(ctx, "Transaksi telah dihapus.");
          const kb = new InlineKeyboard()
            .text("🧾 Lihat Riwayat", "act:riwayat")
            .text("🎛️ Menu Utama", "act:dashboard");
          await safeEditMessageHtml(
            ctx,
            `🗑️ <b>Transaksi telah dihapus (Undo berhasil).</b>\n` +
              `<i>${escapeHtml(deleted.note || "-")} (${formatRupiah(deleted.amount)})</i>`,
            kb
          );
        } else {
          await safeAnswerCallback(ctx, "Transaksi sudah dihapus sebelumnya.");
        }
      }
      return;
    }

    if (data.startsWith("tx:del_list:")) {
      const txId = parseInt(data.replace("tx:del_list:", ""), 10);
      if (txId) {
        const deleted = await deleteTransaction(txId, user.id);
        await safeAnswerCallback(
          ctx,
          deleted ? "Transaksi dihapus!" : "Transaksi tidak ditemukan."
        );
      }
      const { html, kb } = await buildRiwayatView(user.id, user.timezone);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    // -------------------------------------------------------------------------
    // I. MENU PENGATURAN PENGGUNA (flow:set:*)
    // -------------------------------------------------------------------------

    if (data === "flow:set:wallet") {
      await safeAnswerCallback(ctx);
      const userWallets = await db
        .select()
        .from(wallets)
        .where(and(eq(wallets.userId, user.id), eq(wallets.isArchived, false)));

      const kb = new InlineKeyboard();
      let col = 0;
      for (const w of userWallets) {
        const check = w.id === user.defaultWalletId ? " ✅" : "";
        kb.text(`${getWalletIcon(w.type)} ${w.name}${check}`, `flow:set:wsave:${w.id}`);
        col++;
        if (col % 2 === 0) kb.row();
      }
      if (col % 2 !== 0) kb.row();
      kb.text("🔙 Kembali ke Pengaturan", "act:settings");

      await safeEditMessageHtml(
        ctx,
        "💳 <b>PILIH DOMPET DEFAULT:</b>\n\nDompet ini otomatis dipilih saat mencatat transaksi cepat tanpa <code>@tag</code>:",
        kb
      );
      return;
    }

    if (data.startsWith("flow:set:wsave:")) {
      const walletId = parseInt(data.replace("flow:set:wsave:", ""), 10);
      const { user: updatedUser, wallet } = await updateUserDefaultWallet(user.id, walletId);
      await safeAnswerCallback(ctx, `Dompet default: ${wallet.name}`);
      if (updatedUser) {
        const { html, kb } = await buildSettingsView(updatedUser);
        await safeEditMessageHtml(ctx, html, kb);
      }
      return;
    }

    if (data === "flow:set:toggle_morning") {
      const current = user.settings?.reminderAttendanceMorning !== false;
      const updatedUser = await updateUserSettings(user.id, {
        reminderAttendanceMorning: !current,
      });
      await safeAnswerCallback(
        ctx,
        !current ? "Pengingat pagi diaktifkan!" : "Pengingat pagi dinonaktifkan!"
      );
      if (updatedUser) {
        const { html, kb } = await buildSettingsView(updatedUser);
        await safeEditMessageHtml(ctx, html, kb);
      }
      return;
    }

    if (data === "flow:set:cycle_days") {
      const cur = user.settings?.reminderDays || "all";
      const nextDays =
        cur === "all" ? "mon_fri" : cur === "mon_fri" ? "mon_sat" : "all";
      const updatedUser = await updateUserSettings(user.id, {
        reminderDays: nextDays,
      });
      await safeAnswerCallback(ctx, `Jadwal: ${getReminderDaysLabel(nextDays)}`);
      if (updatedUser) {
        const { html, kb } = await buildSettingsView(updatedUser);
        await safeEditMessageHtml(ctx, html, kb);
      }
      return;
    }

    if (data === "flow:set:toggle_night") {
      const current = user.settings?.enableNightSummary !== false;
      const updatedUser = await updateUserSettings(user.id, {
        enableNightSummary: !current,
      });
      await safeAnswerCallback(
        ctx,
        !current ? "Rekap malam diaktifkan!" : "Rekap malam dinonaktifkan!"
      );
      if (updatedUser) {
        const { html, kb } = await buildSettingsView(updatedUser);
        await safeEditMessageHtml(ctx, html, kb);
      }
      return;
    }

    if (data === "flow:set:addcat") {
      await safeAnswerCallback(ctx);
      const kb = new InlineKeyboard()
        .text("🔴 Kategori Pengeluaran", "flow:set:addcat_kind:expense")
        .text("🟢 Kategori Pemasukan", "flow:set:addcat_kind:income")
        .row()
        .text("🔙 Kembali", "act:settings");

      await safeEditMessageHtml(
        ctx,
        "🏷️ <b>TAMBAH KATEGORI BARU</b>\n\nPilih jenis kategori yang ingin ditambahkan:",
        kb
      );
      return;
    }

    if (data.startsWith("flow:set:addcat_kind:")) {
      await safeAnswerCallback(ctx);
      const kind = data.replace("flow:set:addcat_kind:", "");
      await ctx.reply(
        `✏️ <b>NAMA KATEGORI BARU</b> [ADDCAT:${kind}]\n\n` +
          `Balas pesan ini dengan emoji (opsional) dan nama kategori baru:\n` +
          `Contoh: <code>☕ Nongkrong</code> atau <code>🏥 Kesehatan</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    await safeAnswerCallback(ctx);
  });

  bot.catch((err) => {
    console.error("Error pada bot (long-polling):", err);
  });

  return bot;
}
