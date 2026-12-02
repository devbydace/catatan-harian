import { parseQuickTransaction } from "./money-parser.js";

export interface PaydayAllocationInput {
  id?: number;
  name: string;
  emoji: string;
  percentage: number;
  targetWalletId?: number | null;
  targetGoalId?: number | null;
  walletName?: string;
  goalName?: string;
  isSharedWallet?: boolean;
}

export interface PaydayBreakdownItem extends PaydayAllocationInput {
  amount: number;
}

/**
 * Menghitung pecahan nominal Rupiah bulat dari total gaji sesuai persentase tiap pos.
 * Sisa pembulatan (jika ada) dimasukkan ke pos pertama agar total pecahan 100% persis sama dengan totalSalary.
 */
export function calculatePaydayBreakdown(
  totalSalary: number,
  allocations: PaydayAllocationInput[]
): PaydayBreakdownItem[] {
  const cleanTotal = Math.max(0, Math.round(totalSalary));
  if (allocations.length === 0) return [];

  const totalPct = allocations.reduce((sum, a) => sum + a.percentage, 0);
  if (totalPct <= 0) {
    return allocations.map((a) => ({ ...a, amount: 0 }));
  }

  let allocatedSum = 0;
  const result: PaydayBreakdownItem[] = allocations.map((item) => {
    const amount = Math.floor((cleanTotal * item.percentage) / totalPct);
    allocatedSum += amount;
    return { ...item, amount };
  });

  const remainder = cleanTotal - allocatedSum;
  if (remainder > 0 && result[0]) {
    result[0].amount += remainder;
  }

  return result;
}

/**
 * Parser teks input pos gajian custom.
 * Contoh: "Kas Keluarga 40, Pribadi 40, Tabungan 20" atau "🏠 Kas 50%, 🏦 Bank 30%, 🎯 Tabungan 20%"
 */
export function parseCustomAllocationInput(raw: string):
  | {
      ok: true;
      items: Array<{ name: string; emoji: string; percentage: number }>;
    }
  | {
      ok: false;
      error: string;
    } {
  const segments = raw
    .split(/[,\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length < 2) {
    return {
      ok: false,
      error:
        "Masukkan minimal 2 pos dipisahkan koma. Contoh: Kas Keluarga 40, Pribadi 40, Tabungan 20",
    };
  }

  const items: Array<{ name: string; emoji: string; percentage: number }> = [];
  let sumPct = 0;

  for (const seg of segments) {
    const match = seg.match(/^(.+?)\s+(\d{1,3})\s*%?$/);
    if (!match || !match[1] || !match[2]) {
      return {
        ok: false,
        error: `Format "${seg}" tidak terbaca. Gunakan format "NamaPos Persen", contoh: Kas Keluarga 40`,
      };
    }

    const pct = parseInt(match[2], 10);
    if (isNaN(pct) || pct <= 0 || pct > 100) {
      return {
        ok: false,
        error: `Persentase pada "${seg}" harus antara 1 sampai 100.`,
      };
    }

    const rawName = match[1].trim();
    const tokens = rawName.split(/\s+/).filter(Boolean);
    let emoji = "📌";
    let name = rawName;

    if (tokens.length >= 2 && tokens[0] && !/^[a-zA-Z0-9]+$/.test(tokens[0])) {
      emoji = tokens[0];
      name = tokens.slice(1).join(" ");
    } else {
      const lower = rawName.toLowerCase();
      if (lower.includes("kas") || lower.includes("keluarga") || lower.includes("makan") || lower.includes("kos")) {
        emoji = "🏠";
      } else if (lower.includes("tabung") || lower.includes("darurat") || lower.includes("simpan")) {
        emoji = "🎯";
      } else if (lower.includes("bank") || lower.includes("kebutuhan") || lower.includes("tagihan")) {
        emoji = "🏦";
      } else if (lower.includes("jajan") || lower.includes("harian") || lower.includes("ewallet")) {
        emoji = "📱";
      } else if (lower.includes("tunai") || lower.includes("pribadi")) {
        emoji = "💵";
      }
    }

    items.push({ name, emoji, percentage: pct });
    sumPct += pct;
  }

  if (sumPct !== 100) {
    return {
      ok: false,
      error: `Total persentase saat ini ${sumPct}%, harus tepat 100%.`,
    };
  }

  return { ok: true, items };
}

/**
 * Parser teks untuk membuat Target Tabungan baru.
 * Contoh: "🛡️ Dana Darurat 10jt", "HP Baru 3.5jt", "Liburan 2jt500"
 */
export function parseSavingGoalInput(raw: string):
  | {
      ok: true;
      emoji: string;
      name: string;
      targetAmount: number;
    }
  | {
      ok: false;
      error: string;
    } {
  const parsed = parseQuickTransaction(raw);
  if (!parsed || parsed.amount <= 0) {
    return {
      ok: false,
      error:
        "Nominal target belum terbaca. Contoh: Dana Darurat 5jt atau 🛡️ Beli Motor 15jt",
    };
  }

  const rawNote = parsed.note.trim();
  if (!rawNote || rawNote === "Pengeluaran" || rawNote === "Pemasukan") {
    return {
      ok: false,
      error: "Mohon sertakan nama target tabungan. Contoh: Dana Darurat 5jt",
    };
  }

  const tokens = rawNote.split(/\s+/).filter(Boolean);
  let emoji = "🎯";
  let name = rawNote;

  if (tokens.length >= 2 && tokens[0] && !/^[a-zA-Z0-9]+$/.test(tokens[0])) {
    emoji = tokens[0];
    name = tokens.slice(1).join(" ");
  } else {
    const lower = rawNote.toLowerCase();
    if (lower.includes("darurat")) emoji = "🛡️";
    else if (lower.includes("rumah") || lower.includes("kos") || lower.includes("dp")) emoji = "🏠";
    else if (lower.includes("motor") || lower.includes("mobil")) emoji = "🚗";
    else if (lower.includes("hp") || lower.includes("laptop") || lower.includes("gadget")) emoji = "📱";
    else if (lower.includes("liburan") || lower.includes("jalan") || lower.includes("umroh")) emoji = "✈️";
    else if (lower.includes("anak") || lower.includes("sekolah")) emoji = "🎓";
  }

  return {
    ok: true,
    emoji,
    name,
    targetAmount: parsed.amount,
  };
}
