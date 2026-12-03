import { eq, and, isNull, sql, desc, or } from "drizzle-orm";
import { db } from "../../db/index.js";
import { transactions, wallets, categories, attendances } from "../../db/schema.js";
import { ParsedTransaction } from "../../lib/money-parser.js";
import {
  getTodayDate,
  getRelativeDate,
  resolveDateToTimestamp,
} from "../../lib/date.js";

/**
 * Mencocokkan nama pos alokasi uang dari tag/input teks secara fleksibel
 * (mendukung @harian, @kebutuhan, @tabungan, @jajan, @kas, maupun nama pos custom)
 */
export function matchWalletByKeyword<
  T extends { id: number; name: string; type: string; isShared?: boolean }
>(userWallets: T[], rawKeyword: string): T | undefined {
  const tag = rawKeyword.toLowerCase().replace(/[-_ ]/g, "");
  if (!tag) return undefined;

  return userWallets.find((w) => {
    const wName = w.name.toLowerCase().replace(/[-_ &]/g, "");
    if (wName === tag || wName.includes(tag) || tag.includes(wName)) return true;
    if (
      ["kas", "kaskeluarga", "keluarga", "bersama", "shared"].includes(tag) &&
      (w.isShared || w.type === "shared")
    ) {
      return true;
    }
    if (
      ["harian", "transport", "ongkos", "bensin", "daily", "cash", "tunai"].includes(tag) &&
      (w.type === "daily" || w.type === "cash")
    ) {
      return true;
    }
    if (
      [
        "kebutuhan",
        "tagihan",
        "pokok",
        "kos",
        "cicilan",
        "needs",
        "bank",
        "jago",
        "bca",
        "bri",
        "mandiri",
        "bni",
        "bsi",
        "rekening",
      ].includes(tag) &&
      (w.type === "needs" || w.type === "bank")
    ) {
      return true;
    }
    if (
      ["tabungan", "darurat", "simpan", "saving", "gopay", "ovo", "dana", "ewallet"].includes(tag) &&
      (w.type === "saving" || w.type === "ewallet")
    ) {
      return true;
    }
    if (
      ["jajan", "hiburan", "kopi", "wants", "lain", "lainlain", "lainnya", "other"].includes(tag) &&
      (w.type === "wants" || w.type === "other")
    ) {
      return true;
    }
    return false;
  });
}

/**
 * Mengambil seluruh dompet yang bisa diakses user: 4 dompet pribadi + Kas Keluarga (jika tergabung)
 */
export async function getAccessibleWallets(userId: number, householdId?: number | null) {
  const rows = await db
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
        : and(
            eq(wallets.userId, userId),
            eq(wallets.isShared, false),
            eq(wallets.isArchived, false)
          )
    );

  // Urutkan: dompet pribadi sesuai ID, lalu Kas Keluarga di akhir (atau terpisah sesuai kebutuhan)
  return [...rows].sort((a, b) => {
    if (a.isShared !== b.isShared) return a.isShared ? 1 : -1;
    return a.id - b.id;
  });
}

/**
 * Mengambil seluruh kategori yang bisa diakses user: Kategori Gabungan Keluarga dulu, lalu Kategori Pribadi
 */
export async function getAccessibleCategories(
  userId: number,
  kind: "expense" | "income",
  householdId?: number | null
) {
  const rows = await db
    .select()
    .from(categories)
    .where(
      householdId
        ? and(
            eq(categories.kind, kind),
            eq(categories.isArchived, false),
            or(
              and(eq(categories.householdId, householdId), eq(categories.isShared, true)),
              and(eq(categories.userId, userId), eq(categories.isShared, false))
            )
          )
        : and(
            eq(categories.userId, userId),
            eq(categories.kind, kind),
            eq(categories.isShared, false),
            eq(categories.isArchived, false)
          )
    );

  // Prioritaskan Kategori Gabungan Keluarga di paling atas agar langsung terlihat & cocok duluan
  return [...rows].sort((a, b) => {
    if (a.isShared !== b.isShared) return a.isShared ? -1 : 1;
    return a.id - b.id;
  });
}

/**
 * Mencatat transaksi dari hasil parsing pesan cepat (mendukung backdate, @kas, & kategori gabungan keluarga)
 */
