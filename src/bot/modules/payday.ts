import { eq, and, or, asc } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  paydayAllocations,
  wallets,
  savingGoals,
  categories,
  transactions,
} from "../../db/schema.js";
import { matchWalletByKeyword } from "./finance.js";
import {
  AllocationType,
  computePaydayBreakdown,
  ParsedManualAllocationItem,
  PaydayAllocationInput,
} from "../../lib/payday-math.js";

export type PaydayPresetKey = "family_40_40_20" | "50_30_20" | "60_20_20";

async function loadUserContextForPayday(userId: number, householdId?: number | null) {
  const [userWallets, goals] = await Promise.all([
    db
      .select()
      .from(wallets)
      .where(
        householdId
          ? and(
              eq(wallets.isArchived, false),
              or(
                and(eq(wallets.userId, userId), eq(wallets.isShared, false)),
                and(eq(wallets.householdId, householdId), eq(wallets.isShared, true))
              )
            )
          : and(eq(wallets.userId, userId), eq(wallets.isArchived, false))
      ),
    db
      .select()
      .from(savingGoals)
      .where(
        householdId
          ? and(
              eq(savingGoals.isArchived, false),
              or(
                and(eq(savingGoals.userId, userId), eq(savingGoals.isShared, false)),
                and(eq(savingGoals.householdId, householdId), eq(savingGoals.isShared, true))
              )
            )
          : and(eq(savingGoals.userId, userId), eq(savingGoals.isArchived, false))
      )
      .orderBy(asc(savingGoals.id)),
  ]);

  const sortedWallets = [...userWallets].sort((a, b) => {
    if (a.isShared !== b.isShared) return a.isShared ? 1 : -1;
    return a.id - b.id;
  });

  const kasWallet = sortedWallets.find((w) => w.isShared) || null;
  const needsWallet =
    sortedWallets.find((w) => !w.isShared && (w.type === "needs" || w.type === "bank")) ||
    sortedWallets[0] ||
    null;
  const dailyWallet =
    sortedWallets.find((w) => !w.isShared && (w.type === "daily" || w.type === "cash")) ||
    needsWallet;
  const savingWallet =
    sortedWallets.find((w) => !w.isShared && (w.type === "saving" || w.type === "ewallet")) ||
    needsWallet;
  const wantsWallet =
    sortedWallets.find((w) => !w.isShared && (w.type === "wants" || w.type === "other")) ||
    dailyWallet;
  const primaryGoal = goals.find((g) => g.isShared) || goals[0] || null;

  return {
    userWallets: sortedWallets,
    goals,
    kasWallet,
    needsWallet,
    dailyWallet,
    savingWallet,
    wantsWallet,
    primaryGoal,
  };
}

function resolveAutoTarget(
  ctx: Awaited<ReturnType<typeof loadUserContextForPayday>>,
  item: { name: string; walletHint?: string }
): { targetWalletId: number | null; targetGoalId: number | null } {
  const lower = item.name.toLowerCase();
  let targetWalletId = ctx.dailyWallet?.id ?? ctx.needsWallet?.id ?? null;
  let targetGoalId: number | null = null;

  if (item.walletHint) {
    const matched = matchWalletByKeyword(ctx.userWallets, item.walletHint);
    if (matched) {
      targetWalletId = matched.id;
    }
  } else {
    // 1. Cek kecocokan langsung dengan nama pos alokasi yang dimiliki user
    const directMatch = matchWalletByKeyword(ctx.userWallets, item.name);
    if (directMatch) {
      targetWalletId = directMatch.id;
    } else if (
      ctx.kasWallet &&
      (lower.includes("kas") ||
        lower.includes("keluarga") ||
        lower.includes("makan") ||
        lower.includes("kos") ||
        lower.includes("bersama"))
    ) {
      targetWalletId = ctx.kasWallet.id;
    } else if (lower.includes("harian") || lower.includes("transport") || lower.includes("ongkos")) {
      targetWalletId = ctx.dailyWallet?.id ?? targetWalletId;
    } else if (
      lower.includes("kebutuhan") ||
      lower.includes("tagihan") ||
      lower.includes("pokok") ||
      lower.includes("cicil")
    ) {
      targetWalletId = ctx.needsWallet?.id ?? targetWalletId;
    } else if (lower.includes("jajan") || lower.includes("hiburan") || lower.includes("lain")) {
      targetWalletId = ctx.wantsWallet?.id ?? targetWalletId;
    } else if (lower.includes("tabung") || lower.includes("darurat") || lower.includes("simpan")) {
      targetGoalId = ctx.primaryGoal?.id ?? null;
      targetWalletId = ctx.savingWallet?.id ?? ctx.primaryGoal?.walletId ?? targetWalletId;
    }

    // Jika tetap mengandung tabungan/darurat, kaitkan juga dengan target tabungan bila ada
    if (!targetGoalId && (lower.includes("tabung") || lower.includes("darurat") || lower.includes("simpan"))) {
      targetGoalId = ctx.primaryGoal?.id ?? null;
    }
  }

  return { targetWalletId, targetGoalId };
}

