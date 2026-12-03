import { describe, it, expect } from "vitest";
import {
  calculatePaydayBreakdown,
  computePaydayBreakdown,
  getManualAllocationsTotal,
  parseCustomAllocationInput,
  parseManualAllocationInput,
  parseSingleManualPosInput,
  parseSavingGoalInput,
} from "../src/lib/payday-math.js";
import { parseQuickTransaction } from "../src/lib/money-parser.js";
import { matchWalletByKeyword } from "../src/bot/modules/finance.js";

describe("Payday Split (Manual Rupiah & Persen) & Saving Goal Utilities", () => {
  it("parseManualAllocationInput mencerna nominal Rupiah manual dan kata kunci 'sisa'", () => {
    const res1 = parseManualAllocationInput("Kas Keluarga 1jt, Bank 1jt, Tabungan 474rb");
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.items).toHaveLength(3);
      expect(res1.items[0]).toMatchObject({
        name: "Kas Keluarga",
        allocationType: "fixed",
        fixedAmount: 1000000,
      });
      expect(res1.items[2]).toMatchObject({
        name: "Tabungan",
        allocationType: "fixed",
        fixedAmount: 474000,
      });
    }

    const res2 = parseManualAllocationInput("Uang Kos 800rb @kas, Tabungan 500rb, Bank sisa");
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.items[0]).toMatchObject({
        name: "Uang Kos",
        allocationType: "fixed",
        fixedAmount: 800000,
        walletHint: "kas",
      });
      expect(res2.items[2]).toMatchObject({
        name: "Bank",
        allocationType: "remainder",
        fixedAmount: 0,
      });
    }

    const dupSisa = parseManualAllocationInput("Bank sisa, Tunai sisa");
    expect(dupSisa.ok).toBe(false);
  });

  it("parseSingleManualPosInput mencerna 1 pos nominal maupun sisa", () => {
    const fixed = parseSingleManualPosInput("Uang Makan 750rb @kas");
    expect(fixed.ok).toBe(true);
    if (fixed.ok) {
      expect(fixed.item.fixedAmount).toBe(750000);
      expect(fixed.item.walletHint).toBe("kas");
    }

    const rem = parseSingleManualPosInput("Kebutuhan Pribadi sisa");
    expect(rem.ok).toBe(true);
    if (rem.ok) {
      expect(rem.item.allocationType).toBe("remainder");
    }
  });

  it("computePaydayBreakdown mode manual membagi tepat sesuai nominal tetap, pos sisa, dan overflow", () => {
    const posWithSisa = [
      {
        name: "Kas Keluarga",
        emoji: "🏠",
        allocationType: "fixed" as const,
        percentage: 0,
        fixedAmount: 1000000,
      },
      {
        name: "Tabungan",
        emoji: "🎯",
        allocationType: "fixed" as const,
        percentage: 0,
        fixedAmount: 500000,
      },
      {
        name: "Bank Pribadi",
        emoji: "🏦",
        allocationType: "remainder" as const,
        percentage: 0,
        fixedAmount: 0,
      },
    ];

    const summary = computePaydayBreakdown(2474000, posWithSisa);
    expect(summary.mode).toBe("manual");
    expect(summary.unallocatedRemainder).toBe(0);
    expect(summary.exceedsSalary).toBe(false);
    expect(summary.items[0]?.amount).toBe(1000000);
    expect(summary.items[1]?.amount).toBe(500000);
    expect(summary.items[2]?.amount).toBe(974000);

    // Tanpa pos sisa, kelebihan gaji masuk ke unallocatedRemainder
    const fixedOnly = posWithSisa.slice(0, 2);
    const partialSummary = computePaydayBreakdown(2474000, fixedOnly);
    expect(partialSummary.unallocatedRemainder).toBe(974000);
    expect(getManualAllocationsTotal(fixedOnly)).toBe(1500000);

    // Jika gaji lebih kecil dari total pos tetap, tidak boleh negatif & exceedsSalary = true
    const shortSalary = computePaydayBreakdown(1200000, fixedOnly);
    expect(shortSalary.exceedsSalary).toBe(true);
    expect(shortSalary.items[0]?.amount).toBe(1000000);
    expect(shortSalary.items[1]?.amount).toBe(200000);
    expect(shortSalary.unallocatedRemainder).toBe(0);
  });

  it("calculatePaydayBreakdown mode persen membagi Rp2.474.000 tepat tanpa selisih pembulatan", () => {
    const items = [
      { name: "Kas Keluarga", emoji: "🏠", allocationType: "percent" as const, percentage: 40 },
      { name: "Kebutuhan Pribadi", emoji: "🏦", allocationType: "percent" as const, percentage: 40 },
      { name: "Tabungan", emoji: "🎯", allocationType: "percent" as const, percentage: 20 },
    ];
    const res = calculatePaydayBreakdown(2474000, items);
    const total = res.reduce((sum, r) => sum + r.amount, 0);

    expect(total).toBe(2474000);
    expect(res[0]?.amount).toBe(989600);
    expect(res[1]?.amount).toBe(989600);
    expect(res[2]?.amount).toBe(494800);
  });

  it("parseCustomAllocationInput menerima daftar pos persen valid dan menolak jika total bukan 100%", () => {
    const ok = parseCustomAllocationInput("Kas Keluarga 45, Pribadi 35, Tabungan 20");
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.items).toHaveLength(3);
      expect(ok.items[0]?.name).toBe("Kas Keluarga");
      expect(ok.items[0]?.percentage).toBe(45);
    }

    const bad = parseCustomAllocationInput("Kas Keluarga 50, Tabungan 30");
    expect(bad.ok).toBe(false);
  });

  it("parseSavingGoalInput mengekstrak emoji, nama target, dan nominal", () => {
    const g1 = parseSavingGoalInput("🛡️ Dana Darurat 10jt");
    expect(g1.ok).toBe(true);
    if (g1.ok) {
      expect(g1.emoji).toBe("🛡️");
      expect(g1.name).toBe("Dana Darurat");
      expect(g1.targetAmount).toBe(10000000);
    }

    const g2 = parseSavingGoalInput("HP Baru 3.5jt");
    expect(g2.ok).toBe(true);
    if (g2.ok) {
      expect(g2.name).toBe("HP Baru");
      expect(g2.targetAmount).toBe(3500000);
    }
  });
});

