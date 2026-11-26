import {
  format,
  parseISO,
  startOfMonth,
  endOfMonth,
  addDays,
  addMonths,
  getDaysInMonth,
  differenceInCalendarDays,
} from "date-fns";
import { toZonedTime, fromZonedTime } from "date-fns-tz";

export const DEFAULT_TZ = "Asia/Jakarta";

const HARI_NAMES = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const BULAN_SHORT = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agt", "Sep", "Okt", "Nov", "Des"];
const BULAN_FULL = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

/**
 * Mendapatkan tanggal hari ini dalam format 'YYYY-MM-DD' sesuai zona waktu user.
 */
export function getTodayDate(tz: string = DEFAULT_TZ): string {
  const zoned = toZonedTime(new Date(), tz);
  return format(zoned, "yyyy-MM-dd");
}

/**
 * Mendapatkan tanggal relatif dari hari ini (contoh: -1 = kemarin, -2 = 2 hari lalu) dalam 'YYYY-MM-DD'.
 */
export function getRelativeDate(daysOffset: number, tz: string = DEFAULT_TZ): string {
  const zoned = toZonedTime(new Date(), tz);
  return format(addDays(zoned, daysOffset), "yyyy-MM-dd");
}

/**
 * Mendapatkan periode bulan saat ini dalam format 'YYYY-MM'.
 */
export function getCurrentMonthPeriod(tz: string = DEFAULT_TZ): string {
  const zoned = toZonedTime(new Date(), tz);
  return format(zoned, "yyyy-MM");
}

/**
 * Menggeser periode bulan 'YYYY-MM' maju/mundur sejumlah bulan (contoh: delta = -1 -> bulan lalu).
 */
export function shiftMonthPeriod(periodMonth: string, deltaMonths: number): string {
  const parts = periodMonth.split("-");
  const year = parseInt(parts[0] || "2026", 10);
  const month = parseInt(parts[1] || "1", 10);
  const base = new Date(year, month - 1, 1);
  return format(addMonths(base, deltaMonths), "yyyy-MM");
}

/**
 * Format label periode ramah pengguna (contoh: "2026-11" -> "November 2026").
 */
export function formatPeriodLabel(periodMonth: string): string {
  const parts = periodMonth.split("-");
  const year = parts[0] || "";
  const monthIdx = parseInt(parts[1] || "1", 10) - 1;
  const monthName = BULAN_FULL[monthIdx] || periodMonth;
  return `${monthName} ${year}`.trim();
}

/**
 * Mendapatkan rentang tanggal awal dan akhir untuk periode 'YYYY-MM'.
 */
export function getMonthRange(periodMonth: string): { start: string; end: string } {
  const parts = periodMonth.split("-");
  const year = parseInt(parts[0] || "2026", 10);
  const month = parseInt(parts[1] || "1", 10);
  const base = new Date(year, month - 1, 1);
  const start = format(startOfMonth(base), "yyyy-MM-dd");
  const end = format(endOfMonth(base), "yyyy-MM-dd");
  return { start, end };
}

/**
 * Konversi string tanggal kalender 'YYYY-MM-DD' menjadi objek Date (pukul 12:00 di zona waktu user)
 * agar aman disimpan ke kolom TIMESTAMPTZ tanpa risiko bergeser tanggal akibat offset UTC.
 */
export function resolveDateToTimestamp(workDate: string, tz: string = DEFAULT_TZ): Date {
  return fromZonedTime(`${workDate}T12:00:00`, tz);
}

/**
 * Format tanggal ramah pengguna (contoh: "Senin, 08 Nov 2026").
 * Jika input berupa string 'YYYY-MM-DD', diparsing murni sebagai tanggal kalender tanpa distorsi offset UTC.
 */
export function formatDisplayDate(dateInput: string | Date, tz: string = DEFAULT_TZ): string {
  let dateStr: string;

  if (typeof dateInput === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
    dateStr = dateInput;
  } else {
    const dateObj = typeof dateInput === "string" ? parseISO(dateInput) : dateInput;
    const zoned = toZonedTime(dateObj, tz);
    dateStr = format(zoned, "yyyy-MM-dd");
  }

  const parts = dateStr.split("-");
  const year = parseInt(parts[0] || "2026", 10);
  const month = parseInt(parts[1] || "1", 10);
  const day = parseInt(parts[2] || "1", 10);

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const hari = HARI_NAMES[utcDate.getUTCDay()] || "";
  const bulan = BULAN_SHORT[month - 1] || "";
  const dd = String(day).padStart(2, "0");

  return `${hari}, ${dd} ${bulan} ${year}`;
}

