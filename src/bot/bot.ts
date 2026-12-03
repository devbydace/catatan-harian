import { Bot, InputFile, InlineKeyboard } from "grammy";
import { autoRetry } from "@grammyjs/auto-retry";
import { limit } from "@grammyjs/ratelimiter";
import { eq, and } from "drizzle-orm";
import { env, isUserAllowed } from "../config/env.js";
import { db } from "../db/index.js";
import { categories, wallets, transactions } from "../db/schema.js";
import {
  getUserByTelegramId,
  getOrCreateUser,
  updateUserDefaultWallet,
  updateUserSettings,
  updateUserFamilyRole,
  createCustomCategory,
  createPersonalAllocationWallet,
  renamePersonalAllocationWallet,
  archivePersonalAllocationWallet,
} from "./modules/user.js";
import {
  getHouseholdById,
  getPartnerUser,
  findValidHouseholdByInviteCode,
  createHouseholdForUser,
  refreshHouseholdInviteCode,
  joinHouseholdByCode,
  createSharedCategory,
  getHouseholdOverview,
} from "./modules/household.js";
import {
  getSavingGoalsForUser,
  createSavingGoal,
  depositToSavingGoal,
  withdrawFromSavingGoal,
  archiveSavingGoal,
} from "./modules/savings.js";
import {
  getOrInitPaydayAllocations,
  applyPaydayPreset,
  saveManualPaydayAllocations,
  addManualPaydayAllocation,
  updatePaydayAllocationItem,
  deletePaydayAllocationItem,
  executePaydaySplit,
  PaydayPresetKey,
} from "./modules/payday.js";
import { safeAnswerCallback, safeEditMessageHtml } from "./helpers.js";
import {
  getMainMenuKeyboard,
  getDashboardKeyboard,
  getMoreMenuKeyboard,
  getAbsenMenuKeyboard,
  getTidakMasukKeyboard,
  getStatusAbsenTanggalKeyboard,
  getBackdateAttendanceKeyboard,
  getOngkosBerangkatKeyboard,
  getQuickCategoryKeyboard,
  getQuickAmountKeyboard,
  getFamilyOnboardingKeyboard,
  getFamilyOverviewKeyboard,
  getFamilyManageKeyboard,
  getContributeKasWalletKeyboard,
  getContributeKasAmountKeyboard,
  getGajiTabunganHubKeyboard,
  getSavingGoalsKeyboard,
  getSavingDepositAmountKeyboard,
  getPaydayConfigKeyboard,
  getEditPaydayItemKeyboard,
  getPaydayPresetKeyboard,
  getTransactionActionKeyboard,
  getRecentTransactionsKeyboard,
  getMonthNavigationKeyboard,
  getAdjustWalletSelectKeyboard,
  getAdjustWalletAmountKeyboard,
  getTransferFromKeyboard,
  getTransferToKeyboard,
  getTransferAmountKeyboard,
  getManageWalletsKeyboard,
  getEditWalletDetailKeyboard,
  getSetGajiBaseKeyboard,
  getSetGajiAllowanceKeyboard,
  getSetGajiPaydayKeyboard,
  getSetGajiDeductionKeyboard,
  getBudgetCategoryKeyboard,
  getBudgetAmountKeyboard,
  getSettingsKeyboard,
} from "./keyboards.js";
import {
  getAccessibleWallets,
  getAccessibleCategories,
  createQuickTransaction,
  getUserBalances,
  adjustWalletBalance,
  contributeToFamilyFund,
  getTodaySummary,
  getRecentTransactions,
  updateTransactionCategory,
  updateTransactionWallet,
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
} from "./modules/salary.js";
import {
  getBudgetSummary,
  setCategoryBudget,
  checkBudgetAlert,
} from "./modules/budget.js";
import { parseQuickTransaction, formatRupiah } from "../lib/money-parser.js";
import {
  computePaydayBreakdown,
  getManualAllocationsTotal,
  parseManualAllocationInput,
  parseSingleManualPosInput,
  parseSavingGoalInput,
} from "../lib/payday-math.js";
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
  extractEmojiAndName,
  getWalletIcon,
  getFamilyRoleLabel,
  getFamilyRoleShort,
  formatCompactRupiah,
  getAttendanceBadge,
  getReminderDaysLabel,
  renderProgressBar,
} from "../lib/format.js";

export const BOT_COMMANDS = [
  { command: "menu", description: "🏠 Dashboard Keluarga & Kerja" },
  { command: "absen", description: "🚗 Absen Kerja & Kalender" },
  { command: "keluarga", description: "👨‍👩‍👧 Ringkasan Keluarga & Kas Bersama" },
  { command: "saldo", description: "💳 Saldo Alokasi Uang & Kas Keluarga" },
  { command: "tabungan", description: "🎯 Target Tabungan Keluarga & Pribadi" },
  { command: "gajian", description: "💰 Info & Bagi Pos Gajian" },
  { command: "bantuan", description: "📖 Panduan Singkat" },
];

function parseFlexibleMoneyInput(rawText: string): { amount: number | null; allowZero: boolean } {
  const clean = rawText.trim();
  if (clean === "0" || /^rp\.?\s*0$/i.test(clean)) {
    return { amount: 0, allowZero: true };
  }
  const parsed = parseQuickTransaction(`nominal ${clean}`);
  return { amount: parsed ? parsed.amount : null, allowZero: false };
}

/**
 * Mengirim notifikasi ringan ke pasangan bila transaksi masuk kategori gabungan atau Kas Keluarga
 */
async function notifyPartnerIfShared(
  bot: Bot,
  actor: { id: number; firstName: string; familyRole?: string | null; householdId?: number | null },
  htmlMessage: string
) {
  if (!actor.householdId) return;
  try {
    const partner = await getPartnerUser(actor.householdId, actor.id);
    if (!partner) return;
    if (partner.settings?.notifyPartnerOnSharedTx === false) return;

    await bot.api.sendMessage(partner.telegramId, htmlMessage, {
      parse_mode: "HTML",
    });
  } catch (err) {
    console.warn("Gagal mengirim info ringan ke pasangan:", err);
  }
}

// =============================================================================
// VIEW BUILDERS (HTML Terformat Rapi & Query Paralel)
// =============================================================================

async function buildDashboardHtml(user: {
  id: number;
  firstName: string;
  timezone: string;
  familyRole?: string | null;
  householdId?: number | null;
}): Promise<string> {
  const currentMonth = getCurrentMonthPeriod(user.timezone);

  const [summary, balancesRes, est, goalsRes, famOverview] = await Promise.all([
    getTodaySummary(user.id, user.timezone),
    getUserBalances(user.id, user.householdId),
    calculateSalaryEstimation(user.id, currentMonth, user.timezone),
    getSavingGoalsForUser(user.id, user.householdId),
    user.householdId
      ? getHouseholdOverview(user.householdId, currentMonth, user.timezone)
      : Promise.resolve(null),
  ]);

  const roleTag = user.familyRole ? ` (${getFamilyRoleShort(user.familyRole, user.firstName)})` : "";
  const walletLines: string[] = [];
  for (let i = 0; i < balancesRes.wallets.length; i += 2) {
    const a = balancesRes.wallets[i];
    const b = balancesRes.wallets[i + 1];
    const left = a
      ? `${getWalletIcon(a.type, a.emoji)} ${escapeHtml(a.name)}: ${formatCompactRupiah(a.balance)}`
      : "";
    const right = b
      ? `${getWalletIcon(b.type, b.emoji)} ${escapeHtml(b.name)}: ${formatCompactRupiah(b.balance)}`
      : "";
    walletLines.push(`   ${left}${right ? ` • ${right}` : ""}`);
  }

  let html =
    `🏠 <b>DASHBOARD KELUARGA &amp; KERJA</b>\n` +
    `📅 ${formatDisplayDate(summary.today, user.timezone)}\n\n` +
    `🚗 <b>Absen Hari Ini:</b> ${getAttendanceBadge(summary.attendanceStatus)} (<b>${est.daysWorked} hari</b> bulan ini)\n\n` +
    `👤 <b>Alokasi Uangku${escapeHtml(roleTag)}:</b> ${formatRupiah(balancesRes.grandTotal)}\n` +
    `${walletLines.join("\n")}\n`;

  if (balancesRes.sharedWallet && famOverview) {
    const topCats = famOverview.sharedCategoriesBreakdown
      .filter((c) => c.total > 0)
      .slice(0, 3)
      .map((c) => `${c.emoji} ${escapeHtml(c.name)} ${formatCompactRupiah(c.total)}`)
      .join(" • ");

    html +=
      `\n🏠 <b>Kas Keluarga:</b> ${formatRupiah(balancesRes.sharedWallet.balance)}\n` +
      `💑 <b>Gabungan Bulan Ini:</b> ${formatRupiah(famOverview.sharedExpensesTotal)}` +
      (topCats ? `\n   <i>${topCats}</i>` : "") +
      `\n`;
  } else {
    html += `\n💡 <i>Belum terhubung dengan pasangan? Tap <b>👨‍👩‍👧 Ringkasan Keluarga</b> untuk buat &amp; undang pasangan.</i>\n`;
  }

  const paydayLabel =
    est.daysUntilPayday === 0 ? "Hari ini! 🎉" : `H-${est.daysUntilPayday}`;

  html +=
    `\n💸 <b>Keluar Hari Ini:</b> ${formatRupiah(summary.totalExpense)}` +
    (summary.totalIncome > 0 ? ` | 💵 +${formatRupiah(summary.totalIncome)}` : "") +
    `\n💼 <b>Estimasi Gaji:</b> ${formatRupiah(est.netEstimatedSalary)} (${paydayLabel})`;

  if (goalsRes.goals.length > 0) {
    html += `\n🎯 <b>Tabungan:</b> ${formatRupiah(goalsRes.totalSaved)} (${goalsRes.goals.length} target)`;
  }

  html += `\n\n<i>Tap tombol di bawah atau ketik langsung (mis. <code>makan 30rb @kas</code> atau <code>kopi 18rb @jajan</code>):</i>`;
  return html;
}

async function buildAbsenMenuView(user: { id: number; timezone: string }) {
  const currentMonth = getCurrentMonthPeriod(user.timezone);
  const [summary, est] = await Promise.all([
    getTodaySummary(user.id, user.timezone),
    calculateSalaryEstimation(user.id, currentMonth, user.timezone),
  ]);

  const html =
    `🚗 <b>ABSENSI KERJA HARIAN</b>\n` +
    `📅 ${formatDisplayDate(summary.today, user.timezone)}\n\n` +
    `• Status Hari Ini: <b>${getAttendanceBadge(summary.attendanceStatus)}</b>\n` +
    `• Kehadiran ${formatPeriodLabel(currentMonth)}: <b>${est.daysWorked} hari berangkat</b>\n` +
    `• Estimasi Gaji Berjalan: <b>${formatRupiah(est.netEstimatedSalary)}</b>\n\n` +
    `<i>Pilih status kehadiran hari ini atau buka kalender untuk absen susulan:</i>`;

  return { html, kb: getAbsenMenuKeyboard() };
}

async function buildSaldoView(user: {
  id: number;
  defaultWalletId?: number | null;
  householdId?: number | null;
}) {
  const { wallets: userWallets, grandTotal, sharedWallet } = await getUserBalances(
    user.id,
    user.householdId
  );

  let html = "💳 <b>SALDO ALOKASI UANG &amp; KAS KELUARGA</b>\n\n";
  for (const w of userWallets) {
    const defBadge = w.id === user.defaultWalletId ? " <i>(Default)</i>" : "";
    html += `${getWalletIcon(w.type, w.emoji)} <b>${escapeHtml(w.name)}</b>${defBadge}: ${formatRupiah(w.balance)}\n`;
  }
  html += `━━━━━━━━━━━━━━━\n💰 <b>Total Alokasi Pribadi:</b> ${formatRupiah(grandTotal)}`;

  if (sharedWallet) {
    html +=
      `\n\n🏠 <b>${escapeHtml(sharedWallet.name)} (Bersama):</b> ${formatRupiah(sharedWallet.balance)}\n` +
      `<i>Pos bersama ini dapat dipakai &amp; diisi oleh Suami dan Istri.</i>`;
  }

  const kb = new InlineKeyboard()
    .text("⚖️ Sesuaikan Saldo", "flow:adj:start")
    .text("🔄 Pindah Antar Pos", "flow:tr:start")
    .row();

  if (sharedWallet) {
    kb.text("🤝 Setor Kas Keluarga", "flow:kas:start")
      .text("🗂️ Kelola Pos Alokasi", "flow:wal:manage")
      .row();
  } else {
    kb.text("🗂️ Kelola Pos Alokasi", "flow:wal:manage").row();
  }
  kb.text("🔙 Dashboard Utama", "act:dashboard");

  return { html, kb };
}

async function buildManageWalletsView(user: {
  id: number;
  defaultWalletId?: number | null;
}) {
  const { wallets: userWallets } = await getUserBalances(user.id, null);
  let html =
    `🗂️ <b>KELOLA POS ALOKASI UANG</b>\n\n` +
    `Atur kategori alokasi uang pribadimu di bawah (klik pos untuk ubah nama/emoji, jadikan default, atau hapus):\n\n`;

  for (const w of userWallets) {
    const defBadge = w.id === user.defaultWalletId ? " ⭐ <i>(Default)</i>" : "";
    html += `${getWalletIcon(w.type, w.emoji)} <b>${escapeHtml(w.name)}</b>${defBadge}: ${formatRupiah(w.balance)}\n`;
  }

  return {
    html,
    kb: getManageWalletsKeyboard(userWallets, user.defaultWalletId),
  };
}

async function buildKeluargaView(
  user: { id: number; householdId?: number | null; timezone: string },
  periodMonth?: string
) {
  if (!user.householdId) {
    const html =
      `👨‍👩‍👧 <b>PENGELOLAAN KEUANGAN KELUARGA (SUAMI–ISTRI)</b>\n\n` +
      `Hubungkan akun Telegram Suami &amp; Istri agar kalian bisa:\n` +
      `• Punya <b>dompet, gaji, &amp; absensi masing-masing</b>\n` +
      `• Berbagi <b>🏠 Kas Keluarga</b> bersama\n` +
      `• Menggabungkan kategori <b>🍽️ Uang Makan</b>, <b>🏠 Uang Kos</b>, &amp; kategori gabungan lain secara otomatis\n` +
      `• Saling memantau ringkasan secara transparan\n\n` +
      `<i>Pilih langkah pertama di bawah:</i>`;
    return { html, kb: getFamilyOnboardingKeyboard() };
  }

  const targetMonth = periodMonth || getCurrentMonthPeriod(user.timezone);
  const ov = await getHouseholdOverview(user.householdId, targetMonth, user.timezone);

  let html =
    `👨‍👩‍👧 <b>RINGKASAN KELUARGA</b>\n` +
    `📅 Periode: <b>${formatPeriodLabel(targetMonth)}</b>\n\n`;

  // 1. Kas Keluarga
  if (ov.sharedWallet) {
    const contribStr = ov.membersSummary
      .filter((m) => m.kasContribution > 0)
      .map((m) => `${escapeHtml(m.roleShort)} ${formatCompactRupiah(m.kasContribution)}`)
      .join(" • ");

    html +=
      `🏠 <b>${escapeHtml(ov.sharedWallet.name)}:</b> ${formatRupiah(ov.sharedWallet.balance)}\n` +
      (contribStr ? `   🤝 Setoran bulan ini: ${contribStr}\n` : `   <i>Belum ada setoran patungan bulan ini.</i>\n`);
  }

  // 2. Kategori Gabungan
  html += `\n📂 <b>Pengeluaran Gabungan (Total: ${formatRupiah(ov.sharedExpensesTotal)})</b>\n`;
  if (ov.sharedCategoriesBreakdown.length === 0) {
    html += `   <i>Belum ada kategori gabungan.</i>\n`;
  } else {
    for (const c of ov.sharedCategoriesBreakdown) {
      const parts: string[] = [];
      if (c.fromKas > 0) parts.push(`Kas ${formatCompactRupiah(c.fromKas)}`);
      for (const mb of c.byMembers) {
        parts.push(`${escapeHtml(mb.roleShort)} ${formatCompactRupiah(mb.amount)}`);
      }
      const detail = parts.length > 0 ? ` <i>(${parts.join(" • ")})</i>` : "";
      html += `• ${c.emoji} <b>${escapeHtml(c.name)}:</b> ${formatRupiah(c.total)}${detail}\n`;
    }
  }

  // 3. Transparansi Ringkasan Pribadi Suami & Istri
  html += `\n👥 <b>Ringkasan Masing-Masing (Transparan)</b>\n`;
  for (const m of ov.membersSummary) {
    html +=
      `${escapeHtml(m.roleLabel)} (${escapeHtml(m.firstName)}):\n` +
      `   💳 Saldo Pribadi: <b>${formatRupiah(m.personalBalance)}</b>\n` +
      `   💸 Keluar Pribadi: ${formatCompactRupiah(m.monthlyPersonalExpense)} | 💵 Masuk: ${formatCompactRupiah(m.monthlyIncome)}\n` +
      `   🚗 Kerja: <b>${m.daysWorked} hari</b> | 💼 Est. Gaji: ${formatCompactRupiah(m.estimatedSalary)}\n`;
  }

  if (ov.memberCount < 2) {
    html += `\n💡 <i>Pasangan belum bergabung. Klik <b>💑 Undang / Kelola Keluarga</b> untuk mendapatkan link undangan.</i>\n`;
  }

  // 4. Tabungan Bersama
  if (ov.sharedGoalsSummary.count > 0) {
    const pct =
      ov.sharedGoalsSummary.totalTarget > 0
        ? Math.min(
            100,
            Math.round((ov.sharedGoalsSummary.totalCurrent / ov.sharedGoalsSummary.totalTarget) * 100)
          )
        : 0;
    html += `\n🎯 <b>Tabungan Keluarga (${ov.sharedGoalsSummary.count} target):</b> ${formatRupiah(ov.sharedGoalsSummary.totalCurrent)} / ${formatRupiah(ov.sharedGoalsSummary.totalTarget)} (${pct}%)`;
  }

  return { html, kb: getFamilyOverviewKeyboard(targetMonth) };
}

