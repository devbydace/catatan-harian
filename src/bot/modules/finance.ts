import { eq, and, isNull, sql, desc } from "drizzle-orm";
import { db } from "../../db/index.js";
import { transactions, wallets, categories, attendances } from "../../db/schema.js";
import { ParsedTransaction } from "../../lib/money-parser.js";
import {
  getTodayDate,
  getRelativeDate,
  resolveDateToTimestamp,
} from "../../lib/date.js";

/**
 * Mencocokkan nama dompet dari tag/input teks secara fleksibel (fuzzy)
 */
export function matchWalletByKeyword<T extends { id: number; name: string; type: string }>(
  userWallets: T[],
  rawKeyword: string
): T | undefined {
  const tag = rawKeyword.toLowerCase().replace(/[-_ ]/g, "");
  if (!tag) return undefined;

  return userWallets.find((w) => {
    const wName = w.name.toLowerCase().replace(/[-_ ]/g, "");
    if (wName === tag || wName.includes(tag) || tag.includes(wName)) return true;
    if (tag === "jago" && wName.includes("jago")) return true;
    if (["cash", "tunai"].includes(tag) && (w.type === "cash" || wName.includes("tunai"))) {
      return true;
    }
    if (
      ["gopay", "ovo", "dana", "shopee", "shopeepay", "ewallet", "qris", "dompet"].includes(tag) &&
      (w.type === "ewallet" || wName.includes("ewallet"))
    ) {
      return true;
    }
    if (["lain", "lainlain", "other"].includes(tag) && (w.type === "other" || wName.includes("lain"))) {
      return true;
    }
    return false;
  });
}

/**
 * Mencatat transaksi dari hasil parsing pesan cepat (mendukung backdate)
 */