export async function createQuickTransaction(
  userId: number,
  parsed: ParsedTransaction,
  defaultWalletId?: number | null,
  timezone: string = "Asia/Jakarta",
  householdId?: number | null
) {
  const [accessibleWallets, accessibleCategories] = await Promise.all([
    getAccessibleWallets(userId, householdId),
    getAccessibleCategories(userId, parsed.type, householdId),
  ]);

  if (accessibleWallets.length === 0) {
    throw new Error("Kamu belum memiliki dompet aktif. Ketik /start untuk inisialisasi.");
  }

  // 1. Tentukan dompet yang dipakai
  let targetWallet = defaultWalletId
    ? accessibleWallets.find((w) => w.id === defaultWalletId)
    : undefined;

  if (parsed.walletName) {
    const matched = matchWalletByKeyword(accessibleWallets, parsed.walletName);
    if (matched) {
      targetWallet = matched;
    }
  }

  if (!targetWallet) {
    targetWallet = accessibleWallets.find((w) => !w.isShared) || accessibleWallets[0];
  }

  if (!targetWallet) {
    throw new Error("Dompet tidak ditemukan.");
  }

  // 2. Deteksi otomatis kategori (prioritaskan Kategori Gabungan Keluarga: Uang Makan, Uang Kos, dll.)
  let matchedCategory = accessibleCategories.find((cat) => {
    if (!cat.keywords || cat.keywords.length === 0) return false;
    const lowerNote = parsed.note.toLowerCase();
    return cat.keywords.some((kw) => lowerNote.includes(kw.toLowerCase()));
  });

  if (!matchedCategory) {
    matchedCategory =
      accessibleCategories.find((cat) => !cat.isShared && cat.name.toLowerCase().includes("lain")) ||
      accessibleCategories[0];
  }

  // 3. Tentukan apakah transaksi masuk lingkup bersama (Kategori Gabungan ATAU memakai Kas Keluarga)
  const isShared = Boolean(
    householdId && (targetWallet.isShared || matchedCategory?.isShared)
  );

  // 4. Tentukan waktu transaksi (hari ini atau backdate)
  let occurredAt = new Date();
  let effectiveDate = getTodayDate(timezone);
  let isBackdated = false;

  if (parsed.customDate) {
    effectiveDate = parsed.customDate;
    occurredAt = resolveDateToTimestamp(parsed.customDate, timezone);
    isBackdated = effectiveDate !== getTodayDate(timezone);
  } else if (parsed.dateOffsetDays !== undefined && parsed.dateOffsetDays !== 0) {
    effectiveDate = getRelativeDate(parsed.dateOffsetDays, timezone);
    occurredAt = resolveDateToTimestamp(effectiveDate, timezone);
    isBackdated = true;
  }

  // 5. Simpan ke database
  const [created] = await db
    .insert(transactions)
    .values({
      userId,
      householdId: isShared ? householdId! : null,
      isShared,
      walletId: targetWallet.id,
      categoryId: matchedCategory?.id ?? null,
      type: parsed.type,
      amount: parsed.amount,
      note: parsed.note,
      occurredAt,
      source: "chat",
    })
    .returning();

  if (!created) {
    throw new Error("Gagal menyimpan transaksi ke database.");
  }

  return {
    transaction: created,
    walletName: targetWallet.name,
    isSharedWallet: targetWallet.isShared,
    categoryName: matchedCategory ? `${matchedCategory.emoji} ${matchedCategory.name}` : "📁 Umum",
    isSharedCategory: Boolean(matchedCategory?.isShared),
    isShared,
    effectiveDate,
    isBackdated,
  };
}

/**
 * Mendapatkan daftar saldo 4 dompet pribadi user + saldo Kas Keluarga (jika tergabung) dalam 2 query paralel
 */
