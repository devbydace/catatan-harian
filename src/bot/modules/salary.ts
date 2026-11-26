import { eq, and } from "drizzle-orm";
import { db } from "../../db/index.js";
import { salaryProfiles, categories, wallets, transactions } from "../../db/schema.js";
import { getAttendanceMonthSummary } from "./attendance.js";
import { getCurrentMonthPeriod, getDaysUntilPayday } from "../../lib/date.js";

/**
 * Menghitung estimasi gaji bulan berjalan berdasarkan data kehadiran (2 query paralel).
 * Catatan: Untuk gaji bulanan (monthly), gaji pokok dihitung utuh (tidak dipotong hari tidak masuk),
 * ditambah tunjangan harian x hari berangkat, dikurangi potongan tetap.
 */
export async function calculateSalaryEstimation(
  userId: number,
  periodMonth?: string,
  timezone: string = "Asia/Jakarta"
) {
  const targetPeriod = periodMonth || getCurrentMonthPeriod(timezone);

  const [profiles, attendanceSummary] = await Promise.all([
    db
      .select()
      .from(salaryProfiles)
      .where(eq(salaryProfiles.userId, userId))
      .limit(1),
    getAttendanceMonthSummary(userId, targetPeriod),
  ]);

  const profile = profiles[0] || {
    payType: "monthly",
    baseAmount: 0,
    payDay: 25,
    allowancePerWorkDay: 0,
    fixedDeductions: 0,
  };

  const daysWorked = attendanceSummary.berangkat;

  let totalBase = 0;
  if (profile.payType === "daily") {
    totalBase = profile.baseAmount * daysWorked;
  } else {
    totalBase = profile.baseAmount;
  }

  const totalAllowance = profile.allowancePerWorkDay * daysWorked;
  const totalDeductions = profile.fixedDeductions;
  const netEstimatedSalary = Math.max(0, totalBase + totalAllowance - totalDeductions);
  const daysUntilPayday = getDaysUntilPayday(profile.payDay, timezone);

  return {
    periodMonth: targetPeriod,
    payType: profile.payType,
    payDay: profile.payDay,
    baseAmount: profile.baseAmount,
    daysWorked,
    totalBase,
    allowancePerWorkDay: profile.allowancePerWorkDay,
    totalAllowance,
    totalDeductions,
    netEstimatedSalary,
    daysUntilPayday,
    attendanceSummary,
  };
}

/**
 * Memperbarui konfigurasi profil gaji pengguna
 */
export async function updateSalaryProfile(
  userId: number,
  params: {
    payType?: "monthly" | "daily";
    baseAmount?: number;
    allowancePerWorkDay?: number;
    payDay?: number;
    fixedDeductions?: number;
  }
) {
  const existing = await db
    .select()
    .from(salaryProfiles)
    .where(eq(salaryProfiles.userId, userId))
    .limit(1);

  if (existing.length > 0 && existing[0]) {
    const [updated] = await db
      .update(salaryProfiles)
      .set({
        ...params,
        updatedAt: new Date(),
      })
      .where(eq(salaryProfiles.id, existing[0].id))
      .returning();
    return updated;
  } else {
    const [inserted] = await db
      .insert(salaryProfiles)
      .values({
        userId,
        payType: params.payType || "monthly",
        baseAmount: params.baseAmount || 0,
        allowancePerWorkDay: params.allowancePerWorkDay || 0,
        payDay: params.payDay || 25,
        fixedDeductions: params.fixedDeductions || 0,
      })
      .returning();
    return inserted;
  }
}

/**
 * Mencatat penerimaan gaji 1-tap langsung sebagai transaksi pemasukan ke dompet pilihan
 */
export async function recordSalaryPayout(
  userId: number,
  walletId: number,
  amount: number,
  periodMonth: string
) {
  const [gajiCats, walletRows] = await Promise.all([
    db
      .select()
      .from(categories)
      .where(
        and(
          eq(categories.userId, userId),
          eq(categories.kind, "income"),
          eq(categories.name, "Gaji")
        )
      )
      .limit(1),
    db
      .select()
      .from(wallets)
      .where(and(eq(wallets.id, walletId), eq(wallets.userId, userId)))
      .limit(1),
  ]);

  const targetWallet = walletRows[0];
  if (!targetWallet) {
    throw new Error("Dompet tujuan tidak ditemukan.");
  }

  const [tx] = await db
    .insert(transactions)
    .values({
      userId,
      walletId: targetWallet.id,
      categoryId: gajiCats[0]?.id ?? null,
      type: "income",
      amount,
      note: `Gaji periode ${periodMonth}`,
      source: "salary",
    })
    .returning();

  return {
    transaction: tx,
    walletName: targetWallet.name,
  };
}
