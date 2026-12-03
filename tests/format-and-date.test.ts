import { describe, it, expect } from "vitest";
import {
  escapeHtml,
  extractEmojiAndName,
  renderProgressBar,
  getWalletIcon,
  getAttendanceBadge,
} from "../src/lib/format.js";
import {
  formatDisplayDate,
  shiftMonthPeriod,
  formatPeriodLabel,
  isScheduledReminderDay,
  isPaydayOnDate,
  buildAttendanceCalendarGrid,
} from "../src/lib/date.js";

describe("HTML Formatting & Escaping", () => {
  it("mengamankan karakter spesial HTML dan membiarkan underscore/asterisk tetap utuh", () => {
    expect(escapeHtml('kopi_susu <promo> & "hemat" *2')).toBe(
      "kopi_susu &lt;promo&gt; &amp; &quot;hemat&quot; *2"
    );
    expect(escapeHtml(null)).toBe("");
  });

  it("merender progress bar, ikon pos alokasi, dan extractEmojiAndName dengan akurat", () => {
    expect(renderProgressBar(50, 8)).toBe("████░░░░");
    expect(renderProgressBar(125, 8)).toBe("████████");
    expect(getWalletIcon("daily")).toBe("🛵");
    expect(getWalletIcon("needs")).toBe("💼");
    expect(getWalletIcon("saving")).toBe("🎯");
    expect(getWalletIcon("wants")).toBe("☕");
    expect(getWalletIcon("shared")).toBe("🏠");
    expect(getWalletIcon("custom", "🕌")).toBe("🕌");
    expect(extractEmojiAndName("🕌 Sedekah")).toEqual({ emoji: "🕌", name: "Sedekah" });
    expect(extractEmojiAndName("Pendidikan", "🎓")).toEqual({ emoji: "🎓", name: "Pendidikan" });
    expect(getAttendanceBadge("berangkat")).toContain("Berangkat");
  });
});

describe("Date & Attendance Calendar Helpers", () => {
  it("formatDisplayDate konsisten untuk string tanggal YYYY-MM-DD", () => {
    // 2026-11-27 adalah hari Jumat
    expect(formatDisplayDate("2026-11-27", "Asia/Jakarta")).toBe("Jumat, 27 Nov 2026");
  });

  it("shiftMonthPeriod dan formatPeriodLabel menggeser bulan dengan benar lintas tahun", () => {
    expect(shiftMonthPeriod("2026-11", -1)).toBe("2026-10");
    expect(shiftMonthPeriod("2026-12", 1)).toBe("2027-01");
    expect(formatPeriodLabel("2026-11")).toBe("November 2026");
  });

  it("isScheduledReminderDay menghormati filter hari kerja", () => {
    const friday = new Date(2026, 10, 27, 7, 30); // Jumat
    const saturday = new Date(2026, 10, 28, 7, 30); // Sabtu
    const sunday = new Date(2026, 10, 29, 7, 30); // Minggu

    expect(isScheduledReminderDay(friday, "mon_fri")).toBe(true);
    expect(isScheduledReminderDay(saturday, "mon_fri")).toBe(false);
    expect(isScheduledReminderDay(saturday, "mon_sat")).toBe(true);
    expect(isScheduledReminderDay(sunday, "mon_sat")).toBe(false);
    expect(isScheduledReminderDay(sunday, "all")).toBe(true);
  });

  it("isPaydayOnDate menyesuaikan tanggal 31 pada bulan pendek (Februari/November)", () => {
    const nov30 = new Date(2026, 10, 30, 8, 0); // November hanya 30 hari
    expect(isPaydayOnDate(31, nov30)).toBe(true);
    expect(isPaydayOnDate(30, nov30)).toBe(true);
    expect(isPaydayOnDate(25, nov30)).toBe(false);
  });

  it("buildAttendanceCalendarGrid menyusun grid Senin-Minggu dengan simbol kehadiran", () => {
    const grid = buildAttendanceCalendarGrid("2026-11", {
      "2026-11-11": "berangkat",
      "2026-11-16": "berangkat",
      "2026-11-27": "berangkat",
    });
    expect(grid).toContain("Sn  Sl  Rb  Km  Jm  Sb  Mg");
    expect(grid).toContain("11✓");
    expect(grid).toContain("27✓");
    expect(grid).toContain("28·");
  });
});