export async function getUserBalances(userId: number, householdId?: number | null) {
  const allWallets = await getAccessibleWallets(userId, householdId);
  const sharedWallet = allWallets.find((w) => w.isShared) || null;
  const personalWallets = allWallets.filter((w) => !w.isShared);

  // Agregasi seluruh transaksi milik user + seluruh transaksi anggota lain yang menyentuh Kas Keluarga
  const txFilter = sharedWallet
    ? and(
        isNull(transactions.deletedAt),
        or(
          eq(transactions.userId, userId),
          eq(transactions.walletId, sharedWallet.id),
          eq(transactions.toWalletId, sharedWallet.id)
        )
      )
    : and(eq(transactions.userId, userId), isNull(transactions.deletedAt));

  const txSums = await db
    .select({
      walletId: transactions.walletId,
      toWalletId: transactions.toWalletId,
      type: transactions.type,
      total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)`,
    })
    .from(transactions)
    .where(txFilter)
    .groupBy(transactions.walletId, transactions.toWalletId, transactions.type);

  const deltaMap = new Map<number, number>();
  for (const row of txSums) {
    const amt = Number(row.total || 0);
    if (row.type === "income") {
      deltaMap.set(row.walletId, (deltaMap.get(row.walletId) || 0) + amt);
    } else if (row.type === "expense") {
      deltaMap.set(row.walletId, (deltaMap.get(row.walletId) || 0) - amt);
    } else if (row.type === "adjustment") {
      deltaMap.set(row.walletId, (deltaMap.get(row.walletId) || 0) + amt);
    } else if (row.type === "transfer") {
      deltaMap.set(row.walletId, (deltaMap.get(row.walletId) || 0) - amt);
      if (row.toWalletId) {
        deltaMap.set(row.toWalletId, (deltaMap.get(row.toWalletId) || 0) + amt);
      }
    }
  }

  let grandTotal = 0;
  const balances = personalWallets.map((w) => {
    const currentBalance = w.initialBalance + (deltaMap.get(w.id) || 0);
    grandTotal += currentBalance;
    return {
      id: w.id,
      name: w.name,
      emoji: w.emoji,
      type: w.type,
      isShared: false,
      balance: currentBalance,
    };
  });

  const sharedBalance = sharedWallet
    ? {
        id: sharedWallet.id,
        name: sharedWallet.name,
        emoji: sharedWallet.emoji,
        type: sharedWallet.type,
        isShared: true,
        balance: sharedWallet.initialBalance + (deltaMap.get(sharedWallet.id) || 0),
      }
    : null;

  return {
    wallets: balances,
    grandTotal,
    sharedWallet: sharedBalance,
  };
}

/**
 * Menyesuaikan saldo dompet (pribadi maupun Kas Keluarga) agar sama persis dengan saldo riil
 */
export async function adjustWalletBalance(
  userId: number,
  walletId: number,
  targetBalance: number,
  householdId?: number | null
) {
  const { wallets: userBalances, sharedWallet } = await getUserBalances(userId, householdId);
  const allItems = sharedWallet ? [...userBalances, sharedWallet] : userBalances;
  const targetWallet = allItems.find((w) => w.id === walletId);

  if (!targetWallet) {
    throw new Error("Dompet tidak ditemukan.");
  }

  const cleanTarget = Math.round(targetBalance);
  const delta = cleanTarget - targetWallet.balance;

  if (delta === 0) {
    return {
      walletName: targetWallet.name,
      isShared: targetWallet.isShared,
      previousBalance: targetWallet.balance,
      newBalance: cleanTarget,
      delta: 0,
      transaction: null,
    };
  }

  const [created] = await db
    .insert(transactions)
    .values({
      userId,
      householdId: targetWallet.isShared && householdId ? householdId : null,
      isShared: targetWallet.isShared,
      walletId: targetWallet.id,
      type: "adjustment",
      amount: delta,
      note: `Penyesuaian saldo ${targetWallet.name}`,
      source: "adjustment",
    })
    .returning();

  return {
    walletName: targetWallet.name,
    isShared: targetWallet.isShared,
    previousBalance: targetWallet.balance,
    newBalance: cleanTarget,
    delta,
    transaction: created || null,
  };
}

/**
 * Setor / patungan dari dompet pribadi ke dompet bersama Kas Keluarga
 */
export async function contributeToFamilyFund(
  userId: number,
  householdId: number,
  fromWalletId: number,
  amount: number,
  note?: string
) {
  const allWallets = await getAccessibleWallets(userId, householdId);
  const fromWallet = allWallets.find((w) => w.id === fromWalletId && !w.isShared);
  const kasWallet = allWallets.find((w) => w.isShared);

  if (!fromWallet) {
    throw new Error("Dompet sumber pribadi tidak ditemukan.");
  }
  if (!kasWallet) {
    throw new Error("Kas Keluarga belum tersedia.");
  }

  const cleanAmount = Math.round(amount);
  const [tx] = await db
    .insert(transactions)
    .values({
      userId,
      householdId,
      isShared: true,
      walletId: fromWallet.id,
      toWalletId: kasWallet.id,
      type: "transfer",
      amount: cleanAmount,
      note: note || `Setor ke ${kasWallet.name} dari ${fromWallet.name}`,
      source: "transfer",
    })
    .returning();

  return {
    transaction: tx || null,
    fromName: fromWallet.name,
    toName: kasWallet.name,
    amount: cleanAmount,
  };
}

/**
 * Menghitung total pengeluaran gabungan keluarga untuk hari ini (dipakai di Rekap Malam)
 */
export async function getFamilyTodaySharedExpense(
  householdId: number,
  timezone: string = "Asia/Jakarta"
): Promise<number> {
  const today = getTodayDate(timezone);
  const [res] = await db
    .select({ total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)` })
    .from(transactions)
    .where(
      and(
        eq(transactions.householdId, householdId),
        eq(transactions.isShared, true),
        eq(transactions.type, "expense"),
        sql`DATE(${transactions.occurredAt} AT TIME ZONE ${timezone}) = ${today}::date`,
        isNull(transactions.deletedAt)
      )
    );
  return Number(res?.total || 0);
}