export async function createQuickTransaction(
  userId: number,
  parsed: ParsedTransaction,
  defaultWalletId?: number | null,
  timezone: string = "Asia/Jakarta"
) {
  // Ambil dompet & kategori secara paralel (1 roundtrip paralel ke Neon)
  const [userWallets, userCategories] = await Promise.all([
    db
      .select()
      .from(wallets)
      .where(and(eq(wallets.userId, userId), eq(wallets.isArchived, false))),
    db
      .select()
      .from(categories)
      .where(
        and(
          eq(categories.userId, userId),
          eq(categories.kind, parsed.type),
          eq(categories.isArchived, false)
        )
      ),
  ]);

  if (userWallets.length === 0) {
    throw new Error("Kamu belum memiliki dompet aktif. Ketik /start untuk inisialisasi.");
  }

  // 1. Tentukan dompet yang dipakai
  let targetWallet = defaultWalletId
    ? userWallets.find((w) => w.id === defaultWalletId)
    : undefined;

  if (parsed.walletName) {
    const matched = matchWalletByKeyword(userWallets, parsed.walletName);
    if (matched) {
      targetWallet = matched;
    }
  }

  if (!targetWallet) {
    targetWallet = userWallets[0];
  }

  if (!targetWallet) {
    throw new Error("Dompet tidak ditemukan.");
  }

  // 2. Deteksi otomatis kategori berdasarkan kata kunci di catatan
  let matchedCategory = userCategories.find((cat) => {
    if (!cat.keywords || cat.keywords.length === 0) return false;
    const lowerNote = parsed.note.toLowerCase();
    return cat.keywords.some((kw) => lowerNote.includes(kw.toLowerCase()));
  });

  if (!matchedCategory) {
    matchedCategory =
      userCategories.find((cat) => cat.name.toLowerCase().includes("lain")) ||
      userCategories[0];
  }

  // 3. Tentukan waktu transaksi (hari ini atau backdate)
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

  // 4. Simpan ke database
  const [created] = await db
    .insert(transactions)
    .values({
      userId,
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
    categoryName: matchedCategory ? `${matchedCategory.emoji} ${matchedCategory.name}` : "📁 Umum",
    effectiveDate,
    isBackdated,
  };
}

/**
 * Mendapatkan daftar saldo seluruh dompet milik user (dioptimalkan: 2 query paralel, bebas N+1)
 */
export async function getUserBalances(userId: number) {
  const [userWallets, txSums] = await Promise.all([
    db
      .select()
      .from(wallets)
      .where(and(eq(wallets.userId, userId), eq(wallets.isArchived, false))),
    db
      .select({
        walletId: transactions.walletId,
        toWalletId: transactions.toWalletId,
        type: transactions.type,
        total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)`,
      })
      .from(transactions)
      .where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt)))
      .groupBy(transactions.walletId, transactions.toWalletId, transactions.type),
  ]);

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

  const balances: Array<{
    id: number;
    name: string;
    type: string;
    balance: number;
  }> = [];

  let grandTotal = 0;

  // Urutkan konsisten berdasarkan ID dompet
  const sortedWallets = [...userWallets].sort((a, b) => a.id - b.id);

  for (const w of sortedWallets) {
    const currentBalance = w.initialBalance + (deltaMap.get(w.id) || 0);
    grandTotal += currentBalance;

    balances.push({
      id: w.id,
      name: w.name,
      type: w.type,
      balance: currentBalance,
    });
  }

  return { wallets: balances, grandTotal };
}

/**
 * Menyesuaikan saldo dompet agar sama persis dengan saldo riil saat ini
 * (Mencatat selisih sebagai transaksi tipe 'adjustment' sehingga tidak merusak laporan masuk/keluar)
 */
export async function adjustWalletBalance(
  userId: number,
  walletId: number,
  targetBalance: number
) {
  const { wallets: userBalances } = await getUserBalances(userId);
  const targetWallet = userBalances.find((w) => w.id === walletId);

  if (!targetWallet) {
    throw new Error("Dompet tidak ditemukan.");
  }

  const cleanTarget = Math.round(targetBalance);
  const delta = cleanTarget - targetWallet.balance;

  if (delta === 0) {
    return {
      walletName: targetWallet.name,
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
      walletId: targetWallet.id,
      type: "adjustment",
      amount: delta,
      note: `Penyesuaian saldo ${targetWallet.name}`,
      source: "adjustment",
    })
    .returning();

  return {
    walletName: targetWallet.name,
    previousBalance: targetWallet.balance,
    newBalance: cleanTarget,
    delta,
    transaction: created || null,
  };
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
  timezone: string = "Asia/Jakarta"
) {
  const [rows, allWallets] = await Promise.all([
    db
      .select({
        id: transactions.id,
        type: transactions.type,
        amount: transactions.amount,
        note: transactions.note,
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
    db.select().from(wallets).where(eq(wallets.userId, userId)),
  ]);

  const walletMap = new Map(allWallets.map((w) => [w.id, w.name]));

  return rows.map((r) => ({
    ...r,
    toWalletName: r.toWalletId ? walletMap.get(r.toWalletId) || "Dompet" : undefined,
  }));
}

/**
 * Mengubah kategori pada transaksi tertentu
 */
export async function updateTransactionCategory(
  transactionId: number,
  userId: number,
  categoryId: number
) {
  const [updated] = await db
    .update(transactions)
    .set({ categoryId })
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

  // Jika transaksi yang dihapus adalah ongkos absensi, bersihkan transportCost pada tabel attendances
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
 * Transfer saldo antar dompet (mendukung pencarian nama dompet fuzzy)
 */
export async function transferFunds(
  userId: number,
  fromWalletName: string,
  toWalletName: string,
  amount: number,
  note?: string
) {
  const userWallets = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, userId), eq(wallets.isArchived, false)));

  const fromWallet = matchWalletByKeyword(userWallets, fromWalletName);
  const toWallet = matchWalletByKeyword(userWallets, toWalletName);

  if (!fromWallet) {
    throw new Error(`Dompet sumber "${fromWalletName}" tidak ditemukan.`);
  }
  if (!toWallet) {
    throw new Error(`Dompet tujuan "${toWalletName}" tidak ditemukan.`);
  }
  if (fromWallet.id === toWallet.id) {
    throw new Error("Dompet asal dan tujuan tidak boleh sama.");
  }

  const [tx] = await db
    .insert(transactions)
    .values({
      userId,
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
  timezone: string = "Asia/Jakarta"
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
        walletName: wallets.name,
        toWalletId: transactions.toWalletId,
        categoryName: categories.name,
      })
      .from(transactions)
      .innerJoin(wallets, eq(transactions.walletId, wallets.id))
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .where(and(...whereConditions))
      .orderBy(sql`${transactions.occurredAt} DESC`),
    db.select().from(wallets).where(eq(wallets.userId, userId)),
  ]);

  const walletMap = new Map(allWallets.map((w) => [w.id, w.name]));

  // UTF-8 BOM agar karakter langsung terbaca rapi di Excel Windows
  let csv = "\uFEFFID,Tanggal,Tipe,Nominal,Catatan,Kategori,Dompet,Dompet Tujuan\n";

  for (const t of txList) {
    const cleanNote = (t.note || "").replace(/"/g, '""');
    const cleanCat = (t.categoryName || "").replace(/"/g, '""');
    const cleanWallet = (t.walletName || "").replace(/"/g, '""');
    const cleanToWallet = t.toWalletId
      ? (walletMap.get(t.toWalletId) || "").replace(/"/g, '""')
      : "";
    csv += `${t.id},"${t.date}","${t.type}",${t.amount},"${cleanNote}","${cleanCat}","${cleanWallet}","${cleanToWallet}"\n`;
  }

  return csv;
}