function formatPosBadge(item: {
  allocationType?: string;
  percentage: number;
  fixedAmount?: number;
}): string {
  if (item.allocationType === "fixed") {
    return formatRupiah(item.fixedAmount || 0);
  }
  if (item.allocationType === "remainder") {
    return "Sisa gaji";
  }
  return `${item.percentage}%`;
}

async function buildPaydayConfigView(user: {
  id: number;
  householdId?: number | null;
}) {
  const allocations = await getOrInitPaydayAllocations(user.id, user.householdId);
  const manualTotal = getManualAllocationsTotal(allocations);
  const hasManual = allocations.some(
    (a) => a.allocationType === "fixed" || a.allocationType === "remainder"
  );

  let html = `🎛️ <b>ATUR POS PEMBAGIAN GAJIAN</b>\n\n`;
  if (allocations.length === 0) {
    html += `<i>Belum ada pos. Tap tombol di bawah untuk membuat pos nominal manual.</i>\n`;
  } else {
    allocations.forEach((a, idx) => {
      const dest = a.walletName ? ` → ${escapeHtml(a.walletName)}` : "";
      const goalTag = a.goalName ? ` + ${escapeHtml(a.goalName)}` : "";
      html += `${idx + 1}. ${a.emoji} <b>${escapeHtml(a.name)}</b> (<b>${formatPosBadge(a)}</b>)${dest}${goalTag}\n`;
    });
    if (hasManual && manualTotal > 0) {
      html += `\n💵 <b>Total Nominal Pos Tetap:</b> ${formatRupiah(manualTotal)}\n`;
    }
  }
  html += `\n<i>Klik salah satu pos di bawah untuk ubah nominal/dompet, atau atur pos manual baru:</i>`;

  return { html, kb: getPaydayConfigKeyboard(allocations) };
}

async function buildPaydayPreviewView(
  user: {
    id: number;
    timezone: string;
    householdId?: number | null;
  },
  amount: number,
  periodMonth: string
) {
  const allocations = await getOrInitPaydayAllocations(user.id, user.householdId);
  const summary = computePaydayBreakdown(amount, allocations);

  let html = `💸 <b>SIMULASI BAGI GAJIAN (${formatPeriodLabel(periodMonth)})</b>\n`;
  html += `Total Gaji: <b>${formatRupiah(amount)}</b>\n\n`;

  summary.items.forEach((item, idx) => {
    const dest = item.walletName ? ` → ${escapeHtml(item.walletName)}` : "";
    const goalTag = item.goalName ? ` + ${escapeHtml(item.goalName)}` : "";
    const labelSuffix =
      item.allocationType === "percent"
        ? ` (${item.percentage}%)`
        : item.allocationType === "remainder"
        ? ` (Sisa)`
        : "";
    html += `${idx + 1}. ${item.emoji} <b>${escapeHtml(item.name)}</b>${labelSuffix}${dest}${goalTag}: <b>${formatRupiah(item.amount)}</b>\n`;
  });

  if (summary.unallocatedRemainder > 0) {
    html += `• 🏦 <b>Sisa Gaji</b> → Bank/Default: <b>${formatRupiah(summary.unallocatedRemainder)}</b>\n`;
  }

  if (summary.exceedsSalary) {
    html += `\n⚠️ <i>Total pos tetap (${formatRupiah(summary.requestedFixedTotal)}) melebihi gaji (${formatRupiah(amount)}). Sebagian pos disesuaikan di simulasi ini.</i>\n`;
  }

  html += `\n<i>Klik tombol di bawah untuk langsung memasukkan gaji ke tiap dompet &amp; tabungan:</i>`;

  const kb = new InlineKeyboard()
    .text("✅ Terapkan Pembagian Sekarang", `flow:split:exec:${amount}:${periodMonth}`)
    .row()
    .text("✏️ Ganti Nominal Gaji", "flow:split:custom_amt")
    .text("🎛️ Ubah Pos Manual", "flow:split:config")
    .row()
    .text("🔙 Batal", "act:gaji_hub");

  return { html, kb };
}

async function buildGajiTabunganHubView(user: {
  id: number;
  timezone: string;
  householdId?: number | null;
}) {
  const currentMonth = getCurrentMonthPeriod(user.timezone);
  const [est, allocations, goalsRes] = await Promise.all([
    calculateSalaryEstimation(user.id, currentMonth, user.timezone),
    getOrInitPaydayAllocations(user.id, user.householdId),
    getSavingGoalsForUser(user.id, user.householdId),
  ]);

  const manualTotal = getManualAllocationsTotal(allocations);
  const targetSalaryForPreview =
    est.netEstimatedSalary > 0 ? est.netEstimatedSalary : manualTotal;

  let html =
    `💰 <b>GAJI, BAGI POS &amp; TABUNGAN</b>\n` +
    `📅 Periode: <b>${formatPeriodLabel(currentMonth)}</b>\n\n` +
    `💼 <b>Estimasi Gaji Pribadiku:</b> ${formatRupiah(est.netEstimatedSalary)}\n` +
    `   • ${est.payType === "daily" ? "Upah Harian" : "Gaji Bulanan (Utuh)"} • 🚗 ${est.daysWorked} hari hadir • Tgl gajian ${est.payDay} (${
      est.daysUntilPayday === 0 ? "Hari ini! 🎉" : `H-${est.daysUntilPayday}`
    })\n\n`;

  html += `🎛️ <b>Pos Bagi Gajian Aktif:</b>\n`;
  const summary = computePaydayBreakdown(targetSalaryForPreview, allocations);
  for (const item of summary.items) {
    const dest = item.walletName ? ` → ${escapeHtml(item.walletName)}` : "";
    const goalTag = item.goalName ? ` + ${escapeHtml(item.goalName)}` : "";
    if (item.allocationType === "fixed") {
      const amtLabel =
        targetSalaryForPreview > 0 && item.amount !== item.fixedAmount
          ? `<b>${formatRupiah(item.amount)}</b> <i>(target ${formatCompactRupiah(item.fixedAmount)})</i>`
          : `<b>${formatRupiah(item.fixedAmount)}</b>`;
      html += `• ${item.emoji} ${escapeHtml(item.name)}${dest}${goalTag}: ${amtLabel}\n`;
    } else if (item.allocationType === "remainder") {
      const amtLabel =
        targetSalaryForPreview > 0 ? `: <b>${formatRupiah(item.amount)}</b>` : "";
      html += `• ${item.emoji} ${escapeHtml(item.name)} (<i>Sisa gaji</i>)${dest}${goalTag}${amtLabel}\n`;
    } else {
      const amtLabel =
        targetSalaryForPreview > 0 ? `: <b>${formatRupiah(item.amount)}</b>` : "";
      html += `• ${item.emoji} ${escapeHtml(item.name)} (<b>${item.percentage}%</b>)${dest}${goalTag}${amtLabel}\n`;
    }
  }
  if (summary.unallocatedRemainder > 0) {
    html += `• 🏦 Sisa Gaji → Bank/Default: <b>${formatRupiah(summary.unallocatedRemainder)}</b>\n`;
  }

  html += `\n🎯 <b>Target Tabungan (${goalsRes.goals.length} aktif):</b> ${formatRupiah(goalsRes.totalSaved)}`;
  if (goalsRes.totalTarget > 0) {
    const pct = Math.min(100, Math.round((goalsRes.totalSaved / goalsRes.totalTarget) * 100));
    html += ` / ${formatRupiah(goalsRes.totalTarget)} (${pct}%)`;
  }

  return {
    html,
    kb: getGajiTabunganHubKeyboard(targetSalaryForPreview, currentMonth),
  };
}

async function buildTabunganView(user: { id: number; householdId?: number | null }) {
  const { goals, totalSaved, totalTarget } = await getSavingGoalsForUser(
    user.id,
    user.householdId
  );

  let html = `🎯 <b>TARGET TABUNGAN KELUARGA &amp; PRIBADI</b>\n\n`;

  if (goals.length === 0) {
    html +=
      `<i>Belum ada target tabungan.</i>\n\n` +
      `💡 Buat target seperti <b>🛡️ Dana Darurat</b>, <b>🏠 DP Rumah</b>, atau <b>📱 HP Baru</b> agar jatah tabungan gajian otomatis terpantau!`;
  } else {
    for (const g of goals) {
      const scopeBadge = g.isShared ? "👨‍👩‍👧 Keluarga" : "👤 Pribadi";
      const bar = renderProgressBar(g.percentage, 8);
      const doneTag = g.isCompleted ? " 🎉 TERCAPAI!" : "";
      html +=
        `${g.emoji} <b>${escapeHtml(g.name)}</b> <i>(${scopeBadge})</i>${doneTag}\n` +
        `<code>[${bar}]</code> <b>${g.percentage}%</b>\n` +
        `💰 ${formatRupiah(g.currentAmount)} / ${formatRupiah(g.targetAmount)}\n\n`;
    }
    html += `━━━━━━━━━━━━━━━\n💎 <b>Total Terkumpul:</b> ${formatRupiah(totalSaved)} / ${formatRupiah(totalTarget)}`;
  }

  return {
    html,
    kb: getSavingGoalsKeyboard(goals, Boolean(user.householdId)),
  };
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
      const famTag = tx.isShared ? " 👨‍👩‍👧" : "";
      html += `${idx + 1}. ${emoji} ${escapeHtml(tx.note || "-")}${famTag} (<i>${escapeHtml(tx.walletName)}</i>): <b>${sign}${formatRupiah(tx.amount)}</b>\n`;
    });
  } else {
    html += `<i>Belum ada transaksi yang dicatat hari ini.</i>`;
  }

  const kb = new InlineKeyboard()
    .text("💸 Catat Uang", "flow:catat:start")
    .text("🧾 Kelola / Hapus", "act:riwayat")
    .row()
    .text("🔙 Dashboard", "act:dashboard");

  return { html, kb };
}

async function buildGajiDetailView(userId: number, timezone: string) {
  const est = await calculateSalaryEstimation(userId, undefined, timezone);

  let html = `💼 <b>PROFIL &amp; ESTIMASI GAJI (${formatPeriodLabel(est.periodMonth)})</b>\n\n`;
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

  const kb = new InlineKeyboard()
    .text("⚙️ Atur Pokok & Tunjangan", "flow:setgaji:start")
    .text("➖ Potongan Rutin", "flow:sg:ded:start")
    .row()
    .text("🔙 Gaji & Tabungan", "act:gaji_hub")
    .text("🏠 Menu", "act:dashboard");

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

  let html = `📊 <b>LAPORAN PRIBADI (${formatPeriodLabel(report.periodMonth)})</b>\n\n`;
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
    { label: "👨‍👩‍👧 Laporan Keluarga", data: `act:keluarga:${periodMonth}` },
    { label: "📁 Unduh CSV", data: `act:export:${periodMonth}` },
  ]);

  return { html, kb };
}

async function buildRiwayatView(
  userId: number,
  timezone: string,
  householdId?: number | null
) {
  const recent = await getRecentTransactions(userId, 8, timezone, householdId);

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
      const badge =
        tx.categoryEmoji ||
        (tx.type === "transfer" ? "🔄" : tx.type === "adjustment" ? "⚖️" : "📝");
      const famTag = tx.isShared ? " 👨‍👩‍👧" : "";
      html +=
        `<b>#${idx + 1}</b> [${tx.dateStr}] ${badge} ${escapeHtml(tx.note || "-")}${famTag}\n` +
        `   <i>${escapeHtml(walletLabel)}</i> • <b>${sign}${formatRupiah(tx.amount)}</b>\n`;
    });
    html += `\n<i>Klik tombol nomor di bawah untuk menghapus transaksi yang salah:</i>`;
  }

  return { html, kb: getRecentTransactionsKeyboard(recent) };
}

