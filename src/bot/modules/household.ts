import { eq, and, isNull, sql, or, inArray } from "drizzle-orm";
import crypto from "node:crypto";
import { db } from "../../db/index.js";
import {
  households,
  users,
  wallets,
  categories,
  transactions,
  savingGoals,
} from "../../db/schema.js";
import { getOrCreateUser } from "./user.js";
import { getAttendanceMonthSummary } from "./attendance.js";
import { calculateSalaryEstimation } from "./salary.js";
import { getFamilyRoleLabel, getFamilyRoleShort } from "../../lib/format.js";

function randomInviteCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    code += chars[(bytes[i] ?? 0) % chars.length];
  }
  return code;
}

export async function getHouseholdById(householdId: number) {
  const [hh] = await db
    .select()
    .from(households)
    .where(eq(households.id, householdId))
    .limit(1);
  return hh || null;
}

export async function getSharedFamilyWallet(householdId: number) {
  const [w] = await db
    .select()
    .from(wallets)
    .where(
      and(
        eq(wallets.householdId, householdId),
        eq(wallets.isShared, true),
        eq(wallets.isArchived, false)
      )
    )
    .limit(1);
  return w || null;
}

export async function getHouseholdMembers(householdId: number) {
  return db
    .select()
    .from(users)
    .where(eq(users.householdId, householdId));
}

export async function getPartnerUser(householdId: number, currentUserId: number) {
  const members = await getHouseholdMembers(householdId);
  return members.find((m) => m.id !== currentUserId) || null;
}

/**
 * Mencari keluarga dengan kode undangan yang masih aktif (belum kedaluwarsa).
 * Dipakai juga oleh middleware whitelist agar pasangan yang memakai link undangan otomatis lolos.
 */
export async function findValidHouseholdByInviteCode(rawCode: string) {
  const cleanCode = rawCode.trim().toUpperCase().replace(/^JOIN_/, "");
  if (!cleanCode) return null;

  const [hh] = await db
    .select()
    .from(households)
    .where(eq(households.inviteCode, cleanCode))
    .limit(1);

  if (!hh) return null;
  if (hh.inviteExpiresAt && hh.inviteExpiresAt.getTime() < Date.now()) {
    return null;
  }
  return hh;
}

/**
 * Membuat keluarga baru bagi user + seed 1 dompet bersama 'Kas Keluarga'
 * dan 2 kategori gabungan bawaan: 'Uang Makan' & 'Uang Kos'.
 */
export async function createHouseholdForUser(
  userId: number,
  role: "suami" | "istri" = "suami",
  householdName: string = "Keluarga Kami"
) {
  const inviteCode = randomInviteCode();
  const inviteExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // Berlaku 24 jam

  const [hh] = await db
    .insert(households)
    .values({
      name: householdName,
      inviteCode,
      inviteExpiresAt,
      createdByUserId: userId,
    })
    .returning();

  if (!hh) {
    throw new Error("Gagal membuat data keluarga.");
  }

  // Hubungkan user pembuat ke keluarga + buat Kas Keluarga + seed 2 kategori gabungan bawaan secara paralel
  await Promise.all([
    db
      .update(users)
      .set({ householdId: hh.id, familyRole: role, updatedAt: new Date() })
      .where(eq(users.id, userId)),
    db.insert(wallets).values({
      userId,
      householdId: hh.id,
      isShared: true,
      name: "Kas Keluarga",
      type: "shared",
      initialBalance: 0,
    }),
    db.insert(categories).values([
      {
        userId,
        householdId: hh.id,
        isShared: true,
        name: "Uang Makan",
        emoji: "🍽️",
        kind: "expense",
        keywords: [
          "makan",
          "uang makan",
          "sarapan",
          "siang",
          "malam",
          "lauk",
          "sayur",
          "beras",
          "galon",
          "warteg",
          "warung",
          "bakso",
          "mie",
          "nasi",
          "masak",
          "dapur",
          "ayam",
        ],
      },
      {
        userId,
        householdId: hh.id,
        isShared: true,
        name: "Uang Kos",
        emoji: "🏠",
        kind: "expense",
        keywords: [
          "kos",
          "kost",
          "uang kos",
          "sewa",
          "kontrakan",
          "listrik",
          "token",
          "air",
          "pdam",
          "wifi",
          "iuran",
          "kebersihan",
        ],
      },
    ]),
  ]);

  return hh;
}

/**
 * Memperbarui kode undangan keluarga (berlaku 24 jam ke depan)
 */
export async function refreshHouseholdInviteCode(householdId: number) {
  const inviteCode = randomInviteCode();
  const inviteExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  const [updated] = await db
    .update(households)
    .set({ inviteCode, inviteExpiresAt })
    .where(eq(households.id, householdId))
    .returning();

  return updated || null;
}