/**
 * Mengecek apakah suatu tanggal (zoned Date) termasuk jadwal hari pengingat yang dipilih user.
 */
export function isScheduledReminderDay(
  zonedDate: Date,
  reminderDays: "all" | "mon_fri" | "mon_sat" = "all"
): boolean {
  const dayOfWeek = zonedDate.getDay(); // 0 = Minggu, 6 = Sabtu
  if (reminderDays === "mon_fri") {
    return dayOfWeek >= 1 && dayOfWeek <= 5;
  }
  if (reminderDays === "mon_sat") {
    return dayOfWeek >= 1 && dayOfWeek <= 6;
  }
  return true;
}

/**
 * Mengecek apakah hari ini adalah hari gajian (menangani bulan dengan <31 hari bila payDay = 31).
 */
export function isPaydayOnDate(payDay: number, zonedDate: Date): boolean {
  const maxDay = getDaysInMonth(zonedDate);
  const effectivePayDay = Math.min(Math.max(1, payDay), maxDay);
  return zonedDate.getDate() === effectivePayDay;
}

/**
 * Menghitung sisa hari kalender menuju tanggal gajian berikutnya (minimal 1 hari jika hari ini gajian -> siklus berikutnya, atau 0 jika tepat hari ini).
 */
export function getDaysUntilPayday(payDay: number, tz: string = DEFAULT_TZ): number {
  const zonedNow = toZonedTime(new Date(), tz);
  const year = zonedNow.getFullYear();
  const month = zonedNow.getMonth();
  const todayClean = new Date(year, month, zonedNow.getDate());

  const maxThisMonth = getDaysInMonth(todayClean);
  const targetDayThisMonth = Math.min(Math.max(1, payDay), maxThisMonth);
  const paydayThisMonth = new Date(year, month, targetDayThisMonth);

  if (paydayThisMonth.getTime() >= todayClean.getTime()) {
    return differenceInCalendarDays(paydayThisMonth, todayClean);
  }

  const nextMonthBase = new Date(year, month + 1, 1);
  const maxNextMonth = getDaysInMonth(nextMonthBase);
  const targetDayNextMonth = Math.min(Math.max(1, payDay), maxNextMonth);
  const paydayNextMonth = new Date(
    nextMonthBase.getFullYear(),
    nextMonthBase.getMonth(),
    targetDayNextMonth
  );
  return differenceInCalendarDays(paydayNextMonth, todayClean);
}

/**
 * Membangun kalender teks monospace (Senin–Minggu) untuk rekap kehadiran bulanan.
 * Contoh sel: "01✓", "02L", "03·"
 */
export function buildAttendanceCalendarGrid(
  periodMonth: string,
  statusByDate: Record<string, string>
): string {
  const parts = periodMonth.split("-");
  const year = parseInt(parts[0] || "2026", 10);
  const month = parseInt(parts[1] || "1", 10);
  const firstDay = new Date(Date.UTC(year, month - 1, 1));
  const totalDays = new Date(Date.UTC(year, month, 0)).getUTCDate();

  // Konversi Minggu=0..Sabtu=6 menjadi Senin=0..Minggu=6
  const startOffset = (firstDay.getUTCDay() + 6) % 7;

  const symbolFor = (status?: string): string => {
    switch (status) {
      case "berangkat":
        return "✓";
      case "libur":
        return "L";
      case "izin":
        return "I";
      case "sakit":
        return "S";
      case "cuti":
        return "C";
      default:
        return "·";
    }
  };

  const cells: string[] = [];
  for (let i = 0; i < startOffset; i++) {
    cells.push("   ");
  }

  const mm = String(month).padStart(2, "0");
  for (let d = 1; d <= totalDays; d++) {
    const dd = String(d).padStart(2, "0");
    const dateKey = `${year}-${mm}-${dd}`;
    cells.push(`${dd}${symbolFor(statusByDate[dateKey])}`);
  }

  const rows: string[] = ["Sn  Sl  Rb  Km  Jm  Sb  Mg"];
  for (let i = 0; i < cells.length; i += 7) {
    rows.push(cells.slice(i, i + 7).join(" ").trimEnd());
  }

  return rows.join("\n");
}
