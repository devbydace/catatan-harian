import { eq, and, or, asc } from "drizzle-orm";
import { db } from "../../db/index.js";
import { savingGoals, wallets, transactions } from "../../db/schema.js";

/**
 * Mengambil seluruh target tabungan aktif milik user (termasuk Tabungan Keluarga jika tergabung)
 */
export async function getSavingGoalsForUser(
  userId: number,
  householdId?: number | null
) {
  const condition = householdId
    ? and(
        eq(savingGoals.isArchived, false),
        or(
          and(eq(savingGoals.userId, userId), eq(savingGoals.isShared, false)),
          and(eq(savingGoals.householdId, householdId), eq(savingGoals.isShared, true))
        )
      )
    : and(eq(savingGoals.userId, userId), eq(savingGoals.isArchived, false));

  const [goals, allWallets] = await Promise.all([
    db
      .select()
      .from(savingGoals)
      .where(condition)
      .orderBy(asc(savingGoals.id)),
    db
      .select()
      .from(wallets)
      .where(
        householdId
          ? or(eq(wallets.userId, userId), eq(wallets.householdId, householdId))
          : eq(wallets.userId, userId)
      ),
  ]);

  const walletMap = new Map(allWallets.map((w) => [w.id, w.name]));

  // Urutkan Tabungan Bersama Keluarga dulu, lalu Pribadi
  const sorted = [...goals].sort((a, b) => {
    if (a.isShared !== b.isShared) return a.isShared ? -1 : 1;
    return a.id - b.id;
  });

  const enriched = sorted.map((g) => {
    const pct =
      g.targetAmount > 0 ? Math.min(100, Math.round((g.currentAmount / g.targetAmount) * 100)) : 0;
    return {
      ...g,
      percentage: pct,
      remaining: Math.max(0, g.targetAmount - g.currentAmount),
      isCompleted: g.currentAmount >= g.targetAmount,
      walletName: g.walletId ? walletMap.get(g.walletId) || undefined : undefined,
    };
  });

  const totalSaved = enriched.reduce((sum, g) => sum + g.currentAmount, 0);
  const totalTarget = enriched.reduce((sum, g) => sum + g.targetAmount, 0);

  return {
    goals: enriched,
    totalSaved,
    totalTarget,
  };
}

/**
 * Membuat Target Tabungan baru (bisa Pribadi atau Bersama Keluarga)
 */
export async function createSavingGoal(
  userId: number,
  params: {
    name: string;
    emoji: string;
    targetAmount: number;
    walletId?: number | null;
    householdId?: number | null;
    isShared?: boolean;
  }
) {
  const isShared = Boolean(params.isShared && params.householdId);
  const [created] = await db
    .insert(savingGoals)
    .values({
      userId,
      householdId: isShared ? params.householdId! : null,
      isShared,
      name: params.name.trim(),
      emoji: params.emoji.trim() || "🎯",
      targetAmount: Math.round(params.targetAmount),
      currentAmount: 0,
      walletId: params.walletId ?? null,
    })
    .returning();

  return created;
}

/**
 * Menyetor dana ke Target Tabungan (opsional sekaligus memindahkan saldo dari dompet sumber ke dompet tujuan)
 */
export async function depositToSavingGoal(
  userId: number,
  goalId: number,
  amount: number,
  sourceWalletId?: number | null
) {
  const [goal] = await db
    .select()
    .from(savingGoals)
    .where(and(eq(savingGoals.id, goalId), eq(savingGoals.isArchived, false)))
    .limit(1);

  if (!goal) {
    throw new Error("Target tabungan tidak ditemukan.");
  }

  const cleanAmount = Math.round(amount);
  const newAmount = goal.currentAmount + cleanAmount;

  const [updated] = await db
    .update(savingGoals)
    .set({ currentAmount: newAmount, updatedAt: new Date() })
    .where(eq(savingGoals.id, goal.id))
    .returning();

  // Jika user memilih dompet sumber berbeda dari dompet penyimpanan tabungan, catat transfer saldo
  let transferTx = null;
  if (sourceWalletId && goal.walletId && sourceWalletId !== goal.walletId) {
    const [tx] = await db
      .insert(transactions)
      .values({
        userId,
        householdId: goal.isShared ? goal.householdId : null,
        isShared: goal.isShared,
        walletId: sourceWalletId,
        toWalletId: goal.walletId,
        type: "transfer",
        amount: cleanAmount,
        note: `Setor tabungan: ${goal.name}`,
        source: "saving",
      })
      .returning();
    transferTx = tx || null;
  }

  return {
    goal: updated || { ...goal, currentAmount: newAmount },
    addedAmount: cleanAmount,
    transferTx,
  };
}

/**
 * Menarik dana dari Target Tabungan (mengurangi progres tabungan)
 */
export async function withdrawFromSavingGoal(goalId: number, amount: number) {
  const [goal] = await db
    .select()
    .from(savingGoals)
    .where(and(eq(savingGoals.id, goalId), eq(savingGoals.isArchived, false)))
    .limit(1);

  if (!goal) {
    throw new Error("Target tabungan tidak ditemukan.");
  }

  const cleanAmount = Math.round(amount);
  const newAmount = Math.max(0, goal.currentAmount - cleanAmount);

  const [updated] = await db
    .update(savingGoals)
    .set({ currentAmount: newAmount, updatedAt: new Date() })
    .where(eq(savingGoals.id, goal.id))
    .returning();

  return {
    goal: updated || { ...goal, currentAmount: newAmount },
    withdrawnAmount: cleanAmount,
  };
}

/**
 * Mengarsipkan / menghapus Target Tabungan
 */
export async function archiveSavingGoal(
  userId: number,
  goalId: number,
  householdId?: number | null
) {
  const condition = householdId
    ? and(
        eq(savingGoals.id, goalId),
        or(eq(savingGoals.userId, userId), eq(savingGoals.householdId, householdId))
      )
    : and(eq(savingGoals.id, goalId), eq(savingGoals.userId, userId));

  const [archived] = await db
    .update(savingGoals)
    .set({ isArchived: true, updatedAt: new Date() })
    .where(condition)
    .returning();

  return archived || null;
}
