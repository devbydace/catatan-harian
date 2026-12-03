/**
 * Escape karakter spesial HTML untuk Telegram parse_mode: "HTML"
 * Mencegah error "400: can't parse entities" jika catatan/nama mengandung <, >, &, "
 */
export function escapeHtml(input: string | number | null | undefined): string {
  if (input === null || input === undefined) return "";
  return String(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Mendapatkan ikon pos alokasi uang / dompet sesuai emoji kustom atau tipenya
 */
export function getWalletIcon(type: string, customEmoji?: string | null): string {
  if (customEmoji && customEmoji.trim() !== "") return customEmoji;
  if (type === "shared") return "🏠";
  if (type === "daily" || type === "cash") return "🛵";
  if (type === "needs" || type === "bank") return "💼";
  if (type === "saving" || type === "ewallet") return "🎯";
  if (type === "wants" || type === "other") return "☕";
  return "💳";
}

/**
 * Memisahkan emoji di awal teks (opsional) dan nama item (untuk Pos Alokasi & Kategori)
 */
export function extractEmojiAndName(
  rawText: string,
  fallbackEmoji: string = "💳"
): { emoji: string; name: string } {
  const trimmed = rawText.trim();
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2 && tokens[0] && !/^[a-zA-Z0-9]+$/.test(tokens[0])) {
    return {
      emoji: tokens[0],
      name: tokens.slice(1).join(" "),
    };
  }
  return {
    emoji: fallbackEmoji,
    name: trimmed,
  };
}

/**
 * Mendapatkan label peran anggota keluarga yang ramah pengguna
 */
export function getFamilyRoleLabel(role?: string | null, firstName?: string): string {
  if (role === "suami") return "👨 Suami";
  if (role === "istri") return "👩 Istri";
  return firstName ? `👤 ${firstName}` : "👤 Anggota";
}

/**
 * Label singkat peran tanpa emoji untuk kalimat notifikasi
 */
export function getFamilyRoleShort(role?: string | null, firstName?: string): string {
  if (role === "suami") return "Suami";
  if (role === "istri") return "Istri";
  return firstName || "Pasangan";
}

/**
 * Format Rupiah ringkas untuk baris padat (contoh: 1500000 -> "Rp1,5jt", 250000 -> "Rp250rb")
 */
export function formatCompactRupiah(amount: number): string {
  const isNeg = amount < 0;
  const abs = Math.abs(Math.round(amount));
  const sign = isNeg ? "-" : "";

  if (abs >= 1_000_000) {
    const jt = abs / 1_000_000;
    const str = Number.isInteger(jt)
      ? String(jt)
      : jt.toFixed(2).replace(/0+$/, "").replace(/\.$/, "").replace(".", ",");
    return `${sign}Rp${str}jt`;
  }
  if (abs >= 10_000 && abs % 1_000 === 0) {
    return `${sign}Rp${abs / 1_000}rb`;
  }
  const formatted = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}Rp${formatted}`;
}

/**
 * Mendapatkan label status absensi dengan ikon yang seragam
 */
export function getAttendanceBadge(status: string): string {
  switch (status) {
    case "berangkat":
      return "✅ Berangkat Kerja";
    case "libur":
      return "🏖️ Libur";
    case "izin":
      return "📝 Izin";
    case "sakit":
      return "🤒 Sakit";
    case "cuti":
      return "✈️ Cuti";
    default:
      return "⚠️ Belum Absen";
  }
}

/**
 * Label hari pengingat yang ramah pengguna
 */
export function getReminderDaysLabel(days?: "all" | "mon_fri" | "mon_sat"): string {
  if (days === "mon_fri") return "Senin – Jumat";
  if (days === "mon_sat") return "Senin – Sabtu";
  return "Setiap Hari (Senin – Minggu)";
}

/**
 * Render progress bar teks untuk tabungan & anggaran kategori
 */
export function renderProgressBar(percentage: number, length: number = 8): string {
  const clamped = Math.max(0, Math.min(100, percentage));
  const filled = Math.round((clamped / 100) * length);
  const empty = Math.max(0, length - filled);
  return "█".repeat(filled) + "░".repeat(empty);
}