/**
 * Menggabungkan pasangan (Suami/Istri) ke keluarga lewat kode undangan 1x pakai
 */
export async function joinHouseholdByCode(
  telegramUser: { id: number; first_name: string; username?: string },
  rawCode: string
) {
  const hh = await findValidHouseholdByInviteCode(rawCode);
  if (!hh) {
    throw new Error("Kode undangan tidak valid atau sudah kedaluwarsa (lebih dari 24 jam).");
  }

  const members = await getHouseholdMembers(hh.id);
  const existingSelf = members.find((m) => m.telegramId === telegramUser.id);
  if (existingSelf) {
    return {
      household: hh,
      user: existingSelf,
      partner: members.find((m) => m.id !== existingSelf.id) || null,
      alreadyMember: true,
    };
  }

  if (members.length >= 2) {
    throw new Error("Keluarga ini sudah beranggotakan 2 orang (Suami & Istri).");
  }

  // Buat atau ambil akun pasangan (otomatis seed 4 dompet pribadi: Tunai, Bank, E-Wallet, Lain-lain)
  const joiningUser = await getOrCreateUser(telegramUser);

  const creator = members[0];
  const assignedRole: "suami" | "istri" =
    creator?.familyRole === "suami"
      ? "istri"
      : creator?.familyRole === "istri"
      ? "suami"
      : "istri";

  const [updatedUser] = await db
    .update(users)
    .set({
      householdId: hh.id,
      familyRole: assignedRole,
      updatedAt: new Date(),
    })
    .where(eq(users.id, joiningUser.id))
    .returning();

  // Hanguskan kode undangan setelah berhasil dipakai pasangan
  await db
    .update(households)
    .set({ inviteCode: null, inviteExpiresAt: null })
    .where(eq(households.id, hh.id));

  return {
    household: hh,
    user: updatedUser || { ...joiningUser, householdId: hh.id, familyRole: assignedRole },
    partner: creator || null,
    alreadyMember: false,
  };
}

/**
 * Menambahkan kategori gabungan keluarga baru (langsung muncul untuk Suami & Istri)
 */
export async function createSharedCategory(
  householdId: number,
  creatorUserId: number,
  kind: "expense" | "income",
  emoji: string,
  name: string
) {
  const cleanName = name.trim();
  const [created] = await db
    .insert(categories)
    .values({
      userId: creatorUserId,
      householdId,
      isShared: true,
      kind,
      emoji: emoji.trim() || "🏷️",
      name: cleanName,
      keywords: [cleanName.toLowerCase()],
    })
    .returning();

  return created;
}

/**
 * Menghitung saldo dompet bersama (Kas Keluarga) dari seluruh anggota keluarga
 */