/**
 * Ringkasan transaksi dan status absen untuk hari ini (2 query paralel)
 */
export async function getTodaySummary(userId: number, timezone: string = "Asia/Jakarta") {
  const today = getTodayDate(timezone);

  const [todayTransactions, attendanceRows] = await Promise.all([
    db
      .select({
        id: transactions.id,
        type: transactions.type,
        amount: transactions.amount,
        note: transactions.note,
        isShared: transactions.isShared,
        walletName: wallets.name,
        categoryEmoji: categories.emoji,
      })
      .from(transactions)
      .innerJoin(wallets, eq(transactions.walletId, wallets.id))
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .where(
        and(
          eq(transactions.userId, userId),
          sql`DATE(${transactions.occurredAt} AT TIME ZONE ${timezone}) = ${today}::date`,
          isNull(transactions.deletedAt)
        )
      )
      .orderBy(desc(transactions.occurredAt), desc(transactions.id)),
    db
      .select()
      .from(attendances)
      .where(and(eq(attendances.userId, userId), eq(attendances.workDate, today)))
      .limit(1),
  ]);

  let totalExpense = 0;
  let totalIncome = 0;

  for (const t of todayTransactions) {
    if (t.type === "expense") totalExpense += t.amount;
    else if (t.type === "income") totalIncome += t.amount;
  }

  const visibleTransactions = todayTransactions.filter(
    (t) => t.type === "expense" || t.type === "income" || t.type === "transfer"
  );

  return {
    today,
    totalExpense,
    totalIncome,
    transactions: visibleTransactions,
    attendanceStatus: attendanceRows[0]?.status || "belum absen",
  };
}

/**
 * Mengambil riwayat transaksi terbaru milik user untuk fitur kelola / hapus transaksi
 */
export async function getRecentTransactions(
  userId: number,
  limitCount: number = 8,
  timezone: string = "Asia/Jakarta",
  householdId?: number | null
) {
  const [rows, allWallets] = await Promise.all([
    db
      .select({
        id: transactions.id,
        type: transactions.type,
        amount: transactions.amount,
        note: transactions.note,
        isShared: transactions.isShared,
        walletId: transactions.walletId,
        toWalletId: transactions.toWalletId,
        walletName: wallets.name,
        categoryName: categories.name,
        categoryEmoji: categories.emoji,
        dateStr: sql<string>`TO_CHAR(${transactions.occurredAt} AT TIME ZONE ${timezone}, 'DD/MM HH24:MI')`,
      })
      .from(transactions)
      .innerJoin(wallets, eq(transactions.walletId, wallets.id))
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt)))
      .orderBy(desc(transactions.occurredAt), desc(transactions.id))
      .limit(limitCount),
    getAccessibleWallets(userId, householdId),
  ]);

  const walletMap = new Map(allWallets.map((w) => [w.id, w.name]));

  return rows.map((r) => ({
    ...r,
    toWalletName: r.toWalletId ? walletMap.get(r.toWalletId) || "Dompet" : undefined,
  }));
}

/**
 * Mengubah kategori pada transaksi tertentu (otomatis memperbarui flag isShared jika pindah ke/dari kategori gabungan)
 */
