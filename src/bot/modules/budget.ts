import { eq, and, sql, isNull } from "drizzle-orm";
import { db } from "../../db/index.js";
import { budgets, categories, transactions } from "../../db/schema.js";
import { getCurrentMonthPeriod } from "../../lib/date.js";
import { formatRupiah } from "../../lib/money-parser.js";
import { escapeHtml } from "../../lib/format.js";

/**
 * Mengatur batas anggaran bulanan untuk kategori tertentu.
 * Jika amount <= 0, anggaran untuk kategori tersebut dihapus.
 */
export async function setCategoryBudget(
  userId: number,
  categoryId: number,
  amount: number,
  periodMonth: string = getCurrentMonthPeriod()
) {
  const existing = await db
    .select()
    .from(budgets)
    .where(
      and(
        eq(budgets.userId, userId),
        eq(budgets.categoryId, categoryId),
        eq(budgets.periodMonth, periodMonth)
      )
    )
    .limit(1);

  if (amount <= 0) {
    if (existing[0]) {
      await db.delete(budgets).where(eq(budgets.id, existing[0].id));
    }
    return null;
  }

  if (existing.length > 0 && existing[0]) {
    const [updated] = await db
      .update(budgets)
      .set({ amount })
      .where(eq(budgets.id, existing[0].id))
      .returning();
    return updated;
  }

  const [inserted] = await db
    .insert(budgets)
    .values({
      userId,
      categoryId,
      periodMonth,
      amount,
    })
    .returning();

  return inserted;
}

/**
 * Mendapatkan status seluruh anggaran bulanan (dioptimalkan menjadi 2 query paralel bebas N+1)
 */
export async function getBudgetSummary(
  userId: number,
  periodMonth: string = getCurrentMonthPeriod(),
  timezone: string = "Asia/Jakarta"
) {
  const [userBudgets, spentRows] = await Promise.all([
    db
      .select({
        id: budgets.id,
        categoryId: budgets.categoryId,
        budgetAmount: budgets.amount,
        categoryName: categories.name,
        categoryEmoji: categories.emoji,
      })
      .from(budgets)
      .innerJoin(categories, eq(budgets.categoryId, categories.id))
      .where(and(eq(budgets.userId, userId), eq(budgets.periodMonth, periodMonth))),
    db
      .select({
        categoryId: transactions.categoryId,
        total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.type, "expense"),
          sql`TO_CHAR(${transactions.occurredAt} AT TIME ZONE ${timezone}, 'YYYY-MM') = ${periodMonth}`,
          isNull(transactions.deletedAt)
        )
      )
      .groupBy(transactions.categoryId),
  ]);

  const spentMap = new Map<number, number>();
  for (const row of spentRows) {
    if (row.categoryId !== null) {
      spentMap.set(row.categoryId, Number(row.total || 0));
    }
  }

  const list = userBudgets.map((b) => {
    const spent = spentMap.get(b.categoryId) || 0;
    const remaining = b.budgetAmount - spent;
    const percentage = b.budgetAmount > 0 ? Math.round((spent / b.budgetAmount) * 100) : 0;

    return {
      categoryId: b.categoryId,
      name: b.categoryName,
      emoji: b.categoryEmoji,
      budget: b.budgetAmount,
      spent,
      remaining,
      percentage,
      isOverBudget: spent > b.budgetAmount,
    };
  });

  return {
    periodMonth,
    budgets: list,
  };
}

/**
 * Mengecek apakah pengeluaran kategori telah mendekati atau melebihi anggaran (>=80% atau >=100%).
 * Mengembalikan pesan berformat HTML.
 */
export async function checkBudgetAlert(
  userId: number,
  categoryId: number,
  periodMonth: string = getCurrentMonthPeriod(),
  timezone: string = "Asia/Jakarta"
): Promise<string | null> {
  const [budgetRows, spentRes] = await Promise.all([
    db
      .select({
        amount: budgets.amount,
        catName: categories.name,
        catEmoji: categories.emoji,
      })
      .from(budgets)
      .innerJoin(categories, eq(budgets.categoryId, categories.id))
      .where(
        and(
          eq(budgets.userId, userId),
          eq(budgets.categoryId, categoryId),
          eq(budgets.periodMonth, periodMonth)
        )
      )
      .limit(1),
    db
      .select({ total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)` })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.categoryId, categoryId),
          eq(transactions.type, "expense"),
          sql`TO_CHAR(${transactions.occurredAt} AT TIME ZONE ${timezone}, 'YYYY-MM') = ${periodMonth}`,
          isNull(transactions.deletedAt)
        )
      ),
  ]);

  const b = budgetRows[0];
  if (!b || b.amount <= 0) return null;

  const spent = Number(spentRes[0]?.total || 0);
  const percentage = Math.round((spent / b.amount) * 100);
  const safeName = escapeHtml(b.catName);

  if (percentage >= 100) {
    return `🚨 <b>PERINGATAN ANGGARAN HABIS!</b>\nPengeluaran ${b.catEmoji} <b>${safeName}</b> telah mencapai/melebihi batas anggaran (${percentage}%): ${formatRupiah(spent)} / ${formatRupiah(b.amount)}.`;
  } else if (percentage >= 80) {
    return `⚠️ <b>PERINGATAN ANGGARAN (${percentage}%)</b>\nPengeluaran ${b.catEmoji} <b>${safeName}</b> sudah mencapai ${formatRupiah(spent)} dari batas ${formatRupiah(b.amount)}.`;
  }

  return null;
}
