import { parseQuickTransaction } from "./money-parser.js";

export type AllocationType = "percent" | "fixed" | "remainder";

export interface PaydayAllocationInput {
  id?: number;
  name: string;
  emoji: string;
  allocationType?: AllocationType;
  percentage: number;
  fixedAmount?: number;
  targetWalletId?: number | null;
  targetGoalId?: number | null;
  walletName?: string;
  goalName?: string;
  isSharedWallet?: boolean;
}

export interface PaydayBreakdownItem extends PaydayAllocationInput {
  allocationType: AllocationType;
  fixedAmount: number;
  amount: number;
}

export interface PaydayBreakdownSummary {
  mode: "percent" | "manual";
  items: PaydayBreakdownItem[];
  unallocatedRemainder: number;
  requestedFixedTotal: number;
  exceedsSalary: boolean;
}

function detectPosEmoji(rawName: string): { emoji: string; name: string } {
  const tokens = rawName.trim().split(/\s+/).filter(Boolean);
  if (tokens.length >= 2 && tokens[0] && !/^[a-zA-Z0-9]+$/.test(tokens[0])) {
    return {
      emoji: tokens[0],
      name: tokens.slice(1).join(" "),
    };
  }

  const lower = rawName.toLowerCase();
  let emoji = "📌";
  if (
    lower.includes("kas") ||
    lower.includes("keluarga") ||
    lower.includes("makan") ||
    lower.includes("kos")
  ) {
    emoji = "🏠";
  } else if (lower.includes("tabung") || lower.includes("darurat") || lower.includes("simpan")) {
    emoji = "🎯";
  } else if (
    lower.includes("bank") ||
    lower.includes("kebutuhan") ||
    lower.includes("tagihan") ||
    lower.includes("cicil")
  ) {
    emoji = "🏦";
  } else if (lower.includes("jajan") || lower.includes("harian") || lower.includes("ewallet")) {
    emoji = "📱";
  } else if (lower.includes("tunai") || lower.includes("pribadi") || lower.includes("pegang")) {
    emoji = "💵";
  }

  return { emoji, name: rawName.trim() };
}

/**
 * Mengecek apakah daftar pos memakai mode manual (fixed / remainder) atau persen
 */
export function isManualAllocationMode(allocations: PaydayAllocationInput[]): boolean {
  return allocations.some(
    (a) => a.allocationType === "fixed" || a.allocationType === "remainder"
  );
}

/**
 * Menghitung total nominal pos tetap (fixed) untuk referensi saat profil gaji masih 0
 */
export function getManualAllocationsTotal(allocations: PaydayAllocationInput[]): number {
  return allocations.reduce((sum, a) => {
    const type = a.allocationType || "percent";
    if (type === "fixed") {
      return sum + Math.max(0, Math.round(a.fixedAmount || 0));
    }
    return sum;
  }, 0);
}

/**
 * Menghitung rincian pembagian gaji yang mendukung Mode Manual (Rupiah tetap + Sisa) maupun Mode Persen.
 * Mengembalikan objek ringkasan (termasuk unallocatedRemainder & exceedsSalary).
 */
export function computePaydayBreakdown(
  totalSalary: number,
  allocations: PaydayAllocationInput[]
): PaydayBreakdownSummary {
  const cleanTotal = Math.max(0, Math.round(totalSalary));
  if (allocations.length === 0) {
    return {
      mode: "percent",
      items: [],
      unallocatedRemainder: cleanTotal,
      requestedFixedTotal: 0,
      exceedsSalary: false,
    };
  }

  const manualMode = isManualAllocationMode(allocations);

  if (manualMode) {
    let remaining = cleanTotal;
    let requestedFixedTotal = 0;

    const items: PaydayBreakdownItem[] = allocations.map((item) => {
      const type: AllocationType = item.allocationType || "fixed";
      const fixedVal = Math.max(0, Math.round(item.fixedAmount || 0));

      if (type === "remainder") {
        return {
          ...item,
          allocationType: "remainder",
          fixedAmount: 0,
          amount: 0,
        };
      }

      requestedFixedTotal += fixedVal;
      const allocated = Math.min(fixedVal, remaining);
      remaining -= allocated;

      return {
        ...item,
        allocationType: "fixed",
        fixedAmount: fixedVal,
        amount: allocated,
      };
    });

    // Jika ada pos bertanda "remainder" (sisa), serap sisa gaji ke pos pertama yang bertipe remainder
    const remainderIdx = items.findIndex((i) => i.allocationType === "remainder");
    let unallocatedRemainder = remaining;
    if (remainderIdx !== -1 && items[remainderIdx]) {
      items[remainderIdx]!.amount += remaining;
      unallocatedRemainder = 0;
    }

    return {
      mode: "manual",
      items,
      unallocatedRemainder,
      requestedFixedTotal,
      exceedsSalary: requestedFixedTotal > cleanTotal,
    };
  }

  // Mode Persentase (fallback preset)
  const totalPct = allocations.reduce((sum, a) => sum + a.percentage, 0);
  if (totalPct <= 0) {
    return {
      mode: "percent",
      items: allocations.map((a) => ({
        ...a,
        allocationType: "percent",
        fixedAmount: a.fixedAmount || 0,
        amount: 0,
      })),
      unallocatedRemainder: cleanTotal,
      requestedFixedTotal: 0,
      exceedsSalary: false,
    };
  }

  let allocatedSum = 0;
  const items: PaydayBreakdownItem[] = allocations.map((item) => {
    const amount = Math.floor((cleanTotal * item.percentage) / totalPct);
    allocatedSum += amount;
    return {
      ...item,
      allocationType: "percent",
      fixedAmount: 0,
      amount,
    };
  });

  const roundingRemainder = cleanTotal - allocatedSum;
  if (roundingRemainder > 0 && items[0]) {
    items[0].amount += roundingRemainder;
  }

  return {
    mode: "percent",
    items,
    unallocatedRemainder: 0,
    requestedFixedTotal: 0,
    exceedsSalary: false,
  };
}

