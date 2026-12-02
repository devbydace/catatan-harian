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

  // 2. Seed 4 dompet pribadi default: Tunai, Bank, E-Wallet, Lain-lain
  const [cashWallet] = await db
    .insert(wallets)
    .values([
      { userId: newUser.id, isShared: false, name: "Tunai", type: "cash", initialBalance: 0 },
      { userId: newUser.id, isShared: false, name: "Bank", type: "bank", initialBalance: 0 },
      { userId: newUser.id, isShared: false, name: "E-Wallet", type: "ewallet", initialBalance: 0 },
      { userId: newUser.id, isShared: false, name: "Lain-lain", type: "other", initialBalance: 0 },
    ])
    .returning();

  if (cashWallet) {
    await db
      .update(users)
      .set({ defaultWalletId: cashWallet.id })
      .where(eq(users.id, newUser.id));
    newUser.defaultWalletId = cashWallet.id;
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
 * Mengubah dompet default milik user (dipakai untuk input cepat tanpa @tag dan ongkos absen)
 */
export async function updateUserDefaultWallet(userId: number, walletId: number) {
  const [wallet] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.id, walletId), eq(wallets.userId, userId)))
    .limit(1);

  if (!wallet) {
    throw new Error("Dompet tidak ditemukan.");
  }

  const [updated] = await db
    .update(users)
    .set({ defaultWalletId: wallet.id, updatedAt: new Date() })
    .where(eq(users.id, userId))
    .returning();

  return { user: updated, wallet };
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