describe("Family Allocation Wallets Matching (@harian, @kebutuhan, @tabungan, @jajan, @kas)", () => {
  const sampleWallets = [
    { id: 1, name: "Harian & Transport", emoji: "🛵", type: "daily", isShared: false },
    { id: 2, name: "Kebutuhan & Tagihan", emoji: "💼", type: "needs", isShared: false },
    { id: 3, name: "Tabungan", emoji: "🎯", type: "saving", isShared: false },
    { id: 4, name: "Jajan & Lainnya", emoji: "☕", type: "wants", isShared: false },
    { id: 5, name: "Kas Keluarga", emoji: "🏠", type: "shared", isShared: true },
    { id: 6, name: "Sedekah", emoji: "🕌", type: "custom", isShared: false },
  ];

  it("mencocokkan tag @harian, @kebutuhan, @tabungan, @jajan, @kas, dan pos custom @sedekah", () => {
    expect(matchWalletByKeyword(sampleWallets, "harian")?.id).toBe(1);
    expect(matchWalletByKeyword(sampleWallets, "transport")?.id).toBe(1);
    expect(matchWalletByKeyword(sampleWallets, "kebutuhan")?.id).toBe(2);
    expect(matchWalletByKeyword(sampleWallets, "tagihan")?.id).toBe(2);
    expect(matchWalletByKeyword(sampleWallets, "tabungan")?.id).toBe(3);
    expect(matchWalletByKeyword(sampleWallets, "jajan")?.id).toBe(4);
    expect(matchWalletByKeyword(sampleWallets, "kas")?.id).toBe(5);
    expect(matchWalletByKeyword(sampleWallets, "sedekah")?.id).toBe(6);
  });

  it("parseQuickTransaction menangkap @kas untuk uang makan keluarga dan @jajan untuk jajan", () => {
    const parsedKas = parseQuickTransaction("uang makan 35rb @kas");
    expect(parsedKas).toEqual({
      amount: 35000,
      type: "expense",
      note: "uang makan",
      walletName: "kas",
    });

    const parsedJajan = parseQuickTransaction("ngopi 20rb @jajan");
    expect(parsedJajan?.walletName).toBe("jajan");
  });
});
