export interface ParsedTransaction {
  amount: number;
  type: "income" | "expense";
  note: string;
  walletName?: string;
  categoryHint?: string;
  dateOffsetDays?: number;
  customDate?: string; // Format YYYY-MM-DD
}

/**
 * Format angka integer ke format mata uang Rupiah (contoh: 25000 -> "Rp25.000")
 */
export function formatRupiah(amount: number): string {
  const isNegative = amount < 0;
  const absAmount = Math.abs(Math.round(amount));
  const formatted = absAmount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${isNegative ? "-" : ""}Rp${formatted}`;
}

/**
 * Parser pintar untuk mencerna pesan input cepat finansial (termasuk kata waktu backdate).
 * Contoh input:
 * - "kopi 18rb" -> { amount: 18000, type: 'expense', note: 'kopi' }
 * - "makan siang 25k @gopay" -> { amount: 25000, type: 'expense', note: 'makan siang', walletName: 'gopay' }
 * - "+gaji 5jt @jago" -> { amount: 5000000, type: 'income', note: 'gaji', walletName: 'jago' }
 * - "kemarin parkir 5rb" -> { amount: 5000, type: 'expense', note: 'parkir', dateOffsetDays: -1 }
 * - "25/11 makan malam 30rb @jago" -> { amount: 30000, type: 'expense', note: 'makan malam', walletName: 'jago', customDate: '2026-11-25' }
 */
export function parseQuickTransaction(
  input: string,
  referenceYear: number = new Date().getFullYear()
): ParsedTransaction | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // 1. Cek tipe transaksi (jika diawali '+' -> income, jika '-' atau tanpa tanda -> expense)
  let isIncome = false;
  let text = trimmed;

  if (text.startsWith("+")) {
    isIncome = true;
    text = text.substring(1).trim();
  } else if (text.startsWith("-")) {
    isIncome = false;
    text = text.substring(1).trim();
  }

  // 2. Deteksi tag dompet (contoh: @jago, @tunai, @ewallet, @gopay, @lain)
  let walletName: string | undefined;
  const walletMatch = text.match(/@([a-zA-Z0-9_-]+)/i);
  if (walletMatch && walletMatch[1]) {
    walletName = walletMatch[1].toLowerCase();
    text = text.replace(walletMatch[0], "").trim();
  }

  // 3. Deteksi backdate ("kemarin lusa", "2 hari lalu", "kemarin", atau tanggal "DD/MM" / "DD-MM-YYYY")
  let dateOffsetDays: number | undefined;
  let customDate: string | undefined;

  const twoDaysAgoPattern = /\b(?:kemarin\s+lusa|2\s*hari\s*(?:yang\s*)?lalu)\b/i;
  const yesterdayPattern = /\bkemarin\b/i;
  const explicitDatePattern = /\b(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?\b/;

  if (twoDaysAgoPattern.test(text)) {
    dateOffsetDays = -2;
    text = text.replace(twoDaysAgoPattern, "").trim();
  } else if (yesterdayPattern.test(text)) {
    dateOffsetDays = -1;
    text = text.replace(yesterdayPattern, "").trim();
  } else {
    const dateMatch = text.match(explicitDatePattern);
    if (dateMatch && dateMatch[1] && dateMatch[2]) {
      const day = parseInt(dateMatch[1], 10);
      const month = parseInt(dateMatch[2], 10);
      let year = referenceYear;
      if (dateMatch[3]) {
        const rawYear = parseInt(dateMatch[3], 10);
        year = rawYear < 100 ? 2000 + rawYear : rawYear;
      }
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const maxDay = new Date(year, month, 0).getDate();
        if (day <= maxDay) {
          customDate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          text = text.replace(dateMatch[0], "").trim();
        }
      }
    }
  }

  // 4. Regex untuk mengenali nominal uang bahasa Indonesia
  // Pola a: "2jt500" atau "1jt200rb" atau "Rp2jt500"
  const comboJtPattern = /\b(?:rp\.?\s*)?(\d+)\s*(?:jt|juta)\s*(\d+)(?:\s*(?:rb|k|ribu))?\b/i;
  const comboMatch = text.match(comboJtPattern);

  let amount: number | null = null;
  let matchedStr = "";

  if (comboMatch && comboMatch[1] && comboMatch[2]) {
    const juta = parseInt(comboMatch[1], 10);
    let sisa = comboMatch[2];
    if (sisa.length === 1) sisa = sisa + "00";
    else if (sisa.length === 2) sisa = sisa + "0";
    amount = juta * 1_000_000 + parseInt(sisa, 10) * 1_000;
    matchedStr = comboMatch[0];
  } else {
    // Pola b: nominal standar ("1.5jt", "1,5 juta", "25rb", "25k", "50000", "50.000", "Rp25.000")
    const numberPattern = /\b(?:rp\.?\s*)?(\d+(?:[.,]\d+)*)\s*(jt|juta|rb|k|ribu)?\b/i;
    const numMatch = text.match(numberPattern);

    if (numMatch && numMatch[1]) {
      const rawToken = numMatch[1];
      const unit = (numMatch[2] || "").toLowerCase();

      if (!unit && (rawToken.includes(".") || rawToken.includes(","))) {
        const parts = rawToken.split(/[.,]/);
        if (parts.length > 1 && parts.every((p, idx) => idx === 0 || p.length === 3)) {
          amount = parseInt(rawToken.replace(/[.,]/g, ""), 10);
        } else {
          amount = Math.round(parseFloat(rawToken.replace(/,/g, ".")));
        }
      } else {
        // Jika ada unit (mis. "4.750.000" tanpa unit sudah tertangani di atas, atau "1.5jt" dengan unit)
        const normalizedForUnit =
          rawToken.split(/[.,]/).length > 2
            ? rawToken.replace(/[.,]/g, "")
            : rawToken.replace(/,/g, ".");
        const base = parseFloat(normalizedForUnit);
        if (unit === "jt" || unit === "juta") {
          amount = Math.round(base * 1_000_000);
        } else if (unit === "rb" || unit === "k" || unit === "ribu") {
          amount = Math.round(base * 1_000);
        } else {
          amount = Math.round(base);
        }
      }
      matchedStr = numMatch[0];
    }
  }

  if (amount === null || isNaN(amount) || amount <= 0) {
    return null;
  }

  // Bersihkan catatan (hilangkan bagian nominal yang sudah dicocokkan)
  let note = text.replace(matchedStr, "").replace(/\s{2,}/g, " ").trim();
  note = note.replace(/^[-:,]\s*/, "").replace(/[-:,]\s*$/, "").trim();

  if (!note) {
    note = isIncome ? "Pemasukan" : "Pengeluaran";
  }

  const result: ParsedTransaction = {
    amount,
    type: isIncome ? "income" : "expense",
    note,
    walletName,
  };

  if (dateOffsetDays !== undefined) {
    result.dateOffsetDays = dateOffsetDays;
  }
  if (customDate !== undefined) {
    result.customDate = customDate;
  }

  return result;
}