/**
 * Mengambil daftar pos bagi gaji milik user; otomatis inisialisasi template default bila belum ada.
 */
export async function getOrInitPaydayAllocations(
  userId: number,
  householdId?: number | null
): Promise<PaydayAllocationInput[]> {
  let rows = await db
    .select()
    .from(paydayAllocations)
    .where(eq(paydayAllocations.userId, userId))
    .orderBy(asc(paydayAllocations.sortOrder), asc(paydayAllocations.id));

  if (rows.length === 0) {
    const defaultPreset: PaydayPresetKey = householdId ? "family_40_40_20" : "50_30_20";
    await applyPaydayPreset(userId, householdId ?? null, defaultPreset);
    rows = await db
      .select()
      .from(paydayAllocations)
      .where(eq(paydayAllocations.userId, userId))
      .orderBy(asc(paydayAllocations.sortOrder), asc(paydayAllocations.id));
  }

  const ctx = await loadUserContextForPayday(userId, householdId);
  const walletMap = new Map(ctx.userWallets.map((w) => [w.id, w]));
  const goalMap = new Map(ctx.goals.map((g) => [g.id, g]));

  return rows.map((r) => {
    const w = r.targetWalletId ? walletMap.get(r.targetWalletId) : undefined;
    const g = r.targetGoalId ? goalMap.get(r.targetGoalId) : undefined;
    const allocationType = (r.allocationType || "percent") as AllocationType;

    return {
      id: r.id,
      name: r.name,
      emoji: r.emoji,
      allocationType,
      percentage: r.percentage,
      fixedAmount: r.fixedAmount,
      targetWalletId: r.targetWalletId,
      targetGoalId: r.targetGoalId,
      walletName: w?.name,
      isSharedWallet: Boolean(w?.isShared),
      goalName: g ? `${g.emoji} ${g.name}` : undefined,
    };
  });
}

/**
 * Menerapkan preset pembagian gaji persentase (40/40/20 Keluarga, 50/30/20, atau 60/20/20)
 */
export async function applyPaydayPreset(
  userId: number,
  householdId: number | null,
  preset: PaydayPresetKey
) {
  const ctx = await loadUserContextForPayday(userId, householdId);

  let items: Array<{
    name: string;
    emoji: string;
    percentage: number;
    targetWalletId: number | null;
    targetGoalId: number | null;
  }> = [];

  if (preset === "family_40_40_20") {
    items = [
      {
        name: "Kas Keluarga",
        emoji: "🏠",
        percentage: 40,
        targetWalletId: ctx.kasWallet?.id ?? ctx.needsWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Kebutuhan & Tagihan",
        emoji: "💼",
        percentage: 40,
        targetWalletId: ctx.needsWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Tabungan",
        emoji: "🎯",
        percentage: 20,
        targetWalletId: ctx.savingWallet?.id ?? ctx.primaryGoal?.walletId ?? null,
        targetGoalId: ctx.primaryGoal?.id ?? null,
      },
    ];
  } else if (preset === "60_20_20") {
    items = [
      {
        name: ctx.kasWallet ? "Kas & Kebutuhan" : "Kebutuhan & Tagihan",
        emoji: ctx.kasWallet ? "🏠" : "💼",
        percentage: 60,
        targetWalletId: ctx.kasWallet?.id ?? ctx.needsWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Harian & Transport",
        emoji: "🛵",
        percentage: 20,
        targetWalletId: ctx.dailyWallet?.id ?? ctx.wantsWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Tabungan",
        emoji: "🎯",
        percentage: 20,
        targetWalletId: ctx.savingWallet?.id ?? ctx.primaryGoal?.walletId ?? null,
        targetGoalId: ctx.primaryGoal?.id ?? null,
      },
    ];
  } else {
    items = [
      {
        name: ctx.kasWallet ? "Kas Keluarga" : "Kebutuhan & Tagihan",
        emoji: ctx.kasWallet ? "🏠" : "💼",
        percentage: 50,
        targetWalletId: ctx.kasWallet?.id ?? ctx.needsWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Harian & Transport",
        emoji: "🛵",
        percentage: 30,
        targetWalletId: ctx.dailyWallet?.id ?? ctx.wantsWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Tabungan",
        emoji: "🎯",
        percentage: 20,
        targetWalletId: ctx.savingWallet?.id ?? ctx.primaryGoal?.walletId ?? null,
        targetGoalId: ctx.primaryGoal?.id ?? null,
      },
    ];
  }

  await db.delete(paydayAllocations).where(eq(paydayAllocations.userId, userId));
  await db.insert(paydayAllocations).values(
    items.map((item, idx) => ({
      userId,
      name: item.name,
      emoji: item.emoji,
      allocationType: "percent",
      percentage: item.percentage,
      fixedAmount: 0,
      targetWalletId: item.targetWalletId,
      targetGoalId: item.targetGoalId,
      sortOrder: idx,
    }))
  );

  return getOrInitPaydayAllocations(userId, householdId);
}

