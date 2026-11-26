import { eq, and } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  users,
  wallets,
  categories,
  salaryProfiles,
  UserSettings,
} from "../../db/schema.js";

export async function getOrCreateUser(telegramUser: {
  id: number;
  first_name: string;
  username?: string;
}) {
  // 1. Cek apakah user sudah terdaftar
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.telegramId, telegramUser.id))
    .limit(1);

  if (existing.length > 0 && existing[0]) {
    return existing[0];
  }

  // 2. Buat user baru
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
      },
    })
    .returning();

  if (!newUser) {
    throw new Error("Gagal membuat user baru");
  }

  // 3. Seed dompet default (Tunai, Bank Jago, E-Wallet, Lain-lain)
  const [cashWallet] = await db
    .insert(wallets)
    .values([
      { userId: newUser.id, name: "Tunai", type: "cash", initialBalance: 0 },
      { userId: newUser.id, name: "Bank Jago", type: "bank", initialBalance: 0 },
      { userId: newUser.id, name: "E-Wallet", type: "ewallet", initialBalance: 0 },
      { userId: newUser.id, name: "Lain-lain", type: "other", initialBalance: 0 },
    ])
    .returning();

  if (cashWallet) {
    await db
      .update(users)
      .set({ defaultWalletId: cashWallet.id })
      .where(eq(users.id, newUser.id));
    newUser.defaultWalletId = cashWallet.id;
  }

  // 4. Seed kategori default
  await db.insert(categories).values([
    {
      userId: newUser.id,
      name: "Makan & Minum",
      emoji: "🍔",
      kind: "expense",
      keywords: ["makan", "minum", "kopi", "sarapan", "siang", "malam", "jajan", "bakso", "mie", "nasi", "es", "ayam"],
    },
    {
      userId: newUser.id,
      name: "Transportasi",
      emoji: "🛵",
      kind: "expense",
      keywords: ["bensin", "parkir", "tol", "ojol", "grab", "gojek", "ongkos", "busway", "kereta", "pertalite", "pertamax"],
    },
    {
      userId: newUser.id,
      name: "Belanja",
      emoji: "🛒",
      kind: "expense",
      keywords: ["belanja", "supermarket", "indomaret", "alfamart", "pasar", "sabun", "shopee", "tokopedia"],
    },
    {
      userId: newUser.id,
      name: "Tagihan",
      emoji: "💡",
      kind: "expense",
      keywords: ["listrik", "pln", "wifi", "pulsa", "paket data", "kuota", "air", "pdam", "bpjs", "sewa", "kos"],
    },
    {
      userId: newUser.id,
      name: "Lainnya",
      emoji: "📦",
      kind: "expense",
      keywords: [],
    },
    {
      userId: newUser.id,
      name: "Gaji",
      emoji: "💼",
      kind: "income",
      keywords: ["gaji", "salary", "upah"],
    },
    {
      userId: newUser.id,
      name: "Bonus",
      emoji: "🎁",
      kind: "income",
      keywords: ["bonus", "thr", "hadiah", "komisi"],
    },
    {
      userId: newUser.id,
      name: "Freelance",
      emoji: "💻",
      kind: "income",
      keywords: ["freelance", "proyek", "side hustle"],
    },
  ]);

  // 5. Inisialisasi profil gaji default
  await db.insert(salaryProfiles).values({
    userId: newUser.id,
    payType: "monthly",
    baseAmount: 0,
    payDay: 25,
    allowancePerWorkDay: 0,
    fixedDeductions: 0,
  });

  return newUser;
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
 * Menambahkan kategori baru custom milik user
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
      kind,
      emoji: emoji.trim() || "🏷️",
      name: cleanName,
      keywords: [keyword],
    })
    .returning();

  return created;
}
