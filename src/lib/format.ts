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
 * Mendapatkan ikon dompet sesuai tipe
 */
export function getWalletIcon(type: string): string {
  if (type === "cash") return "💵";
  if (type === "bank") return "🏦";
  if (type === "ewallet") return "📱";
  return "💳";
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
 * Render progress bar teks untuk anggaran kategori
 */
export function renderProgressBar(percentage: number, length: number = 8): string {
  const clamped = Math.max(0, Math.min(100, percentage));
  const filled = Math.round((clamped / 100) * length);
  const empty = Math.max(0, length - filled);
  return "█".repeat(filled) + "░".repeat(empty);
}