/**
 * Menyimpan seluruh pos bagi gaji manual (nominal Rupiah tetap / sisa) sekaligus
 */
export async function saveManualPaydayAllocations(
  userId: number,
  householdId: number | null,
  items: ParsedManualAllocationItem[]
) {
  const ctx = await loadUserContextForPayday(userId, householdId);

  const mapped = items.map((item, idx) => {
    const { targetWalletId, targetGoalId } = resolveAutoTarget(ctx, item);
    return {
      userId,
      name: item.name,
      emoji: item.emoji,
      allocationType: item.allocationType,
      percentage: 0,
      fixedAmount: item.allocationType === "fixed" ? item.fixedAmount : 0,
      targetWalletId,
      targetGoalId,
      sortOrder: idx,
    };
  });

  await db.delete(paydayAllocations).where(eq(paydayAllocations.userId, userId));
  await db.insert(paydayAllocations).values(mapped);

  return getOrInitPaydayAllocations(userId, householdId);
}

/**
 * Menambahkan 1 pos manual baru ke daftar pos gajian user.
 * Jika pos yang ada sebelumnya masih mode persen, daftar dikonversi ke manual (hanya berisi pos baru ini bila ingin mulai bersih, atau ditambahkan jika sudah mode manual).
 */
export async function addManualPaydayAllocation(
  userId: number,
  householdId: number | null,
  item: ParsedManualAllocationItem
) {
  const [ctx, existingRows] = await Promise.all([
    loadUserContextForPayday(userId, householdId),
    db
      .select()
      .from(paydayAllocations)
      .where(eq(paydayAllocations.userId, userId))
      .orderBy(asc(paydayAllocations.sortOrder), asc(paydayAllocations.id)),
  ]);

  const hasPercentRows = existingRows.some(
    (r) => (r.allocationType || "percent") === "percent"
  );

  // Jika user beralih dari mode persen ke tambah pos manual pertama, bersihkan pos persen lama agar tidak campur
  if (hasPercentRows) {
    await db.delete(paydayAllocations).where(eq(paydayAllocations.userId, userId));
  } else if (item.allocationType === "remainder") {
    // Jika sudah ada pos remainder lain, ubah yang lama menjadi fixed=0 atau tolak duplikat remainder
    const existingRemainder = existingRows.find((r) => r.allocationType === "remainder");
    if (existingRemainder) {
      throw new Error(
        `Sudah ada pos penampung sisa ("${existingRemainder.name}"). Ubah pos tersebut atau masukkan nominal tetap.`
      );
    }
  }

  const nextSort = hasPercentRows
    ? 0
    : (existingRows[existingRows.length - 1]?.sortOrder ?? -1) + 1;
  const { targetWalletId, targetGoalId } = resolveAutoTarget(ctx, item);

  const [created] = await db
    .insert(paydayAllocations)
    .values({
      userId,
      name: item.name,
      emoji: item.emoji,
      allocationType: item.allocationType,
      percentage: 0,
      fixedAmount: item.allocationType === "fixed" ? item.fixedAmount : 0,
      targetWalletId,
      targetGoalId,
      sortOrder: nextSort,
    })
    .returning();

  return created || null;
}

/**
 * Memperbarui 1 item pos gajian (nominal, tipe sisa, dompet tujuan, atau target tabungan)
 */
