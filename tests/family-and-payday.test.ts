import { describe, it, expect } from "vitest";
import {
  calculatePaydayBreakdown,
  parseCustomAllocationInput,
  parseSavingGoalInput,
} from "../src/lib/payday-math.js";
import { parseQuickTransaction } from "../src/lib/money-parser.js";
import { matchWalletByKeyword } from "../src/bot/modules/finance.js";

describe("Payday Split & Saving Goal Utilities", () => {
  it("calculatePaydayBreakdown membagi Rp2.474.000 dengan tepat tanpa selisih pembulatan", () => {
    const items = [
      { name: "Kas Keluarga", emoji: "🏠", percentage: 40 },
      { name: "Kebutuhan Pribadi", emoji: "🏦", percentage: 40 },
      { name: "Tabungan", emoji: "🎯", percentage: 20 },
    ];
    const res = calculatePaydayBreakdown(2474000, items);
    const total = res.reduce((sum, r) => sum + r.amount, 0);

    expect(total).toBe(2474000);
    expect(res[0]?.amount).toBe(989600);
    expect(res[1]?.amount).toBe(989600);
    expect(res[2]?.amount).toBe(494800);
  });

  it("calculatePaydayBreakdown menjaga total tetap eksak pada angka ganjil (mis. 33/33/34)", () => {
    const res = calculatePaydayBreakdown(1000001, [
      { name: "Pos A", emoji: "🏠", percentage: 33 },
      { name: "Pos B", emoji: "🏦", percentage: 33 },
      { name: "Pos C", emoji: "🎯", percentage: 34 },
    ]);
    expect(res.reduce((s, x) => s + x.amount, 0)).toBe(1000001);
  });

  it("parseCustomAllocationInput menerima daftar pos valid dan menolak jika total bukan 100%", () => {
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

describe("Family Wallet Matching (@kas & @bank)", () => {
  const sampleWallets = [
    { id: 1, name: "Tunai", type: "cash", isShared: false },
    { id: 2, name: "Bank", type: "bank", isShared: false },
    { id: 3, name: "E-Wallet", type: "ewallet", isShared: false },
    { id: 4, name: "Lain-lain", type: "other", isShared: false },
    { id: 5, name: "Kas Keluarga", type: "shared", isShared: true },
  ];

  it("mencocokkan tag @kas/@keluarga ke Kas Keluarga dan @bank/@bca/@jago ke Bank", () => {
    expect(matchWalletByKeyword(sampleWallets, "kas")?.id).toBe(5);
    expect(matchWalletByKeyword(sampleWallets, "keluarga")?.id).toBe(5);
    expect(matchWalletByKeyword(sampleWallets, "bank")?.id).toBe(2);
    expect(matchWalletByKeyword(sampleWallets, "jago")?.id).toBe(2);
    expect(matchWalletByKeyword(sampleWallets, "bca")?.id).toBe(2);
    expect(matchWalletByKeyword(sampleWallets, "ewallet")?.id).toBe(3);
  });

  it("parseQuickTransaction menangkap @kas untuk uang makan keluarga", () => {
    const parsed = parseQuickTransaction("uang makan 35rb @kas");
    expect(parsed).toEqual({
      amount: 35000,
      type: "expense",
      note: "uang makan",
      walletName: "kas",
    });
  });
});
