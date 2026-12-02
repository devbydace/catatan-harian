import { eq, and, or, asc } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  paydayAllocations,
  wallets,
  savingGoals,
  categories,
  transactions,
} from "../../db/schema.js";
import {
  calculatePaydayBreakdown,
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

  const kasWallet = userWallets.find((w) => w.isShared) || null;
  const bankWallet = userWallets.find((w) => !w.isShared && w.type === "bank") || userWallets[0] || null;
  const ewallet = userWallets.find((w) => !w.isShared && w.type === "ewallet") || bankWallet;
  const cashWallet = userWallets.find((w) => !w.isShared && w.type === "cash") || bankWallet;
  const primaryGoal = goals.find((g) => g.isShared) || goals[0] || null;

  return {
    userWallets,
    goals,
    kasWallet,
    bankWallet,
    ewallet,
    cashWallet,
    primaryGoal,
  };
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
    return {
      id: r.id,
      name: r.name,
      emoji: r.emoji,
      percentage: r.percentage,
      targetWalletId: r.targetWalletId,
      targetGoalId: r.targetGoalId,
      walletName: w?.name,
      isSharedWallet: Boolean(w?.isShared),
      goalName: g ? `${g.emoji} ${g.name}` : undefined,
    };
  });
}

/**
 * Menerapkan preset pembagian gaji (40/40/20 Keluarga, 50/30/20, atau 60/20/20)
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
        targetWalletId: ctx.kasWallet?.id ?? ctx.bankWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Kebutuhan Pribadi",
        emoji: "🏦",
        percentage: 40,
        targetWalletId: ctx.bankWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Tabungan",
        emoji: "🎯",
        percentage: 20,
        targetWalletId: ctx.primaryGoal?.walletId ?? ctx.bankWallet?.id ?? null,
        targetGoalId: ctx.primaryGoal?.id ?? null,
      },
    ];
  } else if (preset === "60_20_20") {
    items = [
      {
        name: ctx.kasWallet ? "Kas & Kebutuhan" : "Kebutuhan Pokok",
        emoji: ctx.kasWallet ? "🏠" : "🏦",
        percentage: 60,
        targetWalletId: ctx.kasWallet?.id ?? ctx.bankWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Harian & Jajan",
        emoji: "📱",
        percentage: 20,
        targetWalletId: ctx.ewallet?.id ?? ctx.cashWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Tabungan",
        emoji: "🎯",
        percentage: 20,
        targetWalletId: ctx.primaryGoal?.walletId ?? ctx.bankWallet?.id ?? null,
        targetGoalId: ctx.primaryGoal?.id ?? null,
      },
    ];
  } else {
    // 50 / 30 / 20
    items = [
      {
        name: ctx.kasWallet ? "Kas Keluarga" : "Kebutuhan Pokok",
        emoji: ctx.kasWallet ? "🏠" : "🏦",
        percentage: 50,
        targetWalletId: ctx.kasWallet?.id ?? ctx.bankWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Harian & Pribadi",
        emoji: "📱",
        percentage: 30,
        targetWalletId: ctx.ewallet?.id ?? ctx.bankWallet?.id ?? null,
        targetGoalId: null,
      },
      {
        name: "Tabungan",
        emoji: "🎯",
        percentage: 20,
        targetWalletId: ctx.primaryGoal?.walletId ?? ctx.bankWallet?.id ?? null,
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
      percentage: item.percentage,
      targetWalletId: item.targetWalletId,
      targetGoalId: item.targetGoalId,
      sortOrder: idx,
    }))
  );

  return getOrInitPaydayAllocations(userId, householdId);
}

/**
 * Menyimpan aturan pos bagi gaji custom dari teks user (otomatis memetakan dompet & target tabungan)
 */
export async function saveCustomPaydayAllocations(
  userId: number,
  householdId: number | null,
  items: Array<{ name: string; emoji: string; percentage: number }>
) {
  const ctx = await loadUserContextForPayday(userId, householdId);

  const mapped = items.map((item, idx) => {
    const lower = item.name.toLowerCase();
    let targetWalletId = ctx.bankWallet?.id ?? null;
    let targetGoalId: number | null = null;

    if (
      ctx.kasWallet &&
      (lower.includes("kas") ||
        lower.includes("keluarga") ||
        lower.includes("makan") ||
        lower.includes("kos") ||
        lower.includes("bersama"))
    ) {
      targetWalletId = ctx.kasWallet.id;
    } else if (lower.includes("tunai") || lower.includes("cash")) {
      targetWalletId = ctx.cashWallet?.id ?? targetWalletId;
    } else if (
      lower.includes("ewallet") ||
      lower.includes("jajan") ||
      lower.includes("harian") ||
      lower.includes("gopay") ||
      lower.includes("ovo") ||
      lower.includes("dana")
    ) {
      targetWalletId = ctx.ewallet?.id ?? targetWalletId;
    } else if (lower.includes("tabung") || lower.includes("darurat") || lower.includes("simpan")) {
      targetGoalId = ctx.primaryGoal?.id ?? null;
      targetWalletId = ctx.primaryGoal?.walletId ?? ctx.bankWallet?.id ?? targetWalletId;
    }

    return {
      userId,
      name: item.name,
      emoji: item.emoji,
      percentage: item.percentage,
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
 * Eksekusi 1-Tap Terima & Bagi Gaji:
 * - Membagi total gaji ke dompet masing-masing (termasuk patungan langsung ke Kas Keluarga bila ada pos Kas)
 * - Otomatis menambah progres Target Tabungan pada pos yang terhubung ke savingGoals
 */
export async function executePaydaySplit(
  userId: number,
  householdId: number | null,
  totalSalary: number,
  periodMonth: string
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

  const breakdown = calculatePaydayBreakdown(totalSalary, allocations);
  const gajiCatId = gajiCats[0]?.id ?? null;
  const fallbackWalletId = ctx.bankWallet?.id ?? ctx.userWallets[0]?.id;

  if (!fallbackWalletId) {
    throw new Error("Dompet aktif tidak ditemukan.");
  }

  const createdTxIds: number[] = [];
  let kasContributionAmount = 0;

  for (const item of breakdown) {
    if (item.amount <= 0) continue;

    const targetWalletId = item.targetWalletId || fallbackWalletId;
    const isSharedWallet = Boolean(item.isSharedWallet && householdId);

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
        note: `Gaji ${periodMonth} (${item.name} ${item.percentage}%)`,
        source: "salary_split",
      })
      .returning();

    if (tx) createdTxIds.push(tx.id);
    if (isSharedWallet) kasContributionAmount += item.amount;

    // Jika pos ini terhubung ke Target Tabungan, otomatis tambah progresnya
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

  return {
    totalSalary,
    periodMonth,
    breakdown,
    createdTxIds,
    kasContributionAmount,
  };
}
