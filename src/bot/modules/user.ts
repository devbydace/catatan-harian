import { eq, and } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  users,
  wallets,
  categories,
  salaryProfiles,
  UserSettings,
} from "../../db/schema.js";

/**
 * Mengambil user berdasarkan Telegram ID tanpa membuat baris baru (untuk cek akses whitelist keluarga)
 */
export async function getUserByTelegramId(telegramId: number) {
  const [existing] = await db
    .select()
    .from(users)
    .where(eq(users.telegramId, telegramId))
    .limit(1);
  return existing || null;
}

export async function getOrCreateUser(telegramUser: {
  id: number;
  first_name: string;
  username?: string;
}) {
  const existing = await getUserByTelegramId(telegramUser.id);
  if (existing) {
    return existing;
  }

  // 1. Buat user baru
  const [newUser] = await db
    .insert(users)
    .values({
      telegramId: telegramUser.id,
      firstName: telegramUser.first_name,
      username: telegramUser.username,
      timezone: "Asia/Jakarta",
      settings: {
        reminderAttendanceMorning: true,
        reminderAttendanceTime: "07:30",
        reminderDays: "all",
        enableNightSummary: true,
        dailySummaryTime: "21:00",
        notifyPartnerOnSharedTx: true,
      },
    })
    .returning();

  if (!newUser) {
    throw new Error("Gagal membuat user baru");
  }

  // 2. Seed 4 Pos Alokasi Uang pribadi default: Harian & Transport, Kebutuhan & Tagihan, Tabungan, Jajan & Lainnya
  const [dailyWallet] = await db
    .insert(wallets)
    .values([
      {
        userId: newUser.id,
        isShared: false,
        name: "Harian & Transport",
        emoji: "🛵",
        type: "daily",
        initialBalance: 0,
      },
      {
        userId: newUser.id,
        isShared: false,
        name: "Kebutuhan & Tagihan",
        emoji: "💼",
        type: "needs",
        initialBalance: 0,
      },
      {
        userId: newUser.id,
        isShared: false,
        name: "Tabungan",
        emoji: "🎯",
        type: "saving",
        initialBalance: 0,
      },
      {
        userId: newUser.id,
        isShared: false,
        name: "Jajan & Lainnya",
        emoji: "☕",
        type: "wants",
        initialBalance: 0,
      },
    ])
    .returning();

  if (dailyWallet) {
    await db
      .update(users)
      .set({ defaultWalletId: dailyWallet.id })
      .where(eq(users.id, newUser.id));
    newUser.defaultWalletId = dailyWallet.id;
  }

  // 3. Seed kategori pribadi default + inisialisasi profil gaji secara paralel
  await Promise.all([
    db.insert(categories).values([
      {
        userId: newUser.id,
        isShared: false,
        name: "Jajan & Kopi",
        emoji: "☕",
        kind: "expense",
        keywords: ["kopi", "jajan", "snack", "cemilan", "boba", "es", "minum", "roti"],
      },
      {
        userId: newUser.id,
        isShared: false,
        name: "Transportasi",
        emoji: "🛵",
        kind: "expense",
        keywords: [
          "bensin",
          "parkir",
          "tol",
          "ojol",
          "grab",
          "gojek",
          "ongkos",
          "busway",
          "kereta",
          "pertalite",
          "pertamax",
        ],
      },
      {
        userId: newUser.id,
        isShared: false,
        name: "Belanja Pribadi",
        emoji: "🛒",
        kind: "expense",
        keywords: ["belanja", "indomaret", "alfamart", "sabun", "shopee", "tokopedia", "baju"],
      },
      {
        userId: newUser.id,
        isShared: false,
        name: "Pulsa & Tagihan",
        emoji: "📱",
        kind: "expense",
        keywords: ["pulsa", "paket data", "kuota", "bpjs", "langganan"],
      },
      {
        userId: newUser.id,
        isShared: false,
        name: "Lainnya",
        emoji: "📦",
        kind: "expense",
        keywords: [],
      },
      {
        userId: newUser.id,
        isShared: false,
        name: "Gaji",
        emoji: "💼",
        kind: "income",
        keywords: ["gaji", "salary", "upah"],
      },
      {
        userId: newUser.id,
        isShared: false,
        name: "Bonus",
        emoji: "🎁",
        kind: "income",
        keywords: ["bonus", "thr", "hadiah", "komisi"],
      },
      {
        userId: newUser.id,
        isShared: false,
        name: "Tambahan",
        emoji: "💻",
        kind: "income",
        keywords: ["freelance", "proyek", "tambahan", "side hustle"],
      },
    ]),
    db.insert(salaryProfiles).values({
      userId: newUser.id,
      payType: "monthly",
      baseAmount: 0,
      payDay: 25,
      allowancePerWorkDay: 0,
      fixedDeductions: 0,
    }),
  ]);

  return newUser;
}

/**
 * Mengubah peran anggota keluarga (Suami / Istri / Anggota)
 */