export async function updateTransactionCategory(
  transactionId: number,
  userId: number,
  categoryId: number,
  householdId?: number | null
) {
  const [catRows, txRows] = await Promise.all([
    db.select().from(categories).where(eq(categories.id, categoryId)).limit(1),
    db
      .select({ walletId: transactions.walletId })
      .from(transactions)
      .where(and(eq(transactions.id, transactionId), eq(transactions.userId, userId)))
      .limit(1),
  ]);

  const cat = catRows[0];
  let walletIsShared = false;
  if (txRows[0]) {
    const [w] = await db
      .select({ isShared: wallets.isShared })
      .from(wallets)
      .where(eq(wallets.id, txRows[0].walletId))
      .limit(1);
    walletIsShared = Boolean(w?.isShared);
  }

  const nextShared = Boolean(householdId && (cat?.isShared || walletIsShared));

  const [updated] = await db
    .update(transactions)
    .set({
      categoryId,
      isShared: nextShared,
      householdId: nextShared ? householdId! : null,
    })
    .where(
      and(
        eq(transactions.id, transactionId),
        eq(transactions.userId, userId),
        isNull(transactions.deletedAt)
      )
    )
    .returning();

  return updated;
}

/**
 * Mengubah dompet pada transaksi tertentu (otomatis memperbarui isShared jika pindah ke/dari Kas Keluarga)
 */
export async function updateTransactionWallet(
  transactionId: number,
  userId: number,
  walletId: number,
  householdId?: number | null
) {
  const [walletRows, txRows] = await Promise.all([
    db.select().from(wallets).where(eq(wallets.id, walletId)).limit(1),
    db
      .select({ categoryId: transactions.categoryId })
      .from(transactions)
      .where(and(eq(transactions.id, transactionId), eq(transactions.userId, userId)))
      .limit(1),
  ]);

  const w = walletRows[0];
  let catIsShared = false;
  if (txRows[0]?.categoryId) {
    const [c] = await db
      .select({ isShared: categories.isShared })
      .from(categories)
      .where(eq(categories.id, txRows[0].categoryId))
      .limit(1);
    catIsShared = Boolean(c?.isShared);
  }

  const nextShared = Boolean(householdId && (w?.isShared || catIsShared));

  const [updated] = await db
    .update(transactions)
    .set({
      walletId,
      isShared: nextShared,
      householdId: nextShared ? householdId! : null,
    })
    .where(
      and(
        eq(transactions.id, transactionId),
        eq(transactions.userId, userId),
        isNull(transactions.deletedAt)
      )
    )
    .returning();

  return { updated, wallet: w };
}

/**
 * Soft delete transaksi (Undo)
 */
export async function deleteTransaction(transactionId: number, userId: number) {
  const [deleted] = await db
    .update(transactions)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(transactions.id, transactionId),
        eq(transactions.userId, userId),
        isNull(transactions.deletedAt)
      )
    )
    .returning();

  if (deleted && deleted.source === "attendance" && deleted.note) {
    const dateMatch = deleted.note.match(/\((\d{4}-\d{2}-\d{2})\)/);
    if (dateMatch && dateMatch[1]) {
      await db
        .update(attendances)
        .set({ transportCost: null })
        .where(and(eq(attendances.userId, userId), eq(attendances.workDate, dateMatch[1])));
    }
  }

  return deleted;
}

/**
 * Transfer saldo antar dompet (mendukung dompet pribadi & Kas Keluarga)
 */
export async function transferFunds(
  userId: number,
  fromWalletName: string,
  toWalletName: string,
  amount: number,
  note?: string,
  householdId?: number | null
) {
  const allWallets = await getAccessibleWallets(userId, householdId);

  const fromWallet = matchWalletByKeyword(allWallets, fromWalletName);
  const toWallet = matchWalletByKeyword(allWallets, toWalletName);

  if (!fromWallet) {
    throw new Error(`Dompet sumber "${fromWalletName}" tidak ditemukan.`);
  }
  if (!toWallet) {
    throw new Error(`Dompet tujuan "${toWalletName}" tidak ditemukan.`);
  }
  if (fromWallet.id === toWallet.id) {
    throw new Error("Dompet asal dan tujuan tidak boleh sama.");
  }

  const touchesShared = Boolean(householdId && (fromWallet.isShared || toWallet.isShared));

  const [tx] = await db
    .insert(transactions)
    .values({
      userId,
      householdId: touchesShared ? householdId! : null,
      isShared: touchesShared,
      walletId: fromWallet.id,
      toWalletId: toWallet.id,
      type: "transfer",
      amount,
      note: note || `Transfer ${fromWallet.name} -> ${toWallet.name}`,
      source: "transfer",
    })
    .returning();

  return {
    transaction: tx,
    fromName: fromWallet.name,
    toName: toWallet.name,
    amount,
    isShared: touchesShared,
  };
}