/**
 * Helper kompatibilitas yang langsung mengembalikan array item pecahan
 */
export function calculatePaydayBreakdown(
  totalSalary: number,
  allocations: PaydayAllocationInput[]
): PaydayBreakdownItem[] {
  return computePaydayBreakdown(totalSalary, allocations).items;
}

export interface ParsedManualAllocationItem {
  name: string;
  emoji: string;
  allocationType: "fixed" | "remainder";
  fixedAmount: number;
  walletHint?: string;
}

/**
 * Parser 1 item pos manual.
 * Contoh:
 * - "Kas Keluarga 1jt" -> fixed 1000000
 * - "Uang Kos 800rb @kas" -> fixed 800000, walletHint: "kas"
 * - "Bank sisa" atau "Kebutuhan Pribadi sisa @bank" -> remainder
 */
export function parseSingleManualPosInput(rawSegment: string):
  | { ok: true; item: ParsedManualAllocationItem }
  | { ok: false; error: string } {
  const seg = rawSegment.trim();
  if (!seg) {
    return { ok: false, error: "Pos tidak boleh kosong." };
  }

  let workText = seg;
  let walletHint: string | undefined;

  const walletMatch = workText.match(/@([a-zA-Z0-9_-]+)/i);
  if (walletMatch && walletMatch[1]) {
    walletHint = walletMatch[1].toLowerCase();
    workText = workText.replace(walletMatch[0], "").trim();
  }

  // Cek apakah diakhiri kata kunci "sisa"
  const remainderMatch = workText.match(/^(.+?)\s+sisa$/i);
  if (remainderMatch && remainderMatch[1]) {
    const { emoji, name } = detectPosEmoji(remainderMatch[1]);
    return {
      ok: true,
      item: {
        name,
        emoji,
        allocationType: "remainder",
        fixedAmount: 0,
        walletHint,
      },
    };
  }

  const parsed = parseQuickTransaction(workText);
  if (!parsed || parsed.amount <= 0) {
    return {
      ok: false,
      error: `Nominal pada "${seg}" belum terbaca. Contoh: Kas Keluarga 1jt atau Bank sisa`,
    };
  }

  const rawName = parsed.note.trim();
  if (!rawName || rawName === "Pengeluaran" || rawName === "Pemasukan") {
    return {
      ok: false,
      error: `Mohon sertakan nama pos pada "${seg}". Contoh: Kas Keluarga 1jt`,
    };
  }

  const { emoji, name } = detectPosEmoji(rawName);
  return {
    ok: true,
    item: {
      name,
      emoji,
      allocationType: "fixed",
      fixedAmount: parsed.amount,
      walletHint,
    },
  };
}

/**
 * Parser banyak pos manual sekaligus dipisahkan koma/baris baru.
 * Contoh:
 * - "Kas Keluarga 1jt, Bank 1jt, Tabungan 474rb"
 * - "Kas Keluarga 1.2jt, Tabungan 500rb, Pribadi sisa"
 */
export function parseManualAllocationInput(raw: string):
  | { ok: true; items: ParsedManualAllocationItem[] }
  | { ok: false; error: string } {
  const segments = raw
    .split(/[,\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return {
      ok: false,
      error:
        "Masukkan minimal 1 pos manual. Contoh: Kas Keluarga 1jt, Tabungan 500rb, Bank sisa",
    };
  }

  const items: ParsedManualAllocationItem[] = [];
  let remainderCount = 0;

  for (const seg of segments) {
    const res = parseSingleManualPosInput(seg);
    if (!res.ok) return res;
    if (res.item.allocationType === "remainder") {
      remainderCount++;
    }
    items.push(res.item);
  }

  if (remainderCount > 1) {
    return {
      ok: false,
      error: "Maksimal hanya boleh ada 1 pos penampung 'sisa'.",
    };
  }

  return { ok: true, items };
}

/**
 * Parser teks input pos gajian persentase (kompatibilitas template persen).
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

    const { emoji, name } = detectPosEmoji(match[1]);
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
