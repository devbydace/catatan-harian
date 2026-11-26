import { eq, and, between, isNull, like, asc } from "drizzle-orm";
import { db } from "../../db/index.js";
import { attendances, transactions, categories, wallets } from "../../db/schema.js";
import { getMonthRange, resolveDateToTimestamp } from "../../lib/date.js";

/**
 * Mencatat atau memperbarui status kehadiran harian (berangkat / libur / izin / sakit / cuti)
 */
export async function logAttendance(
  userId: number,
  workDate: string,
  status: "berangkat" | "libur" | "izin" | "sakit" | "cuti",
  note?: string
) {
  const existing = await db
    .select()
    .from(attendances)
    .where(and(eq(attendances.userId, userId), eq(attendances.workDate, workDate)))
    .limit(1);

  if (existing.length > 0 && existing[0]) {
    const [updated] = await db
      .update(attendances)
      .set({
        status,
        note: note ?? existing[0].note,
        loggedAt: new Date(),
      })
      .where(eq(attendances.id, existing[0].id))
      .returning();
    return { record: updated, isUpdate: true };
  }

  const [inserted] = await db
    .insert(attendances)
    .values({
      userId,
      workDate,
      status,
      note,
    })
    .returning();

  return { record: inserted, isUpdate: false };
}

/**
 * Rekap absensi bulanan lengkap beserta peta status per tanggal (untuk kalender visual)
 */
export async function getAttendanceMonthSummary(userId: number, periodMonth: string) {
  const { start, end } = getMonthRange(periodMonth);

  const logs = await db
    .select()
    .from(attendances)
    .where(
      and(
        eq(attendances.userId, userId),
        between(attendances.workDate, start, end)
      )
    )
    .orderBy(asc(attendances.workDate));

  const statusByDate: Record<string, string> = {};
  const summary = {
    totalRecorded: logs.length,
    berangkat: 0,
    libur: 0,
    izin: 0,
    sakit: 0,
    cuti: 0,
    totalTransportCost: 0,
    statusByDate,
    logs,
  };

  for (const item of logs) {
    statusByDate[item.workDate] = item.status;
    if (item.status === "berangkat") summary.berangkat++;
    else if (item.status === "libur") summary.libur++;
    else if (item.status === "izin") summary.izin++;
    else if (item.status === "sakit") summary.sakit++;
    else if (item.status === "cuti") summary.cuti++;

    if (item.transportCost) {
      summary.totalTransportCost += item.transportCost;
    }
  }

  return summary;
}

/**
 * Catat ongkos transportasi keberangkatan kerja & cegah duplikasi transaksi di tanggal kerja yang sama
 */
export async function logTransportCost(
  userId: number,
  workDate: string,
  costAmount: number,
  walletId?: number | null,
  timezone: string = "Asia/Jakarta"
) {
  const expectedNote = `Ongkos berangkat kerja (${workDate})`;

  const [, transportCats, userWallets, existingTxRows] = await Promise.all([
    db
      .update(attendances)
      .set({ transportCost: costAmount })
      .where(and(eq(attendances.userId, userId), eq(attendances.workDate, workDate))),
    db
      .select()
      .from(categories)
      .where(
        and(
          eq(categories.userId, userId),
          eq(categories.kind, "expense"),
          eq(categories.name, "Transportasi")
        )
      )
      .limit(1),
    db
      .select()
      .from(wallets)
      .where(and(eq(wallets.userId, userId), eq(wallets.isArchived, false))),
    db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.source, "attendance"),
          like(transactions.note, `%(${workDate})%`),
          isNull(transactions.deletedAt)
        )
      )
      .limit(1),
  ]);

  const categoryId = transportCats[0]?.id ?? null;
  const targetWallet =
    (walletId ? userWallets.find((w) => w.id === walletId) : undefined) || userWallets[0];

  if (!targetWallet) {
    return { transaction: null, walletName: "Dompet", isUpdated: false };
  }

  // Jika di hari tersebut sudah pernah tercatat ongkos absen, perbarui nominalnya (anti-duplikat)
  if (existingTxRows[0]) {
    const [updatedTx] = await db
      .update(transactions)
      .set({
        amount: costAmount,
        walletId: targetWallet.id,
        categoryId,
        note: expectedNote,
      })
      .where(eq(transactions.id, existingTxRows[0].id))
      .returning();

    return {
      transaction: updatedTx || null,
      walletName: targetWallet.name,
      isUpdated: true,
    };
  }

  const [createdTx] = await db
    .insert(transactions)
    .values({
      userId,
      walletId: targetWallet.id,
      categoryId,
      type: "expense",
      amount: costAmount,
      note: expectedNote,
      occurredAt: resolveDateToTimestamp(workDate, timezone),
      source: "attendance",
    })
    .returning();

  return {
    transaction: createdTx || null,
    walletName: targetWallet.name,
    isUpdated: false,
  };
}