export async function updatePaydayAllocationItem(
  userId: number,
  allocationId: number,
  updates: {
    name?: string;
    allocationType?: AllocationType;
    fixedAmount?: number;
    percentage?: number;
    targetWalletId?: number | null;
    targetGoalId?: number | null;
  }
) {
  const [updated] = await db
    .update(paydayAllocations)
    .set(updates)
    .where(and(eq(paydayAllocations.id, allocationId), eq(paydayAllocations.userId, userId)))
    .returning();
  return updated || null;
}

/**
 * Menghapus 1 item pos gajian milik user
 */
export async function deletePaydayAllocationItem(userId: number, allocationId: number) {
  const [deleted] = await db
    .delete(paydayAllocations)
    .where(and(eq(paydayAllocations.id, allocationId), eq(paydayAllocations.userId, userId)))
    .returning();
  return deleted || null;
}

/**
 * Eksekusi 1-Tap Terima & Bagi Gaji:
 * - Membagi total gaji sesuai pos manual (fixed / sisa) atau persen ke masing-masing dompet
 * - Jika masih ada sisa gaji yang belum dialokasikan ke pos manapun, otomatis dimasukkan ke Bank/dompet default
 * - Otomatis menambah progres Target Tabungan pada pos yang terhubung ke savingGoals
 */
export async function executePaydaySplit(
  userId: number,
  householdId: number | null,
  totalSalary: number,
  periodMonth: string,
  defaultPersonalWalletId?: number | null
) {
  const [allocations, ctx, gajiCats] = await Promise.all([
    getOrInitPaydayAllocations(userId, householdId),
    loadUserContextForPayday(userId, householdId),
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
  ]);

  const summary = computePaydayBreakdown(totalSalary, allocations);
  const gajiCatId = gajiCats[0]?.id ?? null;

  const defaultPersonal =
    (defaultPersonalWalletId
      ? ctx.userWallets.find((w) => w.id === defaultPersonalWalletId && !w.isShared)
      : undefined) ||
    ctx.dailyWallet ||
    ctx.needsWallet ||
    ctx.userWallets[0];

  if (!defaultPersonal) {
    throw new Error("Dompet aktif tidak ditemukan.");
  }

  const createdTxIds: number[] = [];
  let kasContributionAmount = 0;

  for (const item of summary.items) {
    if (item.amount <= 0) continue;

    const targetWalletId = item.targetWalletId || defaultPersonal.id;
    const isSharedWallet = Boolean(item.isSharedWallet && householdId);
    const noteDetail =
      item.allocationType === "percent"
        ? `${item.name} ${item.percentage}%`
        : item.allocationType === "remainder"
        ? `${item.name} - Sisa`
        : item.name;

    const [tx] = await db
      .insert(transactions)
      .values({
        userId,
        householdId: isSharedWallet ? householdId : null,
        isShared: isSharedWallet,
        walletId: targetWalletId,
        categoryId: gajiCatId,
        type: "income",
        amount: item.amount,
        note: `Gaji ${periodMonth} (${noteDetail})`,
        source: "salary_split",
      })
      .returning();

    if (tx) createdTxIds.push(tx.id);
    if (isSharedWallet) kasContributionAmount += item.amount;

    if (item.targetGoalId) {
      const [g] = await db
        .select()
        .from(savingGoals)
        .where(eq(savingGoals.id, item.targetGoalId))
        .limit(1);
      if (g && !g.isArchived) {
        await db
          .update(savingGoals)
          .set({ currentAmount: g.currentAmount + item.amount, updatedAt: new Date() })
          .where(eq(savingGoals.id, g.id));
      }
    }
  }

  // Jika mode manual menyisakan dana yang belum masuk pos manapun, masukkan ke dompet default pribadi (Bank)
  let unallocatedAmount = 0;
  let unallocatedWalletName: string | undefined;

  if (summary.unallocatedRemainder > 0) {
    unallocatedAmount = summary.unallocatedRemainder;
    unallocatedWalletName = defaultPersonal.name;
    const [tx] = await db
      .insert(transactions)
      .values({
        userId,
        householdId: null,
        isShared: false,
        walletId: defaultPersonal.id,
        categoryId: gajiCatId,
        type: "income",
        amount: unallocatedAmount,
        note: `Gaji ${periodMonth} (Sisa Gaji)`,
        source: "salary_split",
      })
      .returning();

    if (tx) createdTxIds.push(tx.id);
  }

  return {
    totalSalary,
    periodMonth,
    mode: summary.mode,
    breakdown: summary.items,
    unallocatedAmount,
    unallocatedWalletName,
    exceedsSalary: summary.exceedsSalary,
    createdTxIds,
    kasContributionAmount,
  };
}