async function buildBudgetView(userId: number, timezone: string) {
  const currentMonth = getCurrentMonthPeriod(timezone);
  const summary = await getBudgetSummary(userId, currentMonth, timezone);

  let html = `🎯 <b>STATUS ANGGARAN (${formatPeriodLabel(currentMonth)})</b>\n\n`;
  if (summary.budgets.length === 0) {
    html +=
      `<i>Belum ada anggaran kategori yang diatur.</i>\n\n` +
      `💡 Tap tombol di bawah untuk menentukan batas pengeluaran bulanan per kategori.`;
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
    .text("🔙 Dashboard", "act:dashboard");

  return { html, kb };
}

async function buildSettingsView(user: {
  id: number;
  defaultWalletId: number | null;
  familyRole?: string | null;
  firstName: string;
  settings: any;
}) {
  const userWallets = await db
    .select()
    .from(wallets)
    .where(
      and(
        eq(wallets.userId, user.id),
        eq(wallets.isShared, false),
        eq(wallets.isArchived, false)
      )
    );

  const defWallet =
    userWallets.find((w) => w.id === user.defaultWalletId) || userWallets[0];

  const morningOn = user.settings?.reminderAttendanceMorning !== false;
  const nightOn = user.settings?.enableNightSummary !== false;
  const partnerOn = user.settings?.notifyPartnerOnSharedTx !== false;
  const daysLabel = getReminderDaysLabel(user.settings?.reminderDays);

  const html =
    `⚙️ <b>PENGATURAN PENGGUNA</b>\n\n` +
    `👤 <b>Peran:</b> ${escapeHtml(getFamilyRoleLabel(user.familyRole, user.firstName))}\n` +
    `💳 <b>Pos Alokasi Default:</b> ${defWallet ? `${getWalletIcon(defWallet.type, defWallet.emoji)} ${escapeHtml(defWallet.name)}` : "-"}\n` +
    `💑 <b>Info Ringan ke Pasangan (Transaksi Gabungan):</b> ${partnerOn ? "Aktif ✅" : "Nonaktif 🔕"}\n` +
    `🌅 <b>Pengingat Absen Pagi (07:30 WIB):</b> ${morningOn ? "Aktif ✅" : "Nonaktif 🔕"}\n` +
    `📅 <b>Jadwal Hari Absen:</b> ${daysLabel}\n` +
    `🌙 <b>Rekap Malam (21:00 WIB):</b> ${nightOn ? "Aktif ✅" : "Nonaktif 🔕"}\n\n` +
    `<i>Klik tombol di bawah untuk menyesuaikan preferensimu:</i>`;

  return { html, kb: getSettingsKeyboard(morningOn, nightOn, partnerOn) };
}

// =============================================================================
// BOT FACTORY
// =============================================================================

export function createBot() {
  const bot = new Bot(env.BOT_TOKEN);

  bot.api.config.use(autoRetry());

  // Global Error Boundary (wajib di mode Webhook agar tidak pernah melempar HTTP 500 ke Telegram)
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

  // Rate limiter ramah-GUI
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

  // Private Chat only
  bot.use(async (ctx, next) => {
    if (ctx.chat && ctx.chat.type !== "private") {
      await ctx.reply(
        "🔒 Demi keamanan dan privasi keluarga, bot ini digunakan melalui Private Chat masing-masing (Suami & Istri terhubung otomatis via Kode Undang)."
      );
      return;
    }
    return next();
  });

  // Smart Whitelist & Household Pairing Middleware
  bot.use(async (ctx, next) => {
    if (!ctx.from) return;

    const msgText = ctx.message?.text?.trim() || "";
    const joinDeepLink = msgText.match(/^\/start(?:@\w+)?\s+join_([A-Za-z0-9]+)$/i);

    const existingUser = await getUserByTelegramId(ctx.from.id);
    const allowedByEnv = isUserAllowed(ctx.from.id);

    // Lolos jika: di whitelist env, ATAU sudah terdaftar sebagai anggota keluarga di DB
    if (allowedByEnv || existingUser) {
      const user = existingUser || (await getOrCreateUser(ctx.from));
      (ctx as any).dbUser = user;
      return next();
    }

    // Jika belum di whitelist & belum terdaftar, cek apakah datang membawa Link Kode Undang Keluarga valid!
    if (joinDeepLink && joinDeepLink[1]) {
      const validHh = await findValidHouseholdByInviteCode(joinDeepLink[1]);
      if (validHh) {
        const joinRes = await joinHouseholdByCode(ctx.from, joinDeepLink[1]);
        (ctx as any).dbUser = joinRes.user;
        (ctx as any).justJoinedHousehold = joinRes;
        return next();
      }
    }

    if (ctx.callbackQuery) {
      await safeAnswerCallback(ctx, "⛔ Akses ditolak.", true);
    } else {
      await ctx.reply(
        "⛔ Maaf, bot ini bersifat privat. Jika kamu pasangan yang diundang, silakan klik <b>Link Undangan Keluarga</b> yang dikirim oleh pasanganmu.",
        { parse_mode: "HTML" }
      );
    }
  });

  // ===========================================================================
  // COMMAND HANDLERS
  // ===========================================================================

  bot.command("start", async (ctx) => {
    let user = (ctx as any).dbUser;
    const preJoined = (ctx as any).justJoinedHousehold;
    const arg = ctx.match.trim();

    // Tangani deep link /start join_XXXXXX untuk user yang sudah terdaftar sebelumnya
    if (!preJoined && /^join_[A-Za-z0-9]+$/i.test(arg)) {
      try {
        const joinRes = await joinHouseholdByCode(ctx.from!, arg.replace(/^join_/i, ""));
        user = joinRes.user;
        (ctx as any).dbUser = user;

        if (!joinRes.alreadyMember && joinRes.partner) {
          await bot.api
            .sendMessage(
              joinRes.partner.telegramId,
              `🎉 <b>Pasangan Berhasil Bergabung!</b>\n\n` +
                `${escapeHtml(getFamilyRoleLabel(user.familyRole, user.firstName))} (<b>${escapeHtml(user.firstName)}</b>) kini terhubung ke <b>${escapeHtml(joinRes.household.name)}</b>.\n` +
                `Kalian sekarang berbagi <b>🏠 Kas Keluarga</b> serta kategori <b>🍽️ Uang Makan</b> &amp; <b>🏠 Uang Kos</b>!`,
              { parse_mode: "HTML" }
            )
            .catch(() => {});
        }

        await ctx.reply(
          `🎉 <b>Selamat Datang di ${escapeHtml(joinRes.household.name)}!</b>\n\n` +
            `Akunmu telah terhubung sebagai <b>${escapeHtml(getFamilyRoleLabel(user.familyRole, user.firstName))}</b>.\n` +
            `4 pos alokasi pribadimu (<b>Harian &amp; Transport, Kebutuhan &amp; Tagihan, Tabungan, Jajan &amp; Lainnya</b>) dan <b>🏠 Kas Keluarga</b> sudah siap dipakai!`,
          { parse_mode: "HTML" }
        );
      } catch (err: any) {
        await ctx.reply(`❌ ${escapeHtml(err?.message || "Gagal bergabung ke keluarga.")}`);
      }
    } else if (preJoined) {
      if (preJoined.partner) {
        await bot.api
          .sendMessage(
            preJoined.partner.telegramId,
            `🎉 <b>Pasangan Berhasil Bergabung!</b>\n\n` +
              `${escapeHtml(getFamilyRoleLabel(user.familyRole, user.firstName))} (<b>${escapeHtml(user.firstName)}</b>) kini terhubung ke <b>${escapeHtml(preJoined.household.name)}</b>!`,
            { parse_mode: "HTML" }
          )
          .catch(() => {});
      }

      await ctx.reply(
        `🎉 <b>Selamat Datang di ${escapeHtml(preJoined.household.name)}!</b>\n\n` +
          `Akunmu otomatis terdaftar sebagai <b>${escapeHtml(getFamilyRoleLabel(user.familyRole, user.firstName))}</b>.\n` +
          `4 pos alokasi pribadimu (<b>Harian &amp; Transport, Kebutuhan &amp; Tagihan, Tabungan, Jajan &amp; Lainnya</b>) dan <b>🏠 Kas Keluarga</b> siap dipakai!`,
        { parse_mode: "HTML" }
      );
    }

    const html = await buildDashboardHtml(user);
    await ctx.reply(html, {
      parse_mode: "HTML",
      reply_markup: getDashboardKeyboard(),
    });

    await ctx.reply("💡 4 tombol cepat tersedia di bawah layar kamu:", {
      reply_markup: getMainMenuKeyboard(),
    });
  });

  bot.command("menu", async (ctx) => {
    const user = (ctx as any).dbUser;
    const html = await buildDashboardHtml(user);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: getDashboardKeyboard() });
  });

  bot.command("absen", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildAbsenMenuView(user);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("keluarga", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildKeluargaView(user);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("saldo", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildSaldoView(user);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("tabungan", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildTabunganView(user);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("gajian", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildGajiTabunganHubView(user);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("gaji", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildGajiTabunganHubView(user);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("hariini", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildTodayView(user.id, user.timezone);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("riwayat", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildRiwayatView(user.id, user.timezone, user.householdId);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("rekapabsen", async (ctx) => {
    const user = (ctx as any).dbUser;
    const arg = ctx.match.trim();
    const periodMonth = /^\d{4}-\d{2}$/.test(arg) ? arg : getCurrentMonthPeriod(user.timezone);
    const { html, kb } = await buildRekapAbsenView(user.id, periodMonth);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("laporan", async (ctx) => {
    const user = (ctx as any).dbUser;
    const arg = ctx.match.trim();
    const targetMonth = /^\d{4}-\d{2}$/.test(arg) ? arg : getCurrentMonthPeriod(user.timezone);
    const { html, kb } = await buildLaporanView(user.id, targetMonth, user.timezone);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("budget", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildBudgetView(user.id, user.timezone);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("pengaturan", async (ctx) => {
    const user = (ctx as any).dbUser;
    const { html, kb } = await buildSettingsView(user);
    await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("transfer", async (ctx) => {
    const user = (ctx as any).dbUser;
    const args = ctx.match.trim().split(/\s+/).filter(Boolean);

    if (args.length < 3) {
      const userWallets = await getAccessibleWallets(user.id, user.householdId);
      await ctx.reply("🔄 <b>PILIH DOMPET ASAL:</b>", {
        parse_mode: "HTML",
        reply_markup: getTransferFromKeyboard(userWallets),
      });
      return;
    }

    const parsed = parseQuickTransaction(`transfer ${args[0] || ""}`);
    if (!parsed || parsed.amount <= 0) {
      await ctx.reply(
        "❌ Nominal tidak valid. Contoh: <code>/transfer 200rb bank kas</code> atau <code>/transfer 100rb bank ewallet</code>",
        { parse_mode: "HTML" }
      );
      return;
    }

    try {
      const res = await transferFunds(
        user.id,
        args[1] || "",
        args[2] || "",
        parsed.amount,
        undefined,
        user.householdId
      );
      const kb = new InlineKeyboard();
      if (res.transaction) kb.text("🗑️ Batalkan (Undo)", `tx:delete:${res.transaction.id}`).row();
      kb.text("💳 Cek Saldo", "act:saldo").text("🏠 Menu", "act:dashboard");

      await ctx.reply(
        `✅ <b>Transfer Saldo Berhasil!</b>\n\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(res.amount)}\n` +
          `📤 <b>Dari:</b> ${escapeHtml(res.fromName)}\n` +
          `📥 <b>Ke:</b> ${escapeHtml(res.toName)}`,
        { parse_mode: "HTML", reply_markup: kb }
      );

      if (res.isShared) {
        const who = getFamilyRoleShort(user.familyRole, user.firstName);
        await notifyPartnerIfShared(
          bot,
          user,
          `🤝 <b>Info Kas Keluarga:</b> <b>${escapeHtml(who)}</b> memindahkan <b>${formatRupiah(res.amount)}</b> (${escapeHtml(res.fromName)} → ${escapeHtml(res.toName)}).`
        );
      }
    } catch (err: any) {
      await ctx.reply(`❌ ${escapeHtml(err?.message || "Gagal melakukan transfer.")}`);
    }
  });

  bot.command("export", async (ctx) => {
    const user = (ctx as any).dbUser;
    const arg = ctx.match.trim();
    const targetMonth = /^\d{4}-\d{2}$/.test(arg) ? arg : undefined;
    const csvText = await generateTransactionsCsv(
      user.id,
      targetMonth,
      user.timezone,
      user.householdId
    );
    const filename = targetMonth ? `transaksi-${targetMonth}.csv` : "semua-transaksi.csv";
    await ctx.replyWithDocument(new InputFile(Buffer.from(csvText, "utf-8"), filename), {
      caption: `📁 <b>Export Transaksi Selesai!</b>\nPeriode: <b>${targetMonth ? formatPeriodLabel(targetMonth) : "Semua Waktu"}</b>`,
      parse_mode: "HTML",
    });
  });

  bot.command("bantuan", async (ctx) => {
    const help =
      `📖 <b>PANDUAN SINGKAT BOT KELUARGA &amp; KERJA</b>\n\n` +
      `🎛️ <b>4 Tombol Utama di Bawah Layar:</b>\n` +
      `• <b>🚗 Absen Kerja:</b> 1-tap Berangkat / Tidak Masuk + Kalender &amp; Absen Susulan.\n` +
      `• <b>💸 Catat Uang:</b> pilih kategori (<b>🍽️ Uang Makan</b>, <b>🏠 Uang Kos</b>, atau pribadi) lalu tap/ketik nominal.\n` +
      `• <b>👨‍👩‍👧 Keluarga:</b> hubungkan Suami–Istri, pantau <b>🏠 Kas Keluarga</b>, laporan gabungan, &amp; tambah kategori gabungan.\n` +
      `• <b>💳 Saldo &amp; Gaji:</b> cek/kelola pos alokasi uang (<b>Harian &amp; Transport, Kebutuhan &amp; Tagihan, Tabungan, Jajan &amp; Lainnya</b>), <b>🎯 Tabungan</b>, &amp; <b>💰 Bagi Gajian</b>.\n\n` +
      `⚡ <b>Ketik Cepat (Opsional):</b>\n` +
      `• <code>uang makan 35rb @kas</code> <i>(potong Kas Keluarga)</i>\n` +
      `• <code>uang kos 800rb @kebutuhan</code> <i>(pos Kebutuhan &amp; Tagihan)</i>\n` +
      `• <code>kopi 18rb @jajan</code> <i>(pos Jajan &amp; Lainnya)</i>\n` +
      `• <code>kemarin parkir 5rb @harian</code> <i>(otomatis tercatat kemarin)</i>`;

    const kb = new InlineKeyboard().text("🏠 Buka Dashboard", "act:dashboard");
    await ctx.reply(help, { parse_mode: "HTML", reply_markup: kb });
  });

  // ===========================================================================
  // MENU BUTTONS, FORCE-REPLY CUSTOM INPUTS & NATURAL TEXT PARSER
  // ===========================================================================

  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text.trim();
    const user = (ctx as any).dbUser;
    const today = getTodayDate(user.timezone);

    // 1. Reply Keyboard 4 Tombol Baru (+ kompatibilitas tombol lama)
    if (text === "🚗 Absen Kerja") {
      const { html, kb } = await buildAbsenMenuView(user);
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
      return;
    }

    if (text === "💸 Catat Uang" || text === "💸 Catat Keuangan") {
      const cats = await getAccessibleCategories(user.id, "expense", user.householdId);
      await ctx.reply(
        "💸 <b>CATAT PENGELUARAN (Langkah 1/2)</b>\n\nPilih kategori di bawah (kategori bertanda 👨‍👩‍👧 otomatis digabung ke Keluarga):",
        {
          parse_mode: "HTML",
          reply_markup: getQuickCategoryKeyboard("expense", cats),
        }
      );
      return;
    }

    if (text === "👨‍👩‍👧 Keluarga") {
      const { html, kb } = await buildKeluargaView(user);
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
      return;
    }

    if (text === "💳 Saldo & Gaji") {
      const { html, kb } = await buildSaldoView(user);
      const combinedKb = kb
        .row()
        .text("💰 Gaji, Pos & Tabungan", "act:gaji_hub");
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: combinedKb });
      return;
    }

    // Kompatibilitas tombol lama bila user belum menekan /start ulang
    if (text === "🎛️ Dashboard Menu Lengkap") {
      const html = await buildDashboardHtml(user);
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: getDashboardKeyboard() });
      return;
    }
    if (text === "🚗 Berangkat Kerja") {
      const { isUpdate } = await logAttendance(user.id, today, "berangkat");
      const title = isUpdate ? "🔄 Status kehadiran diperbarui!" : "✅ Berhasil absen berangkat kerja!";
      await ctx.reply(
        `<b>${title}</b>\n📅 Tanggal: <b>${formatDisplayDate(today, user.timezone)}</b>\n\nIngin sekalian mencatat ongkos hari ini?`,
        { parse_mode: "HTML", reply_markup: getOngkosBerangkatKeyboard(today) }
      );
      return;
    }
    if (text === "🏖️ Tidak Masuk") {
      await ctx.reply(
        `📅 Tanggal: <b>${formatDisplayDate(today, user.timezone)}</b>\nPilih keterangan tidak masuk kerja:`,
        { parse_mode: "HTML", reply_markup: getTidakMasukKeyboard(today) }
      );
      return;
    }
    if (text === "📊 Laporan Hari Ini") {
      const { html, kb } = await buildTodayView(user.id, user.timezone);
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
      return;
    }
    if (text === "💳 Saldo Dompet") {
      const { html, kb } = await buildSaldoView(user);
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
      return;
    }
    if (text === "💼 Info & Estimasi Gaji") {
      const { html, kb } = await buildGajiTabunganHubView(user);
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
      return;
    }

    // =========================================================================
    // 2. PENANGANAN BALASAN FORCE-REPLY
    // =========================================================================
    const replyTo = ctx.message.reply_to_message?.text || "";

    // 2A. Gabung Keluarga via Kode Undang Manual: [JOIN_FAM]
    if (replyTo.includes("[JOIN_FAM]")) {
      try {
        const joinRes = await joinHouseholdByCode(ctx.from!, text);
        const joinedUser = joinRes.user;

        if (!joinRes.alreadyMember && joinRes.partner) {
          await bot.api
            .sendMessage(
              joinRes.partner.telegramId,
              `🎉 <b>Pasangan Berhasil Bergabung!</b>\n\n${escapeHtml(
                getFamilyRoleLabel(joinedUser.familyRole, joinedUser.firstName)
              )} kini terhubung ke <b>${escapeHtml(joinRes.household.name)}</b>.`,
              { parse_mode: "HTML" }
            )
            .catch(() => {});
        }

        const { html, kb } = await buildKeluargaView(joinedUser);
        await ctx.reply(
          `🎉 <b>Berhasil bergabung ke ${escapeHtml(joinRes.household.name)}!</b>\n\n${html}`,
          { parse_mode: "HTML", reply_markup: kb }
        );
      } catch (err: any) {
        await ctx.reply(`❌ ${escapeHtml(err?.message || "Kode undangan tidak valid.")}`);
      }
      return;
    }

    // 2B. Tambah Kategori Gabungan Keluarga: [ADDCAT_SHARED]
    if (replyTo.includes("[ADDCAT_SHARED]")) {
      if (!user.householdId) {
        await ctx.reply("❌ Buat atau gabung Keluarga terlebih dahulu di menu 👨‍👩‍👧 Keluarga.");
        return;
      }
      const tokens = text.split(/\s+/).filter(Boolean);
      let emoji = "👨‍👩‍👧";
      let catName = text;
      if (tokens.length >= 2 && tokens[0] && !/^[a-zA-Z0-9]+$/.test(tokens[0])) {
        emoji = tokens[0];
        catName = tokens.slice(1).join(" ");
      }
      if (!catName.trim()) {
        await ctx.reply("❌ Nama kategori tidak boleh kosong. Contoh: <code>🍼 Keperluan Anak</code>", {
          parse_mode: "HTML",
        });
        return;
      }

      const created = await createSharedCategory(
        user.householdId,
        user.id,
        "expense",
        emoji,
        catName
      );

      const who = getFamilyRoleShort(user.familyRole, user.firstName);
      await notifyPartnerIfShared(
        bot,
        user,
        `📂 <b>Kategori Gabungan Baru:</b> <b>${escapeHtml(who)}</b> menambahkan ${created?.emoji || emoji} <b>${escapeHtml(created?.name || catName)}</b> ke Keluarga.`
      );

      const kb = new InlineKeyboard()
        .text("💸 Catat di Kategori Ini", `flow:catat:cat:expense:${created?.id || 0}`)
        .text("👨‍👩‍👧 Ringkasan Keluarga", "act:keluarga");

      await ctx.reply(
        `✅ <b>Kategori Gabungan Keluarga Ditambahkan!</b>\n\n` +
          `${created?.emoji || emoji} <b>${escapeHtml(created?.name || catName)}</b>\n` +
          `<i>Kategori ini kini langsung muncul di bot Suami maupun Istri.</i>`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 2C. Setor Custom ke Kas Keluarga: [KAS_SETOR:walletId]
    if (replyTo.includes("[KAS_SETOR:")) {
      const match = replyTo.match(/\[KAS_SETOR:(\d+)\]/);
      const fromWalletId = parseInt(match?.[1] || "0", 10);
      const parsed = parseQuickTransaction(`setor ${text}`);

      if (!parsed || parsed.amount <= 0 || !user.householdId) {
        await ctx.reply("❌ Nominal setoran tidak valid. Contoh: <code>500rb</code> atau <code>1.200.000</code>", {
          parse_mode: "HTML",
        });
        return;
      }

      const res = await contributeToFamilyFund(
        user.id,
        user.householdId,
        fromWalletId,
        parsed.amount
      );
      const who = getFamilyRoleShort(user.familyRole, user.firstName);
      await notifyPartnerIfShared(
        bot,
        user,
        `🤝 <b>Setoran Kas Keluarga:</b> <b>${escapeHtml(who)}</b> menyetor <b>+${formatRupiah(res.amount)}</b> ke <b>🏠 ${escapeHtml(res.toName)}</b>.`
      );

      const kb = new InlineKeyboard();
      if (res.transaction) kb.text("🗑️ Batalkan (Undo)", `tx:delete:${res.transaction.id}`).row();
      kb.text("👨‍👩‍👧 Ringkasan Keluarga", "act:keluarga").text("🏠 Menu", "act:dashboard");

      await ctx.reply(
        `✅ <b>Berhasil Setor ke Kas Keluarga!</b>\n\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(res.amount)}\n` +
          `📤 <b>Dari:</b> ${escapeHtml(res.fromName)}\n` +
          `🏠 <b>Ke:</b> ${escapeHtml(res.toName)}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 2D. Buat Target Tabungan Baru: [GOAL_NEW:shared|personal]
    if (replyTo.includes("[GOAL_NEW:")) {
      const match = replyTo.match(/\[GOAL_NEW:(shared|personal)\]/);
      const isShared = match?.[1] === "shared" && Boolean(user.householdId);
      const parsedGoal = parseSavingGoalInput(text);

      if (!parsedGoal.ok) {
        await ctx.reply(`❌ ${escapeHtml(parsedGoal.error)}`, { parse_mode: "HTML" });
        return;
      }

      const accWallets = await getAccessibleWallets(user.id, user.householdId);
      const defaultGoalWallet = isShared
        ? accWallets.find((w) => w.isShared) || accWallets.find((w) => w.type === "bank")
        : accWallets.find((w) => !w.isShared && w.type === "bank") || accWallets[0];

      const created = await createSavingGoal(user.id, {
        name: parsedGoal.name,
        emoji: parsedGoal.emoji,
        targetAmount: parsedGoal.targetAmount,
        walletId: defaultGoalWallet?.id ?? null,
        householdId: user.householdId,
        isShared,
      });

      if (isShared && created) {
        const who = getFamilyRoleShort(user.familyRole, user.firstName);
        await notifyPartnerIfShared(
          bot,
          user,
          `🎯 <b>Target Tabungan Keluarga Baru:</b> <b>${escapeHtml(who)}</b> membuat ${created.emoji} <b>${escapeHtml(created.name)}</b> (Target: ${formatRupiah(created.targetAmount)}).`
        );
      }

      const { html, kb } = await buildTabunganView(user);
      await ctx.reply(
        `✅ <b>Target Tabungan Berhasil Dibuat!</b>\n\n${html}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 2E. Setor Custom ke Target Tabungan: [GOAL_DEP:goalId]
    if (replyTo.includes("[GOAL_DEP:")) {
      const match = replyTo.match(/\[GOAL_DEP:(\d+)\]/);
      const goalId = parseInt(match?.[1] || "0", 10);
      const parsed = parseQuickTransaction(`setor ${text}`);
      if (!parsed || parsed.amount <= 0 || !goalId) {
        await ctx.reply("❌ Nominal setor tidak valid. Contoh: <code>250rb</code> atau <code>500.000</code>", {
          parse_mode: "HTML",
        });
        return;
      }

      const res = await depositToSavingGoal(user.id, goalId, parsed.amount);
      if (res.goal.isShared) {
        const who = getFamilyRoleShort(user.familyRole, user.firstName);
        await notifyPartnerIfShared(
          bot,
          user,
          `🎯 <b>Setor Tabungan Keluarga:</b> <b>${escapeHtml(who)}</b> menabung <b>+${formatRupiah(res.addedAmount)}</b> ke ${res.goal.emoji} <b>${escapeHtml(res.goal.name)}</b>.`
        );
      }

      const { html, kb } = await buildTabunganView(user);
      await ctx.reply(
        `✅ <b>Berhasil Menabung +${formatRupiah(res.addedAmount)}</b> ke ${res.goal.emoji} <b>${escapeHtml(res.goal.name)}</b>!\n\n${html}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 2F. Tarik Custom dari Target Tabungan: [GOAL_WD:goalId]
    if (replyTo.includes("[GOAL_WD:")) {
      const match = replyTo.match(/\[GOAL_WD:(\d+)\]/);
      const goalId = parseInt(match?.[1] || "0", 10);
      const parsed = parseQuickTransaction(`tarik ${text}`);
      if (!parsed || parsed.amount <= 0 || !goalId) {
        await ctx.reply("❌ Nominal penarikan tidak valid. Contoh: <code>200rb</code>", {
          parse_mode: "HTML",
        });
        return;
      }

      const res = await withdrawFromSavingGoal(goalId, parsed.amount);
      const { html, kb } = await buildTabunganView(user);
      await ctx.reply(
        `✅ <b>Dana Tabungan Ditarik -${formatRupiah(res.withdrawnAmount)}</b> dari ${res.goal.emoji} <b>${escapeHtml(res.goal.name)}</b>.\n\n${html}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 2G. Atur Semua Pos Gajian Manual Sekaligus: [SPLIT_POS]
    if (replyTo.includes("[SPLIT_POS]")) {
      const parsedPos = parseManualAllocationInput(text);
      if (!parsedPos.ok) {
        await ctx.reply(
          `❌ ${escapeHtml(parsedPos.error)}\n\nContoh benar:\n<code>Kas Keluarga 1jt, Tabungan 500rb, Bank sisa</code>`,
          { parse_mode: "HTML" }
        );
        return;
      }

      await saveManualPaydayAllocations(user.id, user.householdId ?? null, parsedPos.items);
      const { html, kb } = await buildPaydayConfigView(user);
      await ctx.reply(`✅ <b>Pos Gajian Manual Berhasil Disimpan!</b>\n\n${html}`, {
        parse_mode: "HTML",
        reply_markup: kb,
      });
      return;
    }

    // 2G-2. Tambah 1 Pos Gajian Manual Baru: [SPLIT_ADD]
    if (replyTo.includes("[SPLIT_ADD]")) {
      const parsedOne = parseSingleManualPosInput(text);
      if (!parsedOne.ok) {
        await ctx.reply(
          `❌ ${escapeHtml(parsedOne.error)}\n\nContoh: <code>Uang Kos 800rb @kas</code> atau <code>Tabungan 500rb</code>`,
          { parse_mode: "HTML" }
        );
        return;
      }

      try {
        await addManualPaydayAllocation(user.id, user.householdId ?? null, parsedOne.item);
        const { html, kb } = await buildPaydayConfigView(user);
        await ctx.reply(
          `✅ <b>Pos "${escapeHtml(parsedOne.item.name)}" Ditambahkan!</b>\n\n${html}`,
          { parse_mode: "HTML", reply_markup: kb }
        );
      } catch (err: any) {
        await ctx.reply(`❌ ${escapeHtml(err?.message || "Gagal menambah pos.")}`, {
          parse_mode: "HTML",
        });
      }
      return;
    }

    // 2G-3. Ubah Nominal / Sisa untuk 1 Pos Gajian: [SPLIT_ITEM_AMT:id]
    if (replyTo.includes("[SPLIT_ITEM_AMT:")) {
      const match = replyTo.match(/\[SPLIT_ITEM_AMT:(\d+)\]/);
      const itemId = parseInt(match?.[1] || "0", 10);

      if (/^sisa$/i.test(text)) {
        await updatePaydayAllocationItem(user.id, itemId, {
          allocationType: "remainder",
          fixedAmount: 0,
          percentage: 0,
        });
      } else {
        const parsed = parseQuickTransaction(`pos ${text}`);
        if (!parsed || parsed.amount <= 0 || !itemId) {
          await ctx.reply(
            "❌ Nominal tidak valid. Contoh: <code>1jt</code>, <code>474rb</code>, atau ketik <code>sisa</code>.",
            { parse_mode: "HTML" }
          );
          return;
        }
        await updatePaydayAllocationItem(user.id, itemId, {
          allocationType: "fixed",
          fixedAmount: parsed.amount,
          percentage: 0,
        });
      }

      const { html, kb } = await buildPaydayConfigView(user);
      await ctx.reply(`✅ <b>Nominal Pos Diperbarui!</b>\n\n${html}`, {
        parse_mode: "HTML",
        reply_markup: kb,
      });
      return;
    }

    // 2H. Nominal Gaji Custom untuk Preview Bagi Gajian: [SPLIT_AMT]
    if (replyTo.includes("[SPLIT_AMT]")) {
      const parsed = parseQuickTransaction(`gaji ${text}`);
      if (!parsed || parsed.amount <= 0) {
        await ctx.reply("❌ Nominal gaji tidak valid. Contoh: <code>2.474.000</code> atau <code>3.5jt</code>", {
          parse_mode: "HTML",
        });
        return;
      }

      const periodMonth = getCurrentMonthPeriod(user.timezone);
      const { html, kb } = await buildPaydayPreviewView(user, parsed.amount, periodMonth);
      await ctx.reply(html, { parse_mode: "HTML", reply_markup: kb });
      return;
    }

    // 2I. Custom Nominal & Catatan Wizard Catat Uang: [CATAT:type:catId]
    if (replyTo.includes("[CATAT:")) {
      const match = replyTo.match(/\[CATAT:(expense|income):(\d+)\]/);
      const txType = (match?.[1] || "expense") as "expense" | "income";
      const catId = parseInt(match?.[2] || "0", 10);

      const prefix = txType === "income" ? "+" : "-";
      const cleanInput = text.replace(/^[+-]\s*/, "");
      const parsed = parseQuickTransaction(`${prefix}${cleanInput}`);

      if (!parsed || parsed.amount <= 0) {
        await ctx.reply(
          "❌ Nominal belum terbaca. Contoh: <code>35rb ayam geprek @kas</code> atau <code>18rb kopi @bank</code>",
          { parse_mode: "HTML" }
        );
        return;
      }

      const [catRows, accWallets] = await Promise.all([
        db.select().from(categories).where(eq(categories.id, catId)).limit(1),
        getAccessibleWallets(user.id, user.householdId),
      ]);
      const chosenCat = catRows[0];

      // Jika kategori gabungan & user tidak sebut @wallet, pakai Kas Keluarga sebagai dompet awal
      const kasWallet = accWallets.find((w) => w.isShared);
      const effectiveDefaultWalletId =
        !parsed.walletName && chosenCat?.isShared && kasWallet
          ? kasWallet.id
          : user.defaultWalletId;

      const txResult = await createQuickTransaction(
        user.id,
        parsed,
        effectiveDefaultWalletId,
        user.timezone,
        user.householdId
      );

      if (chosenCat && txResult.transaction.categoryId !== chosenCat.id) {
        await updateTransactionCategory(
          txResult.transaction.id,
          user.id,
          chosenCat.id,
          user.householdId
        );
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

      const isSharedFinal = Boolean(
        user.householdId && (chosenCat?.isShared || txResult.isSharedWallet)
      );
      const scopeTag = isSharedFinal ? " 👨‍👩‍👧 <i>(Keluarga)</i>" : "";
      const icon = txType === "income" ? "💰 <b>Pemasukan Tercatat!</b>" : "✅ <b>Pengeluaran Tercatat!</b>";

      let response =
        `${icon}${scopeTag}\n\n` +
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

      if (isSharedFinal) {
        const who = getFamilyRoleShort(user.familyRole, user.firstName);
        await notifyPartnerIfShared(
          bot,
          user,
          `💑 <b>Info Keluarga:</b> <b>${escapeHtml(who)}</b> mencatat ${chosenCat?.emoji || "📝"} <b>${escapeHtml(chosenCat?.name || finalNote)}</b> sebesar <b>${formatRupiah(parsed.amount)}</b> (<i>${escapeHtml(txResult.walletName)}</i>).`
        );
      }
      return;
    }

    // 2J. Custom Penyesuaian Saldo: [ADJ:walletId]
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

      const adj = await adjustWalletBalance(user.id, walletId, amount, user.householdId);
      const kb = new InlineKeyboard();
      if (adj.transaction) kb.text("🗑️ Batalkan Penyesuaian", `tx:delete:${adj.transaction.id}`).row();
      kb.text("💳 Lihat Semua Saldo", "act:saldo").text("🏠 Menu", "act:dashboard");

      const deltaStr = adj.delta > 0 ? `+${formatRupiah(adj.delta)}` : formatRupiah(adj.delta);
      await ctx.reply(
        `✅ <b>Saldo Dompet Disesuaikan!</b>\n\n` +
          `💳 <b>Dompet:</b> ${escapeHtml(adj.walletName)}\n` +
          `📊 <b>Sebelum:</b> ${formatRupiah(adj.previousBalance)}\n` +
          `💰 <b>Sekarang:</b> ${formatRupiah(adj.newBalance)}\n` +
          `⚖️ <b>Selisih:</b> ${deltaStr}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 2K. Custom Transfer: [TR:fromId:toId]
    if (replyTo.includes("[TR:")) {
      const match = replyTo.match(/\[TR:(\d+):(\d+)\]/);
      const fromId = parseInt(match?.[1] || "0", 10);
      const toId = parseInt(match?.[2] || "0", 10);
      const parsed = parseQuickTransaction(`transfer ${text}`);

      if (!parsed || parsed.amount <= 0 || !fromId || !toId) {
        await ctx.reply("❌ Nominal transfer tidak valid. Contoh: <code>150rb</code>", {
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
      const touchesShared = Boolean(user.householdId && (fromW?.isShared || toW?.isShared));

      const [tx] = await db
        .insert(transactions)
        .values({
          userId: user.id,
          householdId: touchesShared ? user.householdId! : null,
          isShared: touchesShared,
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
      kb.text("💳 Cek Saldo", "act:saldo").text("🏠 Menu", "act:dashboard");

      await ctx.reply(
        `✅ <b>Transfer Saldo Berhasil!</b>\n\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(parsed.amount)}\n` +
          `📤 <b>Dari:</b> ${escapeHtml(fromW?.name || "-")}\n` +
          `📥 <b>Ke:</b> ${escapeHtml(toW?.name || "-")}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 2L. Custom Ongkos Berangkat Kerja: [ONGKOS:YYYY-MM-DD]
    if (replyTo.includes("[ONGKOS:")) {
      const match = replyTo.match(/\[ONGKOS:(\d{4}-\d{2}-\d{2})\]/);
      const workDate = match?.[1] || today;
      const parsed = parseQuickTransaction(`ongkos ${text}`);

      if (!parsed || parsed.amount <= 0) {
        await ctx.reply("❌ Nominal ongkos tidak valid. Contoh: <code>12rb</code> atau <code>20rb @bank</code>", {
          parse_mode: "HTML",
        });
        return;
      }

      let walletToUse = user.defaultWalletId;
      if (parsed.walletName) {
        const userWallets = await getAccessibleWallets(user.id, user.householdId);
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
        : new InlineKeyboard().text("🏠 Menu Utama", "act:dashboard");

      await ctx.reply(
        `✅ <b>Ongkos Berangkat Tercatat!</b>\n` +
          `📅 Tanggal: <b>${formatDisplayDate(workDate, user.timezone)}</b>\n` +
          `🛵 Biaya Ongkos: <b>${formatRupiah(parsed.amount)}</b>\n` +
          `💳 Dompet: <b>${escapeHtml(res.walletName)}</b>`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 2M. Custom Tanggal Absen Susulan: [ABSEN_TGL]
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
        const y = p[2]
          ? p[2].length === 2
            ? 2000 + parseInt(p[2], 10)
            : parseInt(p[2], 10)
          : parseInt(curYearStr || "2026", 10);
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
          "❌ Format tanggal tidak dikenali. Ketik angka tanggal (mis. <code>15</code>) atau <code>20/11</code>.",
          { parse_mode: "HTML" }
        );
        return;
      }

      await ctx.reply(
        `📅 Tanggal dipilih: <b>${formatDisplayDate(targetDate, user.timezone)}</b>\n\nPilih status kehadiran:`,
        { parse_mode: "HTML", reply_markup: getStatusAbsenTanggalKeyboard(targetDate) }
      );
      return;
    }

    // 2N. Custom Gaji Pokok, Tunjangan, Tanggal Gajian, & Potongan
    if (replyTo.includes("MASUKKAN GAJI POKOK CUSTOM")) {
      const parsed = parseQuickTransaction(`gaji ${text}`);
      const baseAmount = parsed?.amount || 0;
      if (baseAmount <= 0) {
        await ctx.reply("❌ Nominal tidak valid. Contoh: <code>2.474.000</code> atau <code>150rb harian</code>.", {
          parse_mode: "HTML",
        });
        return;
      }
      const isDaily = text.toLowerCase().includes("harian") || text.toLowerCase().includes("hari");
      const payType = isDaily ? "daily" : "monthly";

      await ctx.reply(
        `✅ Gaji Pokok: <b>${formatRupiah(baseAmount)}</b> (${isDaily ? "Upah Harian" : "Gaji Bulanan"})\n\n` +
          `Langkah 2/3: Pilih uang makan/transport per hari berangkat:`,
        { parse_mode: "HTML", reply_markup: getSetGajiAllowanceKeyboard(baseAmount, payType) }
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
        `✅ Tunjangan: <b>${formatRupiah(allowance)} / hari</b>\n\nLangkah 3/3: Pilih tanggal gajian:`,
        { parse_mode: "HTML", reply_markup: getSetGajiPaydayKeyboard(baseAmount, payType, allowance) }
      );
      return;
    }

    if (replyTo.includes("MASUKKAN TANGGAL GAJIAN CUSTOM")) {
      const match = replyTo.match(/\[(\d+):([a-z]+):(\d+)\]/);
      const baseAmount = match ? parseInt(match[1] || "0", 10) : 0;
      const payType = (match ? match[2] || "monthly" : "monthly") as "monthly" | "daily";
      const allowance = match ? parseInt(match[3] || "0", 10) : 0;
      let payDay = parseInt(text.replace(/\D/g, ""), 10);
      if (isNaN(payDay) || payDay < 1 || payDay > 31) payDay = 25;

      await updateSalaryProfile(user.id, { payType, baseAmount, allowancePerWorkDay: allowance, payDay });
      const { html, kb } = await buildGajiTabunganHubView(user);
      await ctx.reply(`✅ <b>Profil Gaji Berhasil Disimpan!</b>\n\n${html}`, {
        parse_mode: "HTML",
        reply_markup: kb,
      });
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
      const { html, kb } = await buildGajiDetailView(user.id, user.timezone);
      await ctx.reply(`✅ <b>Potongan Rutin Disimpan:</b> ${formatRupiah(amount)}\n\n${html}`, {
        parse_mode: "HTML",
        reply_markup: kb,
      });
      return;
    }

    // 2O. Custom Anggaran Kategori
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
      const { html, kb } = await buildBudgetView(user.id, user.timezone);
      await ctx.reply(`✅ <b>Anggaran Diperbarui!</b>\n\n${html}`, {
        parse_mode: "HTML",
        reply_markup: kb,
      });
      return;
    }

    // 2P. Custom Tambah Kategori Pribadi: [ADDCAT:expense|income]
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
        `✅ <b>Kategori Pribadi Baru Ditambahkan!</b>\n\n${created?.emoji || emoji} <b>${escapeHtml(created?.name || catName)}</b>`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 2Q. Tambah Pos Alokasi Uang Pribadi: [WAL_ADD]
    if (replyTo.includes("[WAL_ADD]")) {
      const { emoji, name } = extractEmojiAndName(text, "💳");
      if (!name) {
        await ctx.reply("❌ Nama pos tidak boleh kosong. Contoh: <code>🕌 Sedekah</code>", {
          parse_mode: "HTML",
        });
        return;
      }
      await createPersonalAllocationWallet(user.id, emoji, name);
      const { html, kb } = await buildManageWalletsView(user);
      await ctx.reply(
        `✅ <b>Pos Alokasi Baru "${emoji} ${escapeHtml(name)}" Ditambahkan!</b>\n\n${html}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
      return;
    }

    // 2R. Ubah Nama & Emoji Pos Alokasi Pribadi: [WAL_RENAME:id]
    if (replyTo.includes("[WAL_RENAME:")) {
      const match = replyTo.match(/\[WAL_RENAME:(\d+)\]/);
      const walletId = parseInt(match?.[1] || "0", 10);
      const { emoji, name } = extractEmojiAndName(text, "💳");
      if (!name || !walletId) {
        await ctx.reply("❌ Nama pos tidak boleh kosong. Contoh: <code>🛵 Operasional Harian</code>", {
          parse_mode: "HTML",
        });
        return;
      }
      try {
        await renamePersonalAllocationWallet(user.id, walletId, emoji, name);
        const { html, kb } = await buildManageWalletsView(user);
        await ctx.reply(`✅ <b>Pos Alokasi Diperbarui!</b>\n\n${html}`, {
          parse_mode: "HTML",
          reply_markup: kb,
        });
      } catch (err: any) {
        await ctx.reply(`❌ ${escapeHtml(err?.message || "Gagal mengubah pos alokasi.")}`);
      }
      return;
    }

    // =========================================================================
    // 3. NATURAL QUICK TRANSACTION PARSER (mendukung @kas, @harian, @kebutuhan, @tabungan, @jajan, backdate)
    // =========================================================================
    const parsed = parseQuickTransaction(text);
    if (parsed) {
      const result = await createQuickTransaction(
        user.id,
        parsed,
        user.defaultWalletId,
        user.timezone,
        user.householdId
      );
      const isIncome = parsed.type === "income";
      const icon = isIncome ? "💰 <b>Pemasukan Tercatat!</b>" : "✅ <b>Pengeluaran Tercatat!</b>";
      const scopeTag = result.isShared ? " 👨‍👩‍👧 <i>(Keluarga)</i>" : "";

      let response =
        `${icon}${scopeTag}\n\n` +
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
        if (alert) response += `\n\n${alert}`;
      }

      await ctx.reply(response, {
        parse_mode: "HTML",
        reply_markup: getTransactionActionKeyboard(result.transaction.id),
      });

      if (result.isShared) {
        const who = getFamilyRoleShort(user.familyRole, user.firstName);
        await notifyPartnerIfShared(
          bot,
          user,
          `💑 <b>Info Keluarga:</b> <b>${escapeHtml(who)}</b> mencatat <b>${escapeHtml(result.categoryName)}</b> (${escapeHtml(parsed.note)}) sebesar <b>${formatRupiah(parsed.amount)}</b> (<i>${escapeHtml(result.walletName)}</i>).`
        );
      }
      return;
    }

    const kb = new InlineKeyboard().text("🏠 Buka Dashboard", "act:dashboard");
    await ctx.reply(
      `💡 Gunakan 4 tombol di bawah, atau ketik catatan + nominal (mis. <code>uang makan 35rb @kas</code> atau <code>kopi 18rb @bank</code>):`,
      { parse_mode: "HTML", reply_markup: kb }
    );
  });

  // ===========================================================================
  // CALLBACK QUERY HANDLERS
  // ===========================================================================

  bot.on("callback_query:data", async (ctx) => {
    const data = ctx.callbackQuery.data;
    const user = (ctx as any).dbUser;
    const today = getTodayDate(user.timezone);

    // -------------------------------------------------------------------------
    // A. NAVIGASI UTAMA & SUBMENU
    // -------------------------------------------------------------------------

    if (data === "act:dashboard") {
      await safeAnswerCallback(ctx);
      const html = await buildDashboardHtml(user);
      await safeEditMessageHtml(ctx, html, getDashboardKeyboard());
      return;
    }

    if (data === "act:more") {
      await safeAnswerCallback(ctx);
      await safeEditMessageHtml(
        ctx,
        "📊 <b>REKAP &amp; PENGATURAN</b>\n\nPilih laporan, riwayat transaksi, export Excel/CSV, atau pengaturan akunmu:",
        getMoreMenuKeyboard()
      );
      return;
    }

    if (data === "act:absen_menu") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildAbsenMenuView(user);
      await safeEditMessageHtml(ctx, html, kb);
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
      const { html, kb } = await buildSaldoView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:hariini") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildTodayView(user.id, user.timezone);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:riwayat") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildRiwayatView(user.id, user.timezone, user.householdId);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:keluarga" || data.startsWith("act:keluarga:")) {
      await safeAnswerCallback(ctx);
      const periodMonth = data.startsWith("act:keluarga:")
        ? data.replace("act:keluarga:", "")
        : undefined;
      const { html, kb } = await buildKeluargaView(user, periodMonth);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:gaji_hub") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildGajiTabunganHubView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:gaji") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildGajiDetailView(user.id, user.timezone);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "act:tabungan") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildTabunganView(user);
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
      const csvText = await generateTransactionsCsv(
        user.id,
        targetMonth,
        user.timezone,
        user.householdId
      );
      await ctx.replyWithDocument(
        new InputFile(Buffer.from(csvText, "utf-8"), `transaksi-${targetMonth}.csv`),
        {
          caption: `📁 <b>Export Transaksi Selesai!</b>\nPeriode: <b>${formatPeriodLabel(targetMonth)}</b>`,
          parse_mode: "HTML",
        }
      );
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
    // B. ALUR KELUARGA (Buat, Undang Pasangan, Peran, Tambah Kategori Gabungan, Setor Kas)
    // -------------------------------------------------------------------------

    if (data.startsWith("flow:fam:create:")) {
      const role = data.replace("flow:fam:create:", "") as "suami" | "istri";
      const hh = await createHouseholdForUser(user.id, role);
      user.householdId = hh.id;
      user.familyRole = role;

      await safeAnswerCallback(ctx, "Keluarga berhasil dibuat!");
      const botInfo = await bot.api.getMe();
      const inviteLink = `https://t.me/${botInfo.username}?start=join_${hh.inviteCode}`;

      const kb = new InlineKeyboard()
        .text("👨‍👩‍👧 Buka Ringkasan Keluarga", "act:keluarga")
        .text("🏠 Dashboard", "act:dashboard");

      await safeEditMessageHtml(
        ctx,
        `🎉 <b>Keluarga Berhasil Dibuat!</b>\n\n` +
          `• Peranmu: <b>${escapeHtml(getFamilyRoleLabel(role, user.firstName))}</b>\n` +
          `• Dompet Bersama: <b>🏠 Kas Keluarga</b>\n` +
          `• Kategori Gabungan Bawaan: <b>🍽️ Uang Makan</b> &amp; <b>🏠 Uang Kos</b>\n\n` +
          `💑 <b>Undang Pasangan Sekarang:</b>\n` +
          `Teruskan link di bawah ini ke Telegram pasanganmu (berlaku 24 jam, 1x pakai):\n\n` +
          `<code>${inviteLink}</code>\n\n` +
          `Atau masukkan kode undang: <code>${hh.inviteCode}</code>`,
        kb
      );
      return;
    }

    if (data === "flow:fam:join") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `🔗 <b>GABUNG KELUARGA</b> [JOIN_FAM]\n\n` +
          `Balas pesan ini dengan 6 digit <b>Kode Undang</b> yang dibuat oleh pasanganmu (contoh: <code>AB12CD</code>):`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data === "flow:fam:manage") {
      await safeAnswerCallback(ctx);
      const hh = user.householdId ? await getHouseholdById(user.householdId) : null;
      await safeEditMessageHtml(
        ctx,
        `💑 <b>KELOLA KELUARGA</b>\n\n` +
          `• Nama Keluarga: <b>${escapeHtml(hh?.name || "Keluarga Kami")}</b>\n` +
          `• Peranmu Saat Ini: <b>${escapeHtml(getFamilyRoleLabel(user.familyRole, user.firstName))}</b>\n\n` +
          `Pilih aksi di bawah:`,
        getFamilyManageKeyboard()
      );
      return;
    }

    if (data === "flow:fam:invite") {
      if (!user.householdId) {
        await safeAnswerCallback(ctx, "Buat keluarga terlebih dahulu.", true);
        return;
      }
      const updatedHh = await refreshHouseholdInviteCode(user.householdId);
      const botInfo = await bot.api.getMe();
      const inviteLink = `https://t.me/${botInfo.username}?start=join_${updatedHh?.inviteCode}`;

      await safeAnswerCallback(ctx, "Link undangan baru dibuat!");
      const kb = new InlineKeyboard()
        .text("👨‍👩‍👧 Ringkasan Keluarga", "act:keluarga")
        .text("🏠 Menu", "act:dashboard");

      await safeEditMessageHtml(
        ctx,
        `🔗 <b>LINK UNDANGAN PASANGAN (Berlaku 24 Jam)</b>\n\n` +
          `Kirim link ini ke Telegram pasanganmu. Saat pasangan klik <b>Start</b>, akunnya langsung terhubung ke Keluarga kalian:\n\n` +
          `<code>${inviteLink}</code>\n\n` +
          `Kode manual: <code>${updatedHh?.inviteCode}</code>`,
        kb
      );
      return;
    }

    if (data.startsWith("flow:fam:role:")) {
      const role = data.replace("flow:fam:role:", "") as "suami" | "istri";
      await updateUserFamilyRole(user.id, role);
      user.familyRole = role;
      await safeAnswerCallback(ctx, `Peran diubah menjadi ${role.toUpperCase()}!`);
      const { html, kb } = await buildKeluargaView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "flow:fam:addcat") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `➕ <b>TAMBAH KATEGORI GABUNGAN KELUARGA</b> [ADDCAT_SHARED]\n\n` +
          `Balas pesan ini dengan emoji (opsional) + nama kategori yang ingin digabungkan untuk Suami &amp; Istri:\n` +
          `Contoh: <code>🍼 Keperluan Anak</code> atau <code>⚡ Listrik &amp; WiFi</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data === "flow:kas:start") {
      await safeAnswerCallback(ctx);
      if (!user.householdId) {
        await safeEditMessageHtml(
          ctx,
          "Buat atau gabung keluarga dulu untuk memakai <b>🏠 Kas Keluarga</b>.",
          getFamilyOnboardingKeyboard()
        );
        return;
      }
      const allWallets = await getAccessibleWallets(user.id, user.householdId);
      const personalWallets = allWallets.filter((w) => !w.isShared);
      await safeEditMessageHtml(
        ctx,
        "🤝 <b>SETOR KE KAS KELUARGA</b>\n\nLangkah 1/2: Pilih dompet pribadimu sebagai sumber setoran:",
        getContributeKasWalletKeyboard(personalWallets)
      );
      return;
    }

    if (data.startsWith("flow:kas:from:")) {
      await safeAnswerCallback(ctx);
      const fromId = parseInt(data.replace("flow:kas:from:", ""), 10);
      await safeEditMessageHtml(
        ctx,
        "🤝 <b>SETOR KE KAS KELUARGA</b>\n\nLangkah 2/2: Pilih nominal yang ingin disetor ke 🏠 Kas Keluarga:",
        getContributeKasAmountKeyboard(fromId)
      );
      return;
    }

    if (data.startsWith("flow:kas:custom:")) {
      await safeAnswerCallback(ctx);
      const fromId = data.replace("flow:kas:custom:", "");
      await ctx.reply(
        `✏️ <b>NOMINAL SETOR KAS KELUARGA</b> [KAS_SETOR:${fromId}]\n\n` +
          `Balas pesan ini dengan nominal setoran ke 🏠 Kas Keluarga:\nContoh: <code>500rb</code> atau <code>1.200.000</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:kas:exec:")) {
      if (!user.householdId) {
        await safeAnswerCallback(ctx, "Belum tergabung di keluarga.", true);
        return;
      }
      const parts = data.split(":");
      const fromId = parseInt(parts[3] || "0", 10);
      const amount = parseInt(parts[4] || "0", 10);

      const res = await contributeToFamilyFund(user.id, user.householdId, fromId, amount);
      await safeAnswerCallback(ctx, "Berhasil setor ke Kas Keluarga!");

      const who = getFamilyRoleShort(user.familyRole, user.firstName);
      await notifyPartnerIfShared(
        bot,
        user,
        `🤝 <b>Setoran Kas Keluarga:</b> <b>${escapeHtml(who)}</b> menyetor <b>+${formatRupiah(res.amount)}</b> ke <b>🏠 ${escapeHtml(res.toName)}</b>.`
      );

      const kb = new InlineKeyboard();
      if (res.transaction) kb.text("🗑️ Batalkan (Undo)", `tx:delete:${res.transaction.id}`).row();
      kb.text("👨‍👩‍👧 Ringkasan Keluarga", "act:keluarga").text("🏠 Menu", "act:dashboard");

      await safeEditMessageHtml(
        ctx,
        `✅ <b>Berhasil Setor ke Kas Keluarga!</b>\n\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(res.amount)}\n` +
          `📤 <b>Dari:</b> ${escapeHtml(res.fromName)}\n` +
          `🏠 <b>Ke:</b> ${escapeHtml(res.toName)}`,
        kb
      );
      return;
    }

    // -------------------------------------------------------------------------
    // C. CATAT UANG RINGKAS 2 LANGKAH (flow:catat:*)
    // -------------------------------------------------------------------------

    if (data === "flow:catat:start" || data.startsWith("flow:catat:type:")) {
      await safeAnswerCallback(ctx);
      const type = data.startsWith("flow:catat:type:")
        ? (data.replace("flow:catat:type:", "") as "expense" | "income")
        : "expense";

      const cats = await getAccessibleCategories(user.id, type, user.householdId);
      const title =
        type === "expense"
          ? "💸 <b>CATAT PENGELUARAN (Langkah 1/2)</b>\n\nPilih kategori (👨‍👩‍👧 = otomatis masuk laporan gabungan Keluarga):"
          : "💵 <b>CATAT PEMASUKAN (Langkah 1/2)</b>\n\nPilih kategori pemasukan:";

      await safeEditMessageHtml(ctx, title, getQuickCategoryKeyboard(type, cats));
      return;
    }

    if (data.startsWith("flow:catat:cat:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const type = parts[3] || "expense";
      const catId = parseInt(parts[4] || "0", 10);
      const [cat] = await db.select().from(categories).where(eq(categories.id, catId)).limit(1);

      const sharedHint = cat?.isShared
        ? "\n<i>Kategori Gabungan Keluarga — otomatis memotong 🏠 Kas Keluarga (bisa diubah 1-tap setelah tersimpan).</i>"
        : "";

      await safeEditMessageHtml(
        ctx,
        `Langkah 2/2: Pilih Nominal untuk ${cat?.emoji || "📁"} <b>${escapeHtml(cat?.name || "Kategori")}</b>:${sharedHint}`,
        getQuickAmountKeyboard(type, catId)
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
        `✏️ <b>NOMINAL &amp; CATATAN BEBAS</b> [CATAT:${type}:${catId}]\n` +
          `Kategori: ${cat?.emoji || "📁"} <b>${escapeHtml(cat?.name || "-")}</b>\n\n` +
          `Balas pesan ini dengan nominal (boleh tambah catatan &amp; <code>@dompet</code>):\n` +
          `• <code>35rb makan siang @kas</code>\n` +
          `• <code>18rb kopi @bank</code>\n` +
          `• <code>kemarin 15rb parkir @tunai</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:catat:qsave:")) {
      const parts = data.split(":");
      const type = parts[3] as "expense" | "income";
      const catId = parseInt(parts[4] || "0", 10);
      const amount = parseInt(parts[5] || "0", 10);

      const [catRows, accWallets] = await Promise.all([
        db.select().from(categories).where(eq(categories.id, catId)).limit(1),
        getAccessibleWallets(user.id, user.householdId),
      ]);
      const cat = catRows[0];
      const kasWallet = accWallets.find((w) => w.isShared);
      const defaultPersonal =
        accWallets.find((w) => w.id === user.defaultWalletId) ||
        accWallets.find((w) => !w.isShared) ||
        accWallets[0];

      // Smart default: kategori gabungan otomatis pakai Kas Keluarga bila tersedia
      const targetWallet =
        cat?.isShared && kasWallet ? kasWallet : defaultPersonal;

      if (!targetWallet) {
        await safeAnswerCallback(ctx, "Dompet tidak ditemukan.", true);
        return;
      }

      const isShared = Boolean(user.householdId && (cat?.isShared || targetWallet.isShared));
      const [created] = await db
        .insert(transactions)
        .values({
          userId: user.id,
          householdId: isShared ? user.householdId! : null,
          isShared,
          walletId: targetWallet.id,
          categoryId: catId,
          type,
          amount,
          note: cat?.name || (type === "income" ? "Pemasukan" : "Pengeluaran"),
          source: "chat",
        })
        .returning();

      await safeAnswerCallback(ctx, "Transaksi Tersimpan!");

      const icon = type === "income" ? "💰 <b>Pemasukan Tercatat!</b>" : "✅ <b>Pengeluaran Tercatat!</b>";
      const scopeTag = isShared ? " 👨‍👩‍👧 <i>(Keluarga)</i>" : "";
      let html =
        `${icon}${scopeTag}\n\n` +
        `💵 <b>Nominal:</b> ${formatRupiah(amount)}\n` +
        `📂 <b>Kategori:</b> ${cat?.emoji || "📁"} ${escapeHtml(cat?.name || "-")}\n` +
        `💳 <b>Pos Alokasi:</b> ${getWalletIcon(targetWallet.type, targetWallet.emoji)} ${escapeHtml(targetWallet.name)}`;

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
        : new InlineKeyboard().text("🏠 Menu Utama", "act:dashboard");

      await safeEditMessageHtml(ctx, html, kb);

      if (isShared) {
        const who = getFamilyRoleShort(user.familyRole, user.firstName);
        await notifyPartnerIfShared(
          bot,
          user,
          `💑 <b>Info Keluarga:</b> <b>${escapeHtml(who)}</b> mencatat ${cat?.emoji || "📝"} <b>${escapeHtml(cat?.name || "-")}</b> sebesar <b>${formatRupiah(amount)}</b> (<i>${escapeHtml(targetWallet.name)}</i>).`
        );
      }
      return;
    }

    // -------------------------------------------------------------------------
    // D. TARGET TABUNGAN (flow:goal:*)
    // -------------------------------------------------------------------------

    if (data.startsWith("flow:goal:new:")) {
      await safeAnswerCallback(ctx);
      const scope = data.replace("flow:goal:new:", "");
      const label = scope === "shared" ? "TABUNGAN KELUARGA" : "TABUNGAN PRIBADI";
      await ctx.reply(
        `✨ <b>BUAT TARGET ${label}</b> [GOAL_NEW:${scope}]\n\n` +
          `Balas pesan ini dengan nama target &amp; nominalnya:\n` +
          `• <code>🛡️ Dana Darurat 10jt</code>\n` +
          `• <code>📱 HP Baru 3.5jt</code>\n` +
          `• <code>✈️ Liburan 2jt500</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:goal:dep:")) {
      await safeAnswerCallback(ctx);
      const goalId = parseInt(data.replace("flow:goal:dep:", ""), 10);
      await safeEditMessageHtml(
        ctx,
        "➕ <b>SETOR TABUNGAN</b>\n\nPilih nominal yang ingin ditambahkan ke target tabungan ini:",
        getSavingDepositAmountKeyboard(goalId)
      );
      return;
    }

    if (data.startsWith("flow:goal:dcustom:")) {
      await safeAnswerCallback(ctx);
      const goalId = data.replace("flow:goal:dcustom:", "");
      await ctx.reply(
        `✏️ <b>NOMINAL SETOR TABUNGAN</b> [GOAL_DEP:${goalId}]\n\n` +
          `Balas pesan ini dengan nominal yang ditabung (contoh: <code>350rb</code> atau <code>1jt</code>):`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:goal:dexec:")) {
      const parts = data.split(":");
      const goalId = parseInt(parts[3] || "0", 10);
      const amount = parseInt(parts[4] || "0", 10);

      const res = await depositToSavingGoal(user.id, goalId, amount);
      await safeAnswerCallback(ctx, `Ditabung +${formatRupiah(amount)}!`);

      if (res.goal.isShared) {
        const who = getFamilyRoleShort(user.familyRole, user.firstName);
        await notifyPartnerIfShared(
          bot,
          user,
          `🎯 <b>Setor Tabungan Keluarga:</b> <b>${escapeHtml(who)}</b> menabung <b>+${formatRupiah(res.addedAmount)}</b> ke ${res.goal.emoji} <b>${escapeHtml(res.goal.name)}</b>.`
        );
      }

      const { html, kb } = await buildTabunganView(user);
      await safeEditMessageHtml(
        ctx,
        `✅ <b>+${formatRupiah(amount)} masuk ke ${res.goal.emoji} ${escapeHtml(res.goal.name)}!</b>\n\n${html}`,
        kb
      );
      return;
    }

    if (data === "flow:goal:manage") {
      await safeAnswerCallback(ctx);
      const { goals } = await getSavingGoalsForUser(user.id, user.householdId);
      const kb = new InlineKeyboard();
      for (const g of goals) {
        kb.text(`➖ Tarik: ${g.emoji} ${g.name}`, `flow:goal:wd:${g.id}`)
          .text(`🗑️ Hapus`, `flow:goal:del:${g.id}`)
          .row();
      }
      kb.text("🔙 Kembali ke Tabungan", "act:tabungan");
      await safeEditMessageHtml(
        ctx,
        "🛠️ <b>KELOLA TARGET TABUNGAN</b>\n\nPilih target yang ingin ditarik dananya atau dihapus:",
        kb
      );
      return;
    }

    if (data.startsWith("flow:goal:wd:")) {
      await safeAnswerCallback(ctx);
      const goalId = data.replace("flow:goal:wd:", "");
      await ctx.reply(
        `➖ <b>TARIK DANA TABUNGAN</b> [GOAL_WD:${goalId}]\n\nBalas pesan ini dengan nominal yang ingin ditarik (contoh: <code>200rb</code>):`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:goal:del:")) {
      const goalId = parseInt(data.replace("flow:goal:del:", ""), 10);
      await archiveSavingGoal(user.id, goalId, user.householdId);
      await safeAnswerCallback(ctx, "Target tabungan dihapus.");
      const { html, kb } = await buildTabunganView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    // -------------------------------------------------------------------------
    // E. PEMBAGIAN POS GAJIAN OTOMATIS & MANUAL (flow:split:*)
    // -------------------------------------------------------------------------

    if (data === "flow:split:config") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildPaydayConfigView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "flow:split:presets") {
      await safeAnswerCallback(ctx);
      await safeEditMessageHtml(
        ctx,
        "📊 <b>TEMPLATE POS PERSEN (%)</b>\n\nJika ingin beralih ke pembagian berbasis persentase otomatis, pilih template:",
        getPaydayPresetKeyboard(Boolean(user.householdId))
      );
      return;
    }

    if (data.startsWith("flow:split:preset:")) {
      const preset = data.replace("flow:split:preset:", "") as PaydayPresetKey;
      await applyPaydayPreset(user.id, user.householdId ?? null, preset);
      await safeAnswerCallback(ctx, "Template pos gajian diperbarui!");
      const { html, kb } = await buildPaydayConfigView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "flow:split:add") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `➕ <b>TAMBAH 1 POS GAJIAN MANUAL</b> [SPLIT_ADD]\n\n` +
          `Balas pesan ini dengan nama pos dan nominal Rupiahnya:\n` +
          `• <code>Uang Kos 800rb @kas</code>\n` +
          `• <code>Uang Makan 700rb @kas</code>\n` +
          `• <code>Tabungan 500rb</code>\n` +
          `• <code>Bank sisa</code> <i>(otomatis menampung sisa gaji)</i>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data === "flow:split:custom_pos") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `✏️ <b>ATUR SEMUA POS MANUAL SEKALIGUS</b> [SPLIT_POS]\n\n` +
          `Balas pesan ini dengan daftar pos &amp; <b>nominal Rupiah</b>, pisahkan dengan koma:\n\n` +
          `Contoh:\n` +
          `<code>Kas Keluarga 1jt, Bank 1jt, Tabungan 474rb</code>\n\n` +
          `Atau pakai kata <code>sisa</code> untuk pos penampung sisa gaji:\n` +
          `<code>Kas Keluarga 1jt, Tabungan 500rb, Bank sisa</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:split:item:")) {
      await safeAnswerCallback(ctx);
      const itemId = parseInt(data.replace("flow:split:item:", ""), 10);
      const allocations = await getOrInitPaydayAllocations(user.id, user.householdId);
      const item = allocations.find((a) => a.id === itemId);

      if (!item) {
        const { html, kb } = await buildPaydayConfigView(user);
        await safeEditMessageHtml(ctx, html, kb);
        return;
      }

      const html =
        `✏️ <b>EDIT POS: ${item.emoji} ${escapeHtml(item.name)}</b>\n\n` +
        `• Nilai Saat Ini: <b>${formatPosBadge(item)}</b>\n` +
        `• Dompet Tujuan: <b>${escapeHtml(item.walletName || "Bank/Default")}</b>\n` +
        `• Target Tabungan: <b>${escapeHtml(item.goalName || "Tidak ada")}</b>\n\n` +
        `Pilih pengaturan yang ingin diubah:`;

      await safeEditMessageHtml(
        ctx,
        html,
        getEditPaydayItemKeyboard(itemId, Boolean(item.targetGoalId))
      );
      return;
    }

    if (data.startsWith("flow:split:item_amt:")) {
      await safeAnswerCallback(ctx);
      const itemId = data.replace("flow:split:item_amt:", "");
      await ctx.reply(
        `💵 <b>UBAH NOMINAL POS</b> [SPLIT_ITEM_AMT:${itemId}]\n\n` +
          `Balas pesan ini dengan nominal Rupiah baru (misal <code>1.2jt</code> atau <code>500rb</code>), atau ketik <code>sisa</code> agar menampung sisa gaji:`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:split:item_wal:")) {
      await safeAnswerCallback(ctx);
      const itemId = parseInt(data.replace("flow:split:item_wal:", ""), 10);
      const allWallets = await getAccessibleWallets(user.id, user.householdId);
      const kb = new InlineKeyboard();
      let col = 0;
      for (const w of allWallets) {
        kb.text(`${getWalletIcon(w.type, w.emoji)} ${w.name}`, `flow:split:item_wset:${itemId}:${w.id}`);
        col++;
        if (col % 2 === 0) kb.row();
      }
      if (col % 2 !== 0) kb.row();
      kb.text("🔙 Kembali", `flow:split:item:${itemId}`);
      await safeEditMessageHtml(ctx, "💳 <b>PILIH POS ALOKASI TUJUAN:</b>", kb);
      return;
    }

    if (data.startsWith("flow:split:item_wset:")) {
      const parts = data.split(":");
      const itemId = parseInt(parts[3] || "0", 10);
      const walletId = parseInt(parts[4] || "0", 10);
      await updatePaydayAllocationItem(user.id, itemId, { targetWalletId: walletId });
      await safeAnswerCallback(ctx, "Dompet tujuan pos diperbarui!");
      const { html, kb } = await buildPaydayConfigView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data.startsWith("flow:split:item_goal:")) {
      await safeAnswerCallback(ctx);
      const itemId = parseInt(data.replace("flow:split:item_goal:", ""), 10);
      const { goals } = await getSavingGoalsForUser(user.id, user.householdId);
      const kb = new InlineKeyboard();
      for (const g of goals) {
        const tag = g.isShared ? "👨‍👩‍👧 " : "";
        kb.text(`${tag}${g.emoji} ${g.name}`, `flow:split:item_gset:${itemId}:${g.id}`).row();
      }
      kb.text("❌ Lepas Target Tabungan", `flow:split:item_gset:${itemId}:0`).row();
      kb.text("🔙 Kembali", `flow:split:item:${itemId}`);
      await safeEditMessageHtml(
        ctx,
        "🎯 <b>KAITKAN POS INI KE TARGET TABUNGAN:</b>\n\nSaat Bagi Gajian dijalankan, nominal pos ini akan otomatis menambah progres target tabungan yang dipilih:",
        kb
      );
      return;
    }

    if (data.startsWith("flow:split:item_gset:")) {
      const parts = data.split(":");
      const itemId = parseInt(parts[3] || "0", 10);
      const rawGoalId = parseInt(parts[4] || "0", 10);
      await updatePaydayAllocationItem(user.id, itemId, {
        targetGoalId: rawGoalId > 0 ? rawGoalId : null,
      });
      await safeAnswerCallback(ctx, "Kaitan tabungan diperbarui!");
      const { html, kb } = await buildPaydayConfigView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data.startsWith("flow:split:item_del:")) {
      const itemId = parseInt(data.replace("flow:split:item_del:", ""), 10);
      await deletePaydayAllocationItem(user.id, itemId);
      await safeAnswerCallback(ctx, "Pos dihapus!");
      const { html, kb } = await buildPaydayConfigView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "flow:split:custom_amt") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `✏️ <b>NOMINAL GAJI YANG DITERIMA</b> [SPLIT_AMT]\n\n` +
          `Balas pesan ini dengan total gaji yang ingin langsung dibagi ke pos-posmu:\nContoh: <code>2.474.000</code> atau <code>3.2jt</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:split:preview:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      const amount = parseInt(parts[3] || "0", 10);
      const periodMonth = parts[4] || getCurrentMonthPeriod(user.timezone);
      const { html, kb } = await buildPaydayPreviewView(user, amount, periodMonth);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data.startsWith("flow:split:exec:")) {
      const parts = data.split(":");
      const amount = parseInt(parts[3] || "0", 10);
      const periodMonth = parts[4] || getCurrentMonthPeriod(user.timezone);

      const res = await executePaydaySplit(
        user.id,
        user.householdId ?? null,
        amount,
        periodMonth,
        user.defaultWalletId
      );
      await safeAnswerCallback(ctx, "Gaji berhasil dibagi ke semua pos!");

      if (res.kasContributionAmount > 0) {
        const who = getFamilyRoleShort(user.familyRole, user.firstName);
        await notifyPartnerIfShared(
          bot,
          user,
          `🎉 <b>Bagi Gajian Keluarga:</b> <b>${escapeHtml(who)}</b> baru saja menyetor porsi gajian <b>+${formatRupiah(res.kasContributionAmount)}</b> ke <b>🏠 Kas Keluarga</b>!`
        );
      }

      let html = `🎉 <b>GAJI BERHASIL DITERIMA &amp; DIBAGI!</b>\n`;
      html += `Total: <b>+${formatRupiah(res.totalSalary)}</b> (${formatPeriodLabel(periodMonth)})\n\n`;
      for (const item of res.breakdown) {
        if (item.amount <= 0) continue;
        const dest = item.walletName ? ` → ${escapeHtml(item.walletName)}` : "";
        const goalTag = item.goalName ? ` (+ ${escapeHtml(item.goalName)})` : "";
        html += `• ${item.emoji} <b>${escapeHtml(item.name)}</b>${dest}${goalTag}: <b>${formatRupiah(item.amount)}</b>\n`;
      }
      if (res.unallocatedAmount > 0) {
        html += `• 🏦 <b>Sisa Gaji</b> → ${escapeHtml(res.unallocatedWalletName || "Bank")}: <b>${formatRupiah(res.unallocatedAmount)}</b>\n`;
      }

      const kb = new InlineKeyboard()
        .text("💳 Cek Saldo & Kas", "act:saldo")
        .text("🎯 Cek Tabungan", "act:tabungan")
        .row()
        .text("🏠 Dashboard Utama", "act:dashboard");

      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    // -------------------------------------------------------------------------
    // F. SESUAIKAN SALDO & TRANSFER (flow:adj:* & flow:tr:*)
    // -------------------------------------------------------------------------

    if (data === "flow:adj:start") {
      await safeAnswerCallback(ctx);
      const { wallets: userBalances, sharedWallet } = await getUserBalances(
        user.id,
        user.householdId
      );
      const allItems = sharedWallet ? [...userBalances, sharedWallet] : userBalances;

      let html = `⚖️ <b>SESUAIKAN SALDO POS ALOKASI</b>\n\nPilih pos yang ingin disamakan dengan saldo riil saat ini:\n\n`;
      for (const w of allItems) {
        html += `${getWalletIcon(w.type, w.emoji)} <b>${escapeHtml(w.name)}:</b> ${formatRupiah(w.balance)}\n`;
      }
      await safeEditMessageHtml(ctx, html, getAdjustWalletSelectKeyboard(allItems));
      return;
    }

    if (data.startsWith("flow:adj:w:")) {
      await safeAnswerCallback(ctx);
      const walletId = parseInt(data.replace("flow:adj:w:", ""), 10);
      const { wallets: userBalances, sharedWallet } = await getUserBalances(
        user.id,
        user.householdId
      );
      const allItems = sharedWallet ? [...userBalances, sharedWallet] : userBalances;
      const w = allItems.find((item) => item.id === walletId);

      await safeEditMessageHtml(
        ctx,
        `⚖️ <b>SESUAIKAN SALDO: ${escapeHtml(w?.name || "Pos Alokasi")}</b>\n` +
          `Saldo tercatat: <b>${formatRupiah(w?.balance || 0)}</b>\n\nPilih saldo riil terbaru atau klik Custom:`,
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
          `Pos Alokasi: <b>${escapeHtml(w?.name || "Pos")}</b>\n\n` +
          `Balas pesan ini dengan jumlah uang nyata sekarang (contoh: <code>1.250.000</code>, <code>350rb</code>, atau <code>0</code>):`,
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

      const adj = await adjustWalletBalance(user.id, walletId, targetBalance, user.householdId);
      await safeAnswerCallback(ctx, "Saldo diperbarui!");

      const kb = new InlineKeyboard();
      if (adj.transaction) kb.text("🗑️ Batalkan Penyesuaian", `tx:delete:${adj.transaction.id}`).row();
      kb.text("💳 Lihat Semua Saldo", "act:saldo").text("🏠 Menu", "act:dashboard");

      const deltaStr = adj.delta > 0 ? `+${formatRupiah(adj.delta)}` : formatRupiah(adj.delta);
      await safeEditMessageHtml(
        ctx,
        `✅ <b>Saldo Pos Alokasi Berhasil Disesuaikan!</b>\n\n` +
          `💳 <b>Pos:</b> ${escapeHtml(adj.walletName)}\n` +
          `📊 <b>Sebelum:</b> ${formatRupiah(adj.previousBalance)}\n` +
          `💰 <b>Sekarang:</b> ${formatRupiah(adj.newBalance)}\n` +
          `⚖️ <b>Selisih:</b> ${deltaStr}`,
        kb
      );
      return;
    }

    // -------------------------------------------------------------------------
    // F2. KELOLA POS ALOKASI UANG (flow:wal:*)
    // -------------------------------------------------------------------------

    if (data === "flow:wal:manage") {
      await safeAnswerCallback(ctx);
      const { html, kb } = await buildManageWalletsView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "flow:wal:add") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `➕ <b>TAMBAH POS ALOKASI UANG BARU</b> [WAL_ADD]\n\n` +
          `Balas pesan ini dengan emoji (opsional) &amp; nama pos baru:\n` +
          `• <code>🕌 Sedekah</code>\n` +
          `• <code>🎓 Pendidikan</code>\n` +
          `• <code>🩺 Kesehatan</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:wal:item:")) {
      await safeAnswerCallback(ctx);
      const walletId = parseInt(data.replace("flow:wal:item:", ""), 10);
      const { wallets: personalWallets } = await getUserBalances(user.id, null);
      const w = personalWallets.find((item) => item.id === walletId);
      if (!w) {
        const { html, kb } = await buildManageWalletsView(user);
        await safeEditMessageHtml(ctx, html, kb);
        return;
      }

      const isDef = w.id === user.defaultWalletId;
      const html =
        `🗂️ <b>EDIT POS ALOKASI</b>\n\n` +
        `• Nama Pos: ${getWalletIcon(w.type, w.emoji)} <b>${escapeHtml(w.name)}</b>\n` +
        `• Saldo Saat Ini: <b>${formatRupiah(w.balance)}</b>\n` +
        `• Status: ${isDef ? "⭐ Pos Default (Input Cepat)" : "Pos Biasa"}\n\n` +
        `Pilih tindakan:`;

      await safeEditMessageHtml(ctx, html, getEditWalletDetailKeyboard(w.id, isDef));
      return;
    }

    if (data.startsWith("flow:wal:rename:")) {
      await safeAnswerCallback(ctx);
      const walletId = data.replace("flow:wal:rename:", "");
      await ctx.reply(
        `✏️ <b>UBAH NAMA &amp; EMOJI POS ALOKASI</b> [WAL_RENAME:${walletId}]\n\n` +
          `Balas pesan ini dengan emoji (opsional) &amp; nama baru:\nContoh: <code>🛵 Operasional Kerja</code> atau <code>☕ Hiburan</code>`,
        {
          parse_mode: "HTML",
          reply_markup: { force_reply: true, selective: true },
        }
      );
      return;
    }

    if (data.startsWith("flow:wal:default:")) {
      const walletId = parseInt(data.replace("flow:wal:default:", ""), 10);
      const { user: updatedUser, wallet } = await updateUserDefaultWallet(user.id, walletId);
      if (updatedUser) user.defaultWalletId = updatedUser.defaultWalletId;
      await safeAnswerCallback(ctx, `Pos default: ${wallet.name}`);
      const { html, kb } = await buildManageWalletsView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data.startsWith("flow:wal:del:")) {
      const walletId = parseInt(data.replace("flow:wal:del:", ""), 10);
      try {
        await archivePersonalAllocationWallet(user.id, walletId);
        const refreshed = await getUserByTelegramId(ctx.from!.id);
        if (refreshed) user.defaultWalletId = refreshed.defaultWalletId;
        await safeAnswerCallback(ctx, "Pos alokasi diarsipkan.");
      } catch (err: any) {
        await safeAnswerCallback(ctx, err?.message || "Tidak bisa menghapus pos terakhir.", true);
      }
      const { html, kb } = await buildManageWalletsView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "flow:tr:start") {
      await safeAnswerCallback(ctx);
      const allWallets = await getAccessibleWallets(user.id, user.householdId);
      await safeEditMessageHtml(
        ctx,
        "🔄 <b>PINDAH SALDO ANTAR POS</b>\n\nLangkah 1/3: Pilih pos asal:",
        getTransferFromKeyboard(allWallets)
      );
      return;
    }

    if (data.startsWith("flow:tr:from:")) {
      await safeAnswerCallback(ctx);
      const fromId = parseInt(data.replace("flow:tr:from:", ""), 10);
      const allWallets = await getAccessibleWallets(user.id, user.householdId);
      await safeEditMessageHtml(
        ctx,
        "Langkah 2/3: Pilih dompet tujuan penerima saldo:",
        getTransferToKeyboard(fromId, allWallets)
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
      await ctx.reply(
        `✏️ <b>NOMINAL TRANSFER CUSTOM</b> [TR:${parts[3] || "0"}:${parts[4] || "0"}]\n\n` +
          `Balas pesan ini dengan nominal transfer (contoh: <code>150rb</code>):`,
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
      const touchesShared = Boolean(user.householdId && (fromW?.isShared || toW?.isShared));

      const [tx] = await db
        .insert(transactions)
        .values({
          userId: user.id,
          householdId: touchesShared ? user.householdId! : null,
          isShared: touchesShared,
          walletId: fromId,
          toWalletId: toId,
          type: "transfer",
          amount,
          note: `Transfer ${fromW?.name || ""} -> ${toW?.name || ""}`,
          source: "transfer",
        })
        .returning();

      await safeAnswerCallback(ctx, "Transfer Berhasil!");

      if (touchesShared) {
        const who = getFamilyRoleShort(user.familyRole, user.firstName);
        await notifyPartnerIfShared(
          bot,
          user,
          `🤝 <b>Info Kas Keluarga:</b> <b>${escapeHtml(who)}</b> memindahkan <b>${formatRupiah(amount)}</b> (${escapeHtml(fromW?.name || "-")} → ${escapeHtml(toW?.name || "-")}).`
        );
      }

      const kb = new InlineKeyboard();
      if (tx) kb.text("🗑️ Batalkan (Undo)", `tx:delete:${tx.id}`).row();
      kb.text("💳 Cek Saldo", "act:saldo").text("🏠 Menu", "act:dashboard");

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
    // G. PENGATURAN PROFIL GAJI & ANGGARAN (flow:sg:* & flow:bg:*)
    // -------------------------------------------------------------------------

    if (data === "flow:setgaji:start") {
      await safeAnswerCallback(ctx);
      await safeEditMessageHtml(
        ctx,
        "⚙️ <b>ATUR PROFIL GAJI PRIBADI</b>\n\nLangkah 1/3: Pilih gaji pokok bulanan atau upah harianmu:",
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
        `Gaji Pokok: <b>${formatRupiah(baseAmount)}</b>\n\nLangkah 2/3: Pilih tunjangan per hari berangkat:`,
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
        `Pokok: <b>${formatRupiah(baseAmount)}</b>\nTunjangan: <b>${formatRupiah(allowance)}/hari</b>\n\nLangkah 3/3: Pilih tanggal gajian:`,
        getSetGajiPaydayKeyboard(baseAmount, payType, allowance)
      );
      return;
    }

    if (data === "flow:sg:custom:base") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `✏️ <b>MASUKKAN GAJI POKOK CUSTOM</b>\n\nBalas pesan ini dengan nominal gaji pokokmu:\n• <code>2.474.000</code> (Bulanan)\n• <code>150rb harian</code> (Harian)`,
        { parse_mode: "HTML", reply_markup: { force_reply: true, selective: true } }
      );
      return;
    }

    if (data.startsWith("flow:sg:custom:alw:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      await ctx.reply(
        `✏️ <b>MASUKKAN TUNJANGAN HARIAN CUSTOM</b> [${parts[4] || "0"}:${parts[5] || "monthly"}]\n\nBalas dengan nominal tunjangan per hari berangkat (atau <code>0</code>):`,
        { parse_mode: "HTML", reply_markup: { force_reply: true, selective: true } }
      );
      return;
    }

    if (data.startsWith("flow:sg:custom:day:")) {
      await safeAnswerCallback(ctx);
      const parts = data.split(":");
      await ctx.reply(
        `✏️ <b>MASUKKAN TANGGAL GAJIAN CUSTOM</b> [${parts[4] || "0"}:${parts[5] || "monthly"}:${parts[6] || "0"}]\n\nBalas dengan tanggal gajian (1–31):`,
        { parse_mode: "HTML", reply_markup: { force_reply: true, selective: true } }
      );
      return;
    }

    if (data.startsWith("flow:sg:save:")) {
      const parts = data.split(":");
      const baseAmount = parseInt(parts[3] || "0", 10);
      const payType = parts[4] as "monthly" | "daily";
      const allowance = parseInt(parts[5] || "0", 10);
      const payDay = parseInt(parts[6] || "25", 10);

      await updateSalaryProfile(user.id, { payType, baseAmount, allowancePerWorkDay: allowance, payDay });
      await safeAnswerCallback(ctx, "Profil Gaji Disimpan!");
      const { html, kb } = await buildGajiTabunganHubView(user);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "flow:sg:ded:start") {
      await safeAnswerCallback(ctx);
      await safeEditMessageHtml(
        ctx,
        "➖ <b>POTONGAN RUTIN BULANAN</b>\n\nPilih total potongan tetap bulanan (mis. BPJS/Kasbon):",
        getSetGajiDeductionKeyboard()
      );
      return;
    }

    if (data.startsWith("flow:sg:ded:save:")) {
      const amount = parseInt(data.replace("flow:sg:ded:save:", ""), 10);
      await updateSalaryProfile(user.id, { fixedDeductions: amount });
      await safeAnswerCallback(ctx, "Potongan rutin disimpan!");
      const { html, kb } = await buildGajiDetailView(user.id, user.timezone);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data === "flow:sg:ded:custom") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `✏️ <b>MASUKKAN POTONGAN RUTIN</b> [POTONGAN_GAJI]\n\nBalas dengan total potongan per bulan (contoh: <code>120rb</code> atau <code>0</code>):`,
        { parse_mode: "HTML", reply_markup: { force_reply: true, selective: true } }
      );
      return;
    }

    if (data === "flow:bg:start") {
      await safeAnswerCallback(ctx);
      const expenseCats = await getAccessibleCategories(user.id, "expense", user.householdId);
      await safeEditMessageHtml(
        ctx,
        "🎯 <b>PILIH KATEGORI ANGGARAN:</b>",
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
      await setCategoryBudget(user.id, catId, amount, getCurrentMonthPeriod(user.timezone));
      await safeAnswerCallback(ctx, amount > 0 ? "Anggaran disimpan!" : "Anggaran dihapus!");
      const { html, kb } = await buildBudgetView(user.id, user.timezone);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    if (data.startsWith("flow:bg:custom:")) {
      await safeAnswerCallback(ctx);
      const catId = data.replace("flow:bg:custom:", "");
      await ctx.reply(
        `✏️ <b>MASUKKAN ANGGARAN CUSTOM</b> [${catId}]\n\nBalas dengan batas anggaran bulanan (contoh: <code>1.5jt</code> atau <code>0</code> untuk hapus):`,
        { parse_mode: "HTML", reply_markup: { force_reply: true, selective: true } }
      );
      return;
    }

    // -------------------------------------------------------------------------
    // H. ABSEN SUSULAN, TIDAK MASUK, & ONGKOS
    // -------------------------------------------------------------------------

    if (data === "flow:abs:menu") {
      await safeAnswerCallback(ctx);
      const yesterday = getRelativeDate(-1, user.timezone);
      const twoDaysAgo = getRelativeDate(-2, user.timezone);
      await safeEditMessageHtml(
        ctx,
        "📅 <b>ABSEN SUSULAN / KOREKSI TANGGAL</b>\n\nPilih tanggal yang ingin dicatat atau diperbaiki:",
        getBackdateAttendanceKeyboard(yesterday, twoDaysAgo)
      );
      return;
    }

    if (data.startsWith("flow:abs:pick:")) {
      await safeAnswerCallback(ctx);
      const workDate = data.replace("flow:abs:pick:", "");
      await safeEditMessageHtml(
        ctx,
        `📅 Tanggal: <b>${formatDisplayDate(workDate, user.timezone)}</b>\n\nPilih status kehadiran:`,
        getStatusAbsenTanggalKeyboard(workDate)
      );
      return;
    }

    if (data === "flow:abs:custom") {
      await safeAnswerCallback(ctx);
      await ctx.reply(
        `✏️ <b>PILIH TANGGAL ABSEN</b> [ABSEN_TGL]\n\nBalas dengan angka tanggal bulan ini (mis. <code>14</code>) atau tanggal lengkap (mis. <code>14/11</code>):`,
        { parse_mode: "HTML", reply_markup: { force_reply: true, selective: true } }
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
            `✅ <b>Absen Berangkat Tercatat!</b>\n📅 Tanggal: <b>${formatDisplayDate(workDate, user.timezone)}</b>\n\nIngin sekalian mencatat ongkos untuk tanggal ini?`,
            getOngkosBerangkatKeyboard(workDate)
          );
          return;
        }

        const kb = new InlineKeyboard()
          .text("📅 Lihat Kalender", `act:rekapabsen:${workDate.slice(0, 7)}`)
          .text("🏠 Dashboard", "act:dashboard");

        await safeEditMessageHtml(
          ctx,
          `✅ <b>Status Kehadiran Tercatat!</b>\n📅 Tanggal: <b>${formatDisplayDate(workDate, user.timezone)}</b>\nStatus: <b>${getAttendanceBadge(status)}</b>`,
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
          .text("📅 Kalender Absen", "act:rekapabsen")
          .text("🏠 Dashboard", "act:dashboard");
        await safeEditMessageHtml(ctx, "✅ <b>Absen Berangkat Tercatat (Tanpa Ongkos)!</b>", kb);
        return;
      }

      if (parts[1] === "custom") {
        await safeAnswerCallback(ctx);
        const workDate = parts[2] || today;
        await ctx.reply(
          `✏️ <b>MASUKKAN ONGKOS CUSTOM</b> [ONGKOS:${workDate}]\n\nBalas dengan nominal ongkos (contoh: <code>12rb</code> atau <code>20rb @bank</code>):`,
          { parse_mode: "HTML", reply_markup: { force_reply: true, selective: true } }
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
          : new InlineKeyboard().text("🏠 Dashboard", "act:dashboard");

        await safeEditMessageHtml(
          ctx,
          `✅ <b>Absen &amp; Ongkos Berangkat Tercatat!</b>\n` +
            `📅 Tanggal: <b>${formatDisplayDate(workDate, user.timezone)}</b>\n` +
            `🛵 Ongkos: <b>${formatRupiah(amount)}</b> (Transportasi)\n` +
            `💳 Dompet: <b>${escapeHtml(res.walletName)}</b>`,
          kb
        );
      }
      return;
    }

    // -------------------------------------------------------------------------
    // I. AKSI CEPAT TRANSAKSI (Ganti Dompet, Ganti Kategori, Undo)
    // -------------------------------------------------------------------------

    if (data.startsWith("tx:chwal:")) {
      await safeAnswerCallback(ctx);
      const txId = parseInt(data.replace("tx:chwal:", ""), 10);
      const allWallets = await getAccessibleWallets(user.id, user.householdId);

      const kb = new InlineKeyboard();
      let col = 0;
      for (const w of allWallets) {
        kb.text(`${getWalletIcon(w.type, w.emoji)} ${w.name}`, `tx:setwal:${txId}:${w.id}`);
        col++;
        if (col % 2 === 0) kb.row();
      }
      if (col % 2 !== 0) kb.row();
      kb.text("🏠 Menu Utama", "act:dashboard");

      await safeEditMessageHtml(ctx, "💳 <b>PILIH POS ALOKASI BARU UNTUK TRANSAKSI INI:</b>", kb);
      return;
    }

    if (data.startsWith("tx:setwal:")) {
      const parts = data.split(":");
      const txId = parseInt(parts[2] || "0", 10);
      const walletId = parseInt(parts[3] || "0", 10);

      const { updated, wallet } = await updateTransactionWallet(
        txId,
        user.id,
        walletId,
        user.householdId
      );
      await safeAnswerCallback(ctx, "Pos alokasi diperbarui!");

      await safeEditMessageHtml(
        ctx,
        `✅ <b>Pos Alokasi Transaksi Diperbarui!</b>\n\n` +
          `📝 <b>Catatan:</b> ${escapeHtml(updated?.note || "-")}\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(updated?.amount || 0)}\n` +
          `💳 <b>Pos Alokasi Baru:</b> ${wallet ? `${getWalletIcon(wallet.type, wallet.emoji)} ${escapeHtml(wallet.name)}` : "-"}`,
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
      const allCats = await getAccessibleCategories(user.id, kind, user.householdId);

      const kb = new InlineKeyboard();
      let col = 0;
      for (const c of allCats) {
        const label = c.isShared ? `👨‍👩‍👧 ${c.emoji} ${c.name}` : `${c.emoji} ${c.name}`;
        kb.text(label, `tx:setcat:${txId}:${c.id}`);
        col++;
        if (col % 2 === 0) kb.row();
      }
      if (col % 2 !== 0) kb.row();
      kb.text("🏠 Menu Utama", "act:dashboard");

      await safeEditMessageHtml(ctx, "📂 <b>PILIH KATEGORI BARU UNTUK TRANSAKSI INI:</b>", kb);
      return;
    }

    if (data.startsWith("tx:setcat:")) {
      const parts = data.split(":");
      const txId = parseInt(parts[2] || "0", 10);
      const catId = parseInt(parts[3] || "0", 10);

      const [updated, catRows] = await Promise.all([
        updateTransactionCategory(txId, user.id, catId, user.householdId),
        db.select().from(categories).where(eq(categories.id, catId)).limit(1),
      ]);
      const cat = catRows[0];
      await safeAnswerCallback(ctx, "Kategori diperbarui!");

      await safeEditMessageHtml(
        ctx,
        `✅ <b>Kategori Transaksi Diperbarui!</b>\n\n` +
          `📝 <b>Catatan:</b> ${escapeHtml(updated?.note || "-")}\n` +
          `💵 <b>Nominal:</b> ${formatRupiah(updated?.amount || 0)}\n` +
          `📂 <b>Kategori Baru:</b> ${cat?.emoji || "📁"} ${escapeHtml(cat?.name || "-")}${cat?.isShared ? " 👨‍👩‍👧" : ""}`,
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
            .text("🏠 Dashboard", "act:dashboard");
          await safeEditMessageHtml(
            ctx,
            `🗑️ <b>Transaksi dihapus (Undo berhasil).</b>\n<i>${escapeHtml(deleted.note || "-")} (${formatRupiah(deleted.amount)})</i>`,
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
        await safeAnswerCallback(ctx, deleted ? "Transaksi dihapus!" : "Tidak ditemukan.");
      }
      const { html, kb } = await buildRiwayatView(user.id, user.timezone, user.householdId);
      await safeEditMessageHtml(ctx, html, kb);
      return;
    }

    // -------------------------------------------------------------------------
    // J. MENU PENGATURAN (flow:set:*)
    // -------------------------------------------------------------------------

    if (data === "flow:set:wallet") {
      await safeAnswerCallback(ctx);
      const personalWallets = (await getAccessibleWallets(user.id, null)).filter(
        (w) => !w.isShared
      );
      const kb = new InlineKeyboard();
      let col = 0;
      for (const w of personalWallets) {
        const check = w.id === user.defaultWalletId ? " ✅" : "";
        kb.text(`${getWalletIcon(w.type, w.emoji)} ${w.name}${check}`, `flow:set:wsave:${w.id}`);
        col++;
        if (col % 2 === 0) kb.row();
      }
      if (col % 2 !== 0) kb.row();
      kb.text("🔙 Pengaturan", "act:settings");
      await safeEditMessageHtml(
        ctx,
        "💳 <b>PILIH POS ALOKASI DEFAULT PRIBADI:</b>\n\nDipakai otomatis untuk pencatatan pribadi tanpa <code>@tag</code>:",
        kb
      );
      return;
    }

    if (data.startsWith("flow:set:wsave:")) {
      const walletId = parseInt(data.replace("flow:set:wsave:", ""), 10);
      const { user: updatedUser, wallet } = await updateUserDefaultWallet(user.id, walletId);
      await safeAnswerCallback(ctx, `Pos default: ${wallet.name}`);
      if (updatedUser) {
        const { html, kb } = await buildSettingsView(updatedUser);
        await safeEditMessageHtml(ctx, html, kb);
      }
      return;
    }

    if (data === "flow:set:toggle_partner") {
      const current = user.settings?.notifyPartnerOnSharedTx !== false;
      const updatedUser = await updateUserSettings(user.id, {
        notifyPartnerOnSharedTx: !current,
      });
      await safeAnswerCallback(
        ctx,
        !current ? "Notifikasi pasangan diaktifkan!" : "Notifikasi pasangan dimatikan!"
      );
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
      await safeAnswerCallback(ctx, !current ? "Pengingat absen aktif!" : "Pengingat absen nonaktif!");
      if (updatedUser) {
        const { html, kb } = await buildSettingsView(updatedUser);
        await safeEditMessageHtml(ctx, html, kb);
      }
      return;
    }

    if (data === "flow:set:cycle_days") {
      const cur = user.settings?.reminderDays || "all";
      const nextDays = cur === "all" ? "mon_fri" : cur === "mon_fri" ? "mon_sat" : "all";
      const updatedUser = await updateUserSettings(user.id, { reminderDays: nextDays });
      await safeAnswerCallback(ctx, `Jadwal: ${getReminderDaysLabel(nextDays)}`);
      if (updatedUser) {
        const { html, kb } = await buildSettingsView(updatedUser);
        await safeEditMessageHtml(ctx, html, kb);
      }
      return;
    }

    if (data === "flow:set:toggle_night") {
      const current = user.settings?.enableNightSummary !== false;
      const updatedUser = await updateUserSettings(user.id, { enableNightSummary: !current });
      await safeAnswerCallback(ctx, !current ? "Rekap malam aktif!" : "Rekap malam nonaktif!");
      if (updatedUser) {
        const { html, kb } = await buildSettingsView(updatedUser);
        await safeEditMessageHtml(ctx, html, kb);
      }
      return;
    }

    if (data === "flow:set:addcat") {
      await safeAnswerCallback(ctx);
      const kb = new InlineKeyboard();
      if (user.householdId) {
        kb.text("👨‍👩‍👧 Kategori Gabungan Keluarga", "flow:fam:addcat").row();
      }
      kb.text("🔴 Kategori Pribadi (Keluar)", "flow:set:addcat_kind:expense")
        .text("🟢 Kategori Pribadi (Masuk)", "flow:set:addcat_kind:income")
        .row()
        .text("🔙 Pengaturan", "act:settings");

      await safeEditMessageHtml(
        ctx,
        "🏷️ <b>TAMBAH KATEGORI BARU</b>\n\nPilih apakah kategori untuk <b>Gabungan Keluarga</b> atau <b>Pribadi</b>:",
        kb
      );
      return;
    }

    if (data.startsWith("flow:set:addcat_kind:")) {
      await safeAnswerCallback(ctx);
      const kind = data.replace("flow:set:addcat_kind:", "");
      await ctx.reply(
        `✏️ <b>NAMA KATEGORI PRIBADI BARU</b> [ADDCAT:${kind}]\n\nBalas dengan emoji (opsional) + nama kategori:\nContoh: <code>☕ Nongkrong</code> atau <code>🏥 Kesehatan</code>`,
        { parse_mode: "HTML", reply_markup: { force_reply: true, selective: true } }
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