export async function getSharedWalletBalance(sharedWalletId: number, initialBalance: number = 0) {
  const rows = await db
    .select({
      walletId: transactions.walletId,
      toWalletId: transactions.toWalletId,
      type: transactions.type,
      total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)`,
    })
    .from(transactions)
    .where(
      and(
        or(
          eq(transactions.walletId, sharedWalletId),
          eq(transactions.toWalletId, sharedWalletId)
        ),
        isNull(transactions.deletedAt)
      )
    )
    .groupBy(transactions.walletId, transactions.toWalletId, transactions.type);

  let delta = 0;
  for (const r of rows) {
    const amt = Number(r.total || 0);
    if (r.type === "income" && r.walletId === sharedWalletId) delta += amt;
    else if (r.type === "expense" && r.walletId === sharedWalletId) delta -= amt;
    else if (r.type === "adjustment" && r.walletId === sharedWalletId) delta += amt;
    else if (r.type === "transfer") {
      if (r.walletId === sharedWalletId) delta -= amt;
      if (r.toWalletId === sharedWalletId) delta += amt;
    }
  }

  return initialBalance + delta;
}

/**
 * Ringkasan Transparan Keluarga (Suami + Istri):
 * - Saldo Kas Keluarga & total setoran bulan ini
 * - Total & breakdown pengeluaran Kategori Gabungan (Uang Makan, Uang Kos, + custom)
 * - Ringkasan pribadi masing-masing (Saldo pribadi, keluar/masuk pribadi, hari hadir kerja, estimasi gaji)
 * - Ringkasan Tabungan Bersama Keluarga
 */
export async function getHouseholdOverview(
  householdId: number,
  periodMonth: string,
  timezone: string = "Asia/Jakarta"
) {
  const [hh, members, sharedWallet, sharedCats, sharedGoalsList] = await Promise.all([
    getHouseholdById(householdId),
    getHouseholdMembers(householdId),
    getSharedFamilyWallet(householdId),
    db
      .select()
      .from(categories)
      .where(
        and(
          eq(categories.householdId, householdId),
          eq(categories.isShared, true),
          eq(categories.isArchived, false)
        )
      ),
    db
      .select()
      .from(savingGoals)
      .where(
        and(
          eq(savingGoals.householdId, householdId),
          eq(savingGoals.isShared, true),
          eq(savingGoals.isArchived, false)
        )
      ),
  ]);

  const memberIds = members.map((m) => m.id);
  const memberMap = new Map(members.map((m) => [m.id, m]));
  const sharedCatIds = new Set(sharedCats.map((c) => c.id));

  // Ambil saldo Kas Keluarga + semua transaksi bulan ini milik seluruh anggota keluarga secara paralel
  const [kasBalance, monthTxList, allPersonalWallets, allPersonalTxSums, memberStats] =
    await Promise.all([
      sharedWallet
        ? getSharedWalletBalance(sharedWallet.id, sharedWallet.initialBalance)
        : Promise.resolve(0),
      memberIds.length > 0
        ? db
            .select({
              id: transactions.id,
              userId: transactions.userId,
              walletId: transactions.walletId,
              toWalletId: transactions.toWalletId,
              categoryId: transactions.categoryId,
              type: transactions.type,
              amount: transactions.amount,
              isShared: transactions.isShared,
            })
            .from(transactions)
            .where(
              and(
                inArray(transactions.userId, memberIds),
                sql`TO_CHAR(${transactions.occurredAt} AT TIME ZONE ${timezone}, 'YYYY-MM') = ${periodMonth}`,
                isNull(transactions.deletedAt)
              )
            )
        : Promise.resolve([]),
      memberIds.length > 0
        ? db
            .select()
            .from(wallets)
            .where(
              and(
                inArray(wallets.userId, memberIds),
                eq(wallets.isShared, false),
                eq(wallets.isArchived, false)
              )
            )
        : Promise.resolve([]),
      memberIds.length > 0
        ? db
            .select({
              userId: transactions.userId,
              walletId: transactions.walletId,
              toWalletId: transactions.toWalletId,
              type: transactions.type,
              total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)`,
            })
            .from(transactions)
            .where(
              and(
                inArray(transactions.userId, memberIds),
                isNull(transactions.deletedAt)
              )
            )
            .groupBy(
              transactions.userId,
              transactions.walletId,
              transactions.toWalletId,
              transactions.type
            )
        : Promise.resolve([]),
      Promise.all(
        members.map(async (m) => {
          const [att, sal] = await Promise.all([
            getAttendanceMonthSummary(m.id, periodMonth),
            calculateSalaryEstimation(m.id, periodMonth, timezone),
          ]);
          return { userId: m.id, daysWorked: att.berangkat, estimatedSalary: sal.netEstimatedSalary };
        })
      ),
    ]);

  // 1. Hitung total saldo pribadi per anggota
  const personalWalletIdsByUser = new Map<number, Set<number>>();
  const personalBalanceByUser = new Map<number, number>();
  for (const w of allPersonalWallets) {
    if (!personalWalletIdsByUser.has(w.userId)) {
      personalWalletIdsByUser.set(w.userId, new Set());
    }
    personalWalletIdsByUser.get(w.userId)!.add(w.id);
    personalBalanceByUser.set(
      w.userId,
      (personalBalanceByUser.get(w.userId) || 0) + w.initialBalance
    );
  }

  for (const row of allPersonalTxSums) {
    const amt = Number(row.total || 0);
    // Cek pemilik dompet asal & tujuan
    for (const [uid, wSet] of personalWalletIdsByUser.entries()) {
      let cur = personalBalanceByUser.get(uid) || 0;
      if (row.type === "income" && wSet.has(row.walletId)) cur += amt;
      else if (row.type === "expense" && wSet.has(row.walletId)) cur -= amt;
      else if (row.type === "adjustment" && wSet.has(row.walletId)) cur += amt;
      else if (row.type === "transfer") {
        if (wSet.has(row.walletId)) cur -= amt;
        if (row.toWalletId && wSet.has(row.toWalletId)) cur += amt;
      }
      personalBalanceByUser.set(uid, cur);
    }
  }

  // 2. Hitung setoran ke Kas Keluarga bulan ini, pengeluaran kategori gabungan, dan keluar/masuk pribadi
  const kasContribByUser = new Map<number, number>();
  const personalExpenseByUser = new Map<number, number>();
  const personalIncomeByUser = new Map<number, number>();

  interface CatAgg {
    categoryId: number;
    emoji: string;
    name: string;
    total: number;
    fromKas: number;
    byUser: Map<number, number>;
  }
  const sharedCatAggMap = new Map<number, CatAgg>();
  for (const c of sharedCats) {
    sharedCatAggMap.set(c.id, {
      categoryId: c.id,
      emoji: c.emoji,
      name: c.name,
      total: 0,
      fromKas: 0,
      byUser: new Map(),
    });
  }

  let sharedExpensesTotal = 0;

  for (const tx of monthTxList) {
    // Setoran ke Kas Keluarga (transfer ke sharedWallet atau income salary_split langsung ke sharedWallet)
    if (sharedWallet) {
      if (tx.type === "transfer" && tx.toWalletId === sharedWallet.id) {
        kasContribByUser.set(tx.userId, (kasContribByUser.get(tx.userId) || 0) + tx.amount);
      } else if (tx.type === "income" && tx.walletId === sharedWallet.id) {
        kasContribByUser.set(tx.userId, (kasContribByUser.get(tx.userId) || 0) + tx.amount);
      }
    }

    const isSharedCatTx = tx.categoryId !== null && sharedCatIds.has(tx.categoryId);
    const isFromKas = sharedWallet !== null && tx.walletId === sharedWallet.id;

    if (tx.type === "expense") {
      if (isSharedCatTx || isFromKas || tx.isShared) {
        sharedExpensesTotal += tx.amount;
        const catId = tx.categoryId ?? 0;
        let agg = sharedCatAggMap.get(catId);
        if (!agg) {
          agg = {
            categoryId: catId,
            emoji: "🏠",
            name: "Pengeluaran Kas Lainnya",
            total: 0,
            fromKas: 0,
            byUser: new Map(),
          };
          sharedCatAggMap.set(catId, agg);
        }
        agg.total += tx.amount;
        if (isFromKas) {
          agg.fromKas += tx.amount;
        } else {
          agg.byUser.set(tx.userId, (agg.byUser.get(tx.userId) || 0) + tx.amount);
        }
      } else {
        personalExpenseByUser.set(
          tx.userId,
          (personalExpenseByUser.get(tx.userId) || 0) + tx.amount
        );
      }
    } else if (tx.type === "income") {
      personalIncomeByUser.set(
        tx.userId,
        (personalIncomeByUser.get(tx.userId) || 0) + tx.amount
      );
    }
  }

  const sharedCategoriesBreakdown = Array.from(sharedCatAggMap.values())
    .map((agg) => ({
      categoryId: agg.categoryId,
      emoji: agg.emoji,
      name: agg.name,
      total: agg.total,
      fromKas: agg.fromKas,
      byMembers: Array.from(agg.byUser.entries()).map(([uid, amount]) => {
        const m = memberMap.get(uid);
        return {
          userId: uid,
          roleShort: getFamilyRoleShort(m?.familyRole, m?.firstName),
          amount,
        };
      }),
    }))
    .sort((a, b) => b.total - a.total);

  const statsMap = new Map(memberStats.map((s) => [s.userId, s]));

  // Urutkan agar Suami dulu lalu Istri
  const sortedMembers = [...members].sort((a, b) => {
    if (a.familyRole === "suami" && b.familyRole !== "suami") return -1;
    if (b.familyRole === "suami" && a.familyRole !== "suami") return 1;
    return a.id - b.id;
  });

  const membersSummary = sortedMembers.map((m) => {
    const st = statsMap.get(m.id);
    return {
      userId: m.id,
      firstName: m.firstName,
      role: m.familyRole,
      roleLabel: getFamilyRoleLabel(m.familyRole, m.firstName),
      roleShort: getFamilyRoleShort(m.familyRole, m.firstName),
      personalBalance: personalBalanceByUser.get(m.id) || 0,
      monthlyIncome: personalIncomeByUser.get(m.id) || 0,
      monthlyPersonalExpense: personalExpenseByUser.get(m.id) || 0,
      kasContribution: kasContribByUser.get(m.id) || 0,
      daysWorked: st?.daysWorked || 0,
      estimatedSalary: st?.estimatedSalary || 0,
    };
  });

  const totalSharedGoalCurrent = sharedGoalsList.reduce((s, g) => s + g.currentAmount, 0);
  const totalSharedGoalTarget = sharedGoalsList.reduce((s, g) => s + g.targetAmount, 0);

  return {
    household: hh,
    periodMonth,
    memberCount: members.length,
    sharedWallet: sharedWallet
      ? {
          id: sharedWallet.id,
          name: sharedWallet.name,
          balance: kasBalance,
        }
      : null,
    sharedExpensesTotal,
    sharedCategoriesBreakdown,
    membersSummary,
    sharedGoalsSummary: {
      count: sharedGoalsList.length,
      totalCurrent: totalSharedGoalCurrent,
      totalTarget: totalSharedGoalTarget,
    },
  };
}