export async function updateUserFamilyRole(
  userId: number,
  role: "suami" | "istri" | "anggota"
) {
  const [updated] = await db
    .update(users)
    .set({ familyRole: role, updatedAt: new Date() })
    .where(eq(users.id, userId))
    .returning();
  return updated || null;
}

/**
 * Mengubah pos alokasi default milik user (dipakai untuk input cepat tanpa @tag dan ongkos absen)
 */
export async function updateUserDefaultWallet(userId: number, walletId: number) {
  const [wallet] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.id, walletId), eq(wallets.userId, userId), eq(wallets.isArchived, false)))
    .limit(1);

  if (!wallet) {
    throw new Error("Pos alokasi tidak ditemukan.");
  }

  const [updated] = await db
    .update(users)
    .set({ defaultWalletId: wallet.id, updatedAt: new Date() })
    .where(eq(users.id, userId))
    .returning();

  return { user: updated, wallet };
}

/**
 * Menambahkan Pos Alokasi Uang pribadi baru
 */
export async function createPersonalAllocationWallet(
  userId: number,
  emoji: string,
  name: string
) {
  const cleanName = name.trim();
  if (!cleanName) {
    throw new Error("Nama pos alokasi tidak boleh kosong.");
  }

  const [created] = await db
    .insert(wallets)
    .values({
      userId,
      isShared: false,
      name: cleanName,
      emoji: emoji.trim() || "💳",
      type: "custom",
      initialBalance: 0,
    })
    .returning();

  return created || null;
}

/**
 * Mengubah nama dan emoji Pos Alokasi Uang pribadi
 */
export async function renamePersonalAllocationWallet(
  userId: number,
  walletId: number,
  emoji: string,
  name: string
) {
  const cleanName = name.trim();
  if (!cleanName) {
    throw new Error("Nama pos alokasi tidak boleh kosong.");
  }

  const [updated] = await db
    .update(wallets)
    .set({
      name: cleanName,
      emoji: emoji.trim() || "💳",
    })
    .where(
      and(
        eq(wallets.id, walletId),
        eq(wallets.userId, userId),
        eq(wallets.isShared, false)
      )
    )
    .returning();

  if (!updated) {
    throw new Error("Pos alokasi pribadi tidak ditemukan.");
  }
  return updated;
}

/**
 * Mengarsipkan (menghapus dari daftar aktif) Pos Alokasi Uang pribadi tanpa menghilangkan riwayat transaksi.
 * Menjaga minimal 1 pos alokasi aktif dan otomatis memindahkan defaultWalletId bila perlu.
 */
export async function archivePersonalAllocationWallet(userId: number, walletId: number) {
  const activePersonal = await db
    .select()
    .from(wallets)
    .where(
      and(
        eq(wallets.userId, userId),
        eq(wallets.isShared, false),
        eq(wallets.isArchived, false)
      )
    );

  const target = activePersonal.find((w) => w.id === walletId);
  if (!target) {
    throw new Error("Pos alokasi tidak ditemukan.");
  }
  if (activePersonal.length <= 1) {
    throw new Error("Minimal harus ada 1 pos alokasi pribadi yang aktif.");
  }

  const [archived] = await db
    .update(wallets)
    .set({ isArchived: true })
    .where(and(eq(wallets.id, walletId), eq(wallets.userId, userId)))
    .returning();

  const remaining = activePersonal.filter((w) => w.id !== walletId).sort((a, b) => a.id - b.id);
  const nextDefault = remaining[0];
  if (nextDefault) {
    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (u && u.defaultWalletId === walletId) {
      await db
        .update(users)
        .set({ defaultWalletId: nextDefault.id, updatedAt: new Date() })
        .where(eq(users.id, userId));
    }
  }

  return archived || null;
}

/**
 * Memperbarui sebagian properti settings JSONB user secara aman (merge)
 */
export async function updateUserSettings(userId: number, partial: Partial<UserSettings>) {
  const [existing] = await db
    .select({ settings: users.settings })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const merged: UserSettings = {
    reminderAttendanceMorning: true,
    reminderAttendanceTime: "07:30",
    reminderDays: "all",
    enableNightSummary: true,
    dailySummaryTime: "21:00",
    notifyPartnerOnSharedTx: true,
    ...(existing?.settings || {}),
    ...partial,
  };

  const [updated] = await db
    .update(users)
    .set({ settings: merged, updatedAt: new Date() })
    .where(eq(users.id, userId))
    .returning();

  return updated;
}

/**
 * Menambahkan kategori pribadi baru custom milik user
 */
export async function createCustomCategory(
  userId: number,
  kind: "expense" | "income",
  emoji: string,
  name: string
) {
  const cleanName = name.trim();
  const keyword = cleanName.toLowerCase();

  const [created] = await db
    .insert(categories)
    .values({
      userId,
      isShared: false,
      kind,
      emoji: emoji.trim() || "🏷️",
      name: cleanName,
      keywords: [keyword],
    })
    .returning();

  return created;
}