/**
 * Laporan pengeluaran per kategori untuk periode bulan tertentu (YYYY-MM)
 */
export async function getMonthlyCategoryReport(
  userId: number,
  periodMonth: string,
  timezone: string = "Asia/Jakarta"
) {
  const txList = await db
    .select({
      id: transactions.id,
      type: transactions.type,
      amount: transactions.amount,
      note: transactions.note,
      isShared: transactions.isShared,
      categoryName: categories.name,
      categoryEmoji: categories.emoji,
      occurredAt: transactions.occurredAt,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .where(
      and(
        eq(transactions.userId, userId),
        sql`TO_CHAR(${transactions.occurredAt} AT TIME ZONE ${timezone}, 'YYYY-MM') = ${periodMonth}`,
        isNull(transactions.deletedAt)
      )
    );

  let totalExpense = 0;
  let totalIncome = 0;
  let regularTxCount = 0;
  const categoryMap: Record<string, { emoji: string; amount: number; count: number }> = {};

  for (const t of txList) {
    if (t.type === "expense") {
      regularTxCount++;
      totalExpense += t.amount;
      const catKey = t.categoryName || "Lainnya";
      const catEmoji = t.categoryEmoji || "📁";

      if (!categoryMap[catKey]) {
        categoryMap[catKey] = { emoji: catEmoji, amount: 0, count: 0 };
      }
      categoryMap[catKey].amount += t.amount;
      categoryMap[catKey].count += 1;
    } else if (t.type === "income") {
      regularTxCount++;
      totalIncome += t.amount;
    }
  }

  const sortedCategories = Object.entries(categoryMap)
    .map(([name, data]) => ({
      name,
      emoji: data.emoji,
      amount: data.amount,
      count: data.count,
      percentage: totalExpense > 0 ? Math.round((data.amount / totalExpense) * 100) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  return {
    periodMonth,
    totalExpense,
    totalIncome,
    netSavings: totalIncome - totalExpense,
    categories: sortedCategories,
    transactionCount: regularTxCount,
  };
}

/**
 * Menghasilkan data transaksi dalam format teks CSV (UTF-8 BOM ramah Microsoft Excel)
 */
export async function generateTransactionsCsv(
  userId: number,
  periodMonth?: string,
  timezone: string = "Asia/Jakarta",
  householdId?: number | null
): Promise<string> {
  const whereConditions = [
    eq(transactions.userId, userId),
    isNull(transactions.deletedAt),
  ];

  if (periodMonth) {
    whereConditions.push(
      sql`TO_CHAR(${transactions.occurredAt} AT TIME ZONE ${timezone}, 'YYYY-MM') = ${periodMonth}`
    );
  }

  const [txList, allWallets] = await Promise.all([
    db
      .select({
        id: transactions.id,
        date: sql<string>`TO_CHAR(${transactions.occurredAt} AT TIME ZONE ${timezone}, 'YYYY-MM-DD HH24:MI:SS')`,
        type: transactions.type,
        amount: transactions.amount,
        note: transactions.note,
        isShared: transactions.isShared,
        walletName: wallets.name,
        toWalletId: transactions.toWalletId,
        categoryName: categories.name,
      })
      .from(transactions)
      .innerJoin(wallets, eq(transactions.walletId, wallets.id))
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .where(and(...whereConditions))
      .orderBy(sql`${transactions.occurredAt} DESC`),
    getAccessibleWallets(userId, householdId),
  ]);

  const walletMap = new Map(allWallets.map((w) => [w.id, w.name]));

  let csv = "\uFEFFID,Tanggal,Lingkup,Tipe,Nominal,Catatan,Kategori,Dompet,Dompet Tujuan\n";

  for (const t of txList) {
    const cleanNote = (t.note || "").replace(/"/g, '""');
    const cleanCat = (t.categoryName || "").replace(/"/g, '""');
    const cleanWallet = (t.walletName || "").replace(/"/g, '""');
    const cleanToWallet = t.toWalletId
      ? (walletMap.get(t.toWalletId) || "").replace(/"/g, '""')
      : "";
    const scope = t.isShared ? "Keluarga" : "Pribadi";
    csv += `${t.id},"${t.date}","${scope}","${t.type}",${t.amount},"${cleanNote}","${cleanCat}","${cleanWallet}","${cleanToWallet}"\n`;
  }

  return csv;
}
