import {
  pgTable,
  bigserial,
  bigint,
  text,
  boolean,
  integer,
  timestamp,
  date,
  jsonb,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

export interface UserSettings {
  reminderAttendanceMorning?: boolean; // Pengingat absen pagi (mis. 07:30)
  reminderAttendanceTime?: string;     // Jam pengingat (default "07:30")
  reminderDays?: "all" | "mon_fri" | "mon_sat"; // Hari aktif pengingat pagi
  enableNightSummary?: boolean;        // Aktifkan rekap malam otomatis
  dailySummaryTime?: string;           // Jam rekap malam (default "21:00")
  notifyPartnerOnSharedTx?: boolean;   // Notifikasi ringan ke pasangan saat transaksi gabungan / setor Kas Keluarga
  lastMorningReminderDate?: string;    // Idempotensi harian YYYY-MM-DD
  lastNightSummaryDate?: string;       // Idempotensi harian YYYY-MM-DD
  lastPaydayReminderMonth?: string;    // Idempotensi bulanan YYYY-MM
}

// 0. Households (Keluarga: Suami & Istri)
export const households = pgTable("households", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  name: text("name").notNull().default("Keluarga Kami"),
  inviteCode: text("invite_code").unique(),
  inviteExpiresAt: timestamp("invite_expires_at", { withTimezone: true }),
  createdByUserId: bigint("created_by_user_id", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// 1. Users (Data Pengguna: Suami / Istri)
export const users = pgTable("users", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  telegramId: bigint("telegram_id", { mode: "number" }).notNull().unique(),
  firstName: text("first_name").notNull(),
  username: text("username"),
  timezone: text("timezone").notNull().default("Asia/Jakarta"),
  defaultWalletId: bigint("default_wallet_id", { mode: "number" }),
  householdId: bigint("household_id", { mode: "number" }).references(() => households.id, {
    onDelete: "set null",
  }),
  familyRole: text("family_role"), // "suami" | "istri" | "anggota"
  settings: jsonb("settings").$type<UserSettings>().default({
    reminderAttendanceMorning: true,
    reminderAttendanceTime: "07:30",
    reminderDays: "all",
    enableNightSummary: true,
    dailySummaryTime: "21:00",
    notifyPartnerOnSharedTx: true,
  }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// 2. Wallets (Pos Alokasi Uang Pribadi: Harian & Transport, Kebutuhan & Tagihan, Tabungan, Jajan & Lainnya + Kas Keluarga)
export const wallets = pgTable("wallets", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  householdId: bigint("household_id", { mode: "number" }).references(() => households.id, {
    onDelete: "cascade",
  }),
  isShared: boolean("is_shared").notNull().default(false),
  name: text("name").notNull(),
  emoji: text("emoji").notNull().default("💳"),
  type: text("type").notNull().default("daily"), // daily | needs | saving | wants | custom | shared
  initialBalance: bigint("initial_balance", { mode: "number" }).notNull().default(0),
  isArchived: boolean("is_archived").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// 3. Categories (Kategori Pribadi & Kategori Gabungan Keluarga seperti Uang Makan, Uang Kos)
export const categories = pgTable("categories", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  householdId: bigint("household_id", { mode: "number" }).references(() => households.id, {
    onDelete: "cascade",
  }),
  isShared: boolean("is_shared").notNull().default(false),
  name: text("name").notNull(),
  emoji: text("emoji").notNull().default("📁"),
  kind: text("kind").notNull(), // income | expense
  keywords: text("keywords").array().default([]),
  isArchived: boolean("is_archived").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// 4. Transactions (Pencatatan Keuangan Harian Pribadi & Gabungan Keluarga)
export const transactions = pgTable(
  "transactions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    householdId: bigint("household_id", { mode: "number" }).references(() => households.id, {
      onDelete: "set null",
    }),
    isShared: boolean("is_shared").notNull().default(false),
    walletId: bigint("wallet_id", { mode: "number" })
      .notNull()
      .references(() => wallets.id, { onDelete: "restrict" }),
    toWalletId: bigint("to_wallet_id", { mode: "number" }).references(() => wallets.id, {
      onDelete: "restrict",
    }),
    categoryId: bigint("category_id", { mode: "number" }).references(() => categories.id, {
      onDelete: "set null",
    }),
    type: text("type").notNull(), // income | expense | transfer | adjustment
    amount: bigint("amount", { mode: "number" }).notNull(),
    note: text("note"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
    source: text("source").notNull().default("chat"), // chat | attendance | salary | salary_split | transfer | adjustment | saving
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("tx_user_occurred_idx").on(table.userId, table.occurredAt),
    index("tx_household_occurred_idx").on(table.householdId, table.occurredAt),
  ]
);

// 5. Budgets (Anggaran Bulanan per Kategori)
export const budgets = pgTable(
  "budgets",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    categoryId: bigint("category_id", { mode: "number" })
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    periodMonth: text("period_month").notNull(), // YYYY-MM
    amount: bigint("amount", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("budgets_user_cat_period_idx").on(
      table.userId,
      table.categoryId,
      table.periodMonth
    ),
  ]
);

// 6. Salary Profiles (Konfigurasi Gaji & Tunjangan Harian Masing-Masing)
export const salaryProfiles = pgTable("salary_profiles", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" })
    .unique(),
  payType: text("pay_type").notNull().default("monthly"), // monthly | daily
  baseAmount: bigint("base_amount", { mode: "number" }).notNull().default(0),
  payDay: integer("pay_day").notNull().default(25),
  allowancePerWorkDay: bigint("allowance_per_work_day", { mode: "number" }).notNull().default(0),
  fixedDeductions: bigint("fixed_deductions", { mode: "number" }).notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// 7. Attendances (Absen Keberangkatan Kerja Harian Masing-Masing)
export const attendances = pgTable(
  "attendances",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workDate: date("work_date").notNull(), // YYYY-MM-DD
    status: text("status").notNull(), // berangkat | libur | izin | sakit | cuti
    note: text("note"),
    transportCost: bigint("transport_cost", { mode: "number" }),
    loggedAt: timestamp("logged_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("user_work_date_idx").on(table.userId, table.workDate),
  ]
);

// 8. Saving Goals (Target Tabungan Pribadi & Tabungan Bersama Keluarga)
export const savingGoals = pgTable("saving_goals", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  householdId: bigint("household_id", { mode: "number" }).references(() => households.id, {
    onDelete: "cascade",
  }),
  isShared: boolean("is_shared").notNull().default(false),
  name: text("name").notNull(),
  emoji: text("emoji").notNull().default("🎯"),
  targetAmount: bigint("target_amount", { mode: "number" }).notNull(),
  currentAmount: bigint("current_amount", { mode: "number" }).notNull().default(0),
  walletId: bigint("wallet_id", { mode: "number" }).references(() => wallets.id, {
    onDelete: "set null",
  }),
  isArchived: boolean("is_archived").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// 9. Payday Allocations (Aturan Pembagian Pos Gajian Masing-Masing: Persen atau Manual Rupiah)
export const paydayAllocations = pgTable("payday_allocations", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  emoji: text("emoji").notNull().default("📌"),
  allocationType: text("allocation_type").notNull().default("percent"), // "percent" | "fixed" | "remainder"
  percentage: integer("percentage").notNull().default(0), // 0 - 100 (untuk mode persen)
  fixedAmount: bigint("fixed_amount", { mode: "number" }).notNull().default(0), // Nominal Rupiah (untuk mode manual)
  targetWalletId: bigint("target_wallet_id", { mode: "number" }).references(() => wallets.id, {
    onDelete: "set null",
  }),
  targetGoalId: bigint("target_goal_id", { mode: "number" }).references(() => savingGoals.id, {
    onDelete: "set null",
  }),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// 10. Bot Sessions
export const botSessions = pgTable("bot_sessions", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// Relasi Antar Tabel
export const householdsRelations = relations(households, ({ many }) => ({
  members: many(users),
  wallets: many(wallets),
  categories: many(categories),
  transactions: many(transactions),
  savingGoals: many(savingGoals),
}));

export const usersRelations = relations(users, ({ many, one }) => ({
  household: one(households, {
    fields: [users.householdId],
    references: [households.id],
  }),
  wallets: many(wallets),
  categories: many(categories),
  transactions: many(transactions),
  attendances: many(attendances),
  savingGoals: many(savingGoals),
  paydayAllocations: many(paydayAllocations),
  salaryProfile: one(salaryProfiles, {
    fields: [users.id],
    references: [salaryProfiles.userId],
  }),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  user: one(users, {
    fields: [transactions.userId],
    references: [users.id],
  }),
  household: one(households, {
    fields: [transactions.householdId],
    references: [households.id],
  }),
  wallet: one(wallets, {
    fields: [transactions.walletId],
    references: [wallets.id],
  }),
  toWallet: one(wallets, {
    fields: [transactions.toWalletId],
    references: [wallets.id],
  }),
  category: one(categories, {
    fields: [transactions.categoryId],
    references: [categories.id],
  }),
}));

export const attendancesRelations = relations(attendances, ({ one }) => ({
  user: one(users, {
    fields: [attendances.userId],
    references: [users.id],
  }),
}));
