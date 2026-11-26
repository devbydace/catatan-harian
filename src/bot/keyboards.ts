import { Keyboard, InlineKeyboard } from "grammy";
import { getWalletIcon } from "../lib/format.js";
import { shiftMonthPeriod } from "../lib/date.js";

/**
 * Menu keyboard utama yang selalu tampil di bagian bawah chat pengguna (Reply Keyboard)
 */
export function getMainMenuKeyboard(): Keyboard {
  return new Keyboard()
    .text("🚗 Berangkat Kerja")
    .text("🏖️ Tidak Masuk")
    .row()
    .text("💸 Catat Keuangan")
    .text("📊 Laporan Hari Ini")
    .row()
    .text("💳 Saldo Dompet")
    .text("💼 Info & Estimasi Gaji")
    .row()
    .text("🎛️ Dashboard Menu Lengkap")
    .resized()
    .persistent();
}

/**
 * Dashboard Menu Utama dengan Tombol Inline (Semua fitur bisa diakses 100% via tap)
 */
export function getDashboardKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("🚗 Berangkat Kerja", "act:berangkat")
    .text("🏖️ Tidak Masuk", "act:tidak_masuk")
    .row()
    .text("💸 Catat Uang", "flow:catat:start")
    .text("🧾 Riwayat / Hapus", "act:riwayat")
    .row()
    .text("💳 Saldo & Sesuaikan", "act:saldo")
    .text("🔄 Pindah Saldo", "flow:tr:start")
    .row()
    .text("💼 Info & Klaim Gaji", "act:gaji")
    .text("📅 Rekap & Absen Susulan", "act:rekapabsen")
    .row()
    .text("📊 Laporan Bulanan", "act:laporan")
    .text("🎯 Anggaran Kategori", "act:budget")
    .row()
    .text("📁 Unduh Excel/CSV", "act:export")
    .text("⚙️ Pengaturan", "act:settings")
    .row()
    .text("🔄 Refresh Dashboard", "act:dashboard");
}

/**
 * Inline keyboard untuk memilih alasan tidak masuk kerja pada tanggal tertentu
 */
export function getTidakMasukKeyboard(workDate: string): InlineKeyboard {
  return new InlineKeyboard()
    .text("🏖️ Libur Rutin", `absen:${workDate}:libur`)
    .text("📝 Izin", `absen:${workDate}:izin`)
    .row()
    .text("🤒 Sakit", `absen:${workDate}:sakit`)
    .text("✈️ Cuti", `absen:${workDate}:cuti`)
    .row()
    .text("🔙 Kembali ke Menu", "act:dashboard");
}

/**
 * Pilihan status lengkap untuk Absen Susulan / Koreksi Tanggal Tertentu
 */
export function getStatusAbsenTanggalKeyboard(workDate: string): InlineKeyboard {
  return new InlineKeyboard()
    .text("🚗 Berangkat Kerja", `absen:${workDate}:berangkat`)
    .row()
    .text("🏖️ Libur Rutin", `absen:${workDate}:libur`)
    .text("📝 Izin", `absen:${workDate}:izin`)
    .row()
    .text("🤒 Sakit", `absen:${workDate}:sakit`)
    .text("✈️ Cuti", `absen:${workDate}:cuti`)
    .row()
    .text("🔙 Kembali", "flow:abs:menu");
}

/**
 * Menu pilih tanggal untuk Absen Susulan (Kemarin, 2 Hari Lalu, atau Tanggal Bebas)
 */
export function getBackdateAttendanceKeyboard(
  yesterday: string,
  twoDaysAgo: string
): InlineKeyboard {
  return new InlineKeyboard()
    .text(`⏮️ Kemarin (${yesterday.slice(8, 10)}/${yesterday.slice(5, 7)})`, `flow:abs:pick:${yesterday}`)
    .text(`⏪ 2 Hari Lalu (${twoDaysAgo.slice(8, 10)}/${twoDaysAgo.slice(5, 7)})`, `flow:abs:pick:${twoDaysAgo}`)
    .row()
    .text("✏️ Pilih Tanggal Lain (Ketik Tgl)", "flow:abs:custom")
    .row()
    .text("🔙 Kembali ke Rekap Absen", "act:rekapabsen");
}

/**
 * Inline keyboard konfirmasi cepat ongkos setelah absen berangkat (dilengkapi tombol nominal custom)
 */
export function getOngkosBerangkatKeyboard(workDate: string): InlineKeyboard {
  return new InlineKeyboard()
    .text("Rp10.000", `ongkos:${workDate}:10000`)
    .text("Rp15.000", `ongkos:${workDate}:15000`)
    .text("Rp20.000", `ongkos:${workDate}:20000`)
    .row()
    .text("Rp25.000", `ongkos:${workDate}:25000`)
    .text("Rp30.000", `ongkos:${workDate}:30000`)
    .text("✏️ Ongkos Lain", `ongkos:custom:${workDate}`)
    .row()
    .text("⏩ Lewati (Tanpa Ongkos)", "ongkos:skip");
}

/**
 * Wizard Catat Uang - Step 1: Pilih Tipe (Pengeluaran vs Pemasukan)
 */
export function getFlowTypeKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("🔴 Pengeluaran", "flow:catat:type:expense")
    .text("🟢 Pemasukan", "flow:catat:type:income")
    .row()
    .text("🔙 Batal", "act:dashboard");
}

/**
 * Wizard Catat Uang - Step 2: Pilih Kategori
 */
export function getFlowCategoryKeyboard(
  type: "expense" | "income",
  categories: Array<{ id: number; name: string; emoji: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();

  let col = 0;
  for (const cat of categories) {
    keyboard.text(`${cat.emoji} ${cat.name}`, `flow:catat:cat:${type}:${cat.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }

  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Kembali", "flow:catat:start");

  return keyboard;
}

/**
 * Wizard Catat Uang - Step 3: Pilih Nominal Cepat ATAU Nominal & Catatan Custom
 */
export function getFlowAmountKeyboard(type: string, catId: number): InlineKeyboard {
  const isIncome = type === "income";

  if (isIncome) {
    return new InlineKeyboard()
      .text("Rp250.000", `flow:catat:amt:${type}:${catId}:250000`)
      .text("Rp500.000", `flow:catat:amt:${type}:${catId}:500000`)
      .row()
      .text("Rp1.000.000", `flow:catat:amt:${type}:${catId}:1000000`)
      .text("Rp2.000.000", `flow:catat:amt:${type}:${catId}:2000000`)
      .row()
      .text("Rp3.000.000", `flow:catat:amt:${type}:${catId}:3000000`)
      .text("Rp5.000.000", `flow:catat:amt:${type}:${catId}:5000000`)
      .row()
      .text("✏️ Nominal & Catatan Bebas", `flow:catat:custom:${type}:${catId}`)
      .row()
      .text("🔙 Kembali", `flow:catat:type:${type}`);
  }

  return new InlineKeyboard()
    .text("Rp5.000", `flow:catat:amt:${type}:${catId}:5000`)
    .text("Rp10.000", `flow:catat:amt:${type}:${catId}:10000`)
    .text("Rp15.000", `flow:catat:amt:${type}:${catId}:15000`)
    .row()
    .text("Rp20.000", `flow:catat:amt:${type}:${catId}:20000`)
    .text("Rp25.000", `flow:catat:amt:${type}:${catId}:25000`)
    .text("Rp35.000", `flow:catat:amt:${type}:${catId}:35000`)
    .row()
    .text("Rp50.000", `flow:catat:amt:${type}:${catId}:50000`)
    .text("Rp100.000", `flow:catat:amt:${type}:${catId}:100000`)
    .text("Rp200.000", `flow:catat:amt:${type}:${catId}:200000`)
    .row()
    .text("✏️ Nominal & Catatan Bebas", `flow:catat:custom:${type}:${catId}`)
    .row()
    .text("🔙 Kembali", `flow:catat:type:${type}`);
}

/**
 * Wizard Catat Uang - Step 4: Pilih Dompet
 */
export function getFlowWalletKeyboard(
  type: string,
  catId: number,
  amount: number,
  wallets: Array<{ id: number; name: string; type: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();

  let col = 0;
  for (const w of wallets) {
    const icon = getWalletIcon(w.type);
    keyboard.text(`${icon} ${w.name}`, `flow:catat:save:${type}:${catId}:${amount}:${w.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }

  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Kembali", `flow:catat:cat:${type}:${catId}`);

  return keyboard;
}

/**
 * Wizard Sesuaikan Saldo Dompet - Step 1: Pilih Dompet
 */
export function getAdjustWalletSelectKeyboard(
  wallets: Array<{ id: number; name: string; type: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  let col = 0;
  for (const w of wallets) {
    keyboard.text(`${getWalletIcon(w.type)} ${w.name}`, `flow:adj:w:${w.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }
  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Kembali ke Saldo", "act:saldo");
  return keyboard;
}

/**
 * Wizard Sesuaikan Saldo Dompet - Step 2: Pilih Saldo Baru / Custom
 */
export function getAdjustWalletAmountKeyboard(walletId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text("Set Rp0", `flow:adj:save:${walletId}:0`)
    .text("Rp100.000", `flow:adj:save:${walletId}:100000`)
    .row()
    .text("Rp250.000", `flow:adj:save:${walletId}:250000`)
    .text("Rp500.000", `flow:adj:save:${walletId}:500000`)
    .row()
    .text("Rp1.000.000", `flow:adj:save:${walletId}:1000000`)
    .text("Rp2.000.000", `flow:adj:save:${walletId}:2000000`)
    .row()
    .text("✏️ Masukkan Saldo Riil (Custom)", `flow:adj:custom:${walletId}`)
    .row()
    .text("🔙 Pilih Dompet Lain", "flow:adj:start");
}

/**
 * Wizard Transfer Saldo - Step 1: Pilih Dompet Asal
 */
export function getTransferFromKeyboard(
  wallets: Array<{ id: number; name: string; type: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  let col = 0;
  for (const w of wallets) {
    keyboard.text(`${getWalletIcon(w.type)} ${w.name}`, `flow:tr:from:${w.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }
  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Batal", "act:dashboard");
  return keyboard;
}

/**
 * Wizard Transfer Saldo - Step 2: Pilih Dompet Tujuan
 */
export function getTransferToKeyboard(
  fromId: number,
  wallets: Array<{ id: number; name: string; type: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  let col = 0;
  for (const w of wallets) {
    if (w.id === fromId) continue;
    keyboard.text(`${getWalletIcon(w.type)} ${w.name}`, `flow:tr:to:${fromId}:${w.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }
  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Kembali", "flow:tr:start");
  return keyboard;
}

/**
 * Wizard Transfer Saldo - Step 3: Pilih Nominal Transfer + Custom
 */
export function getTransferAmountKeyboard(fromId: number, toId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text("Rp25.000", `flow:tr:exec:${fromId}:${toId}:25000`)
    .text("Rp50.000", `flow:tr:exec:${fromId}:${toId}:50000`)
    .row()
    .text("Rp100.000", `flow:tr:exec:${fromId}:${toId}:100000`)
    .text("Rp200.000", `flow:tr:exec:${fromId}:${toId}:200000`)
    .row()
    .text("Rp500.000", `flow:tr:exec:${fromId}:${toId}:500000`)
    .text("Rp1.000.000", `flow:tr:exec:${fromId}:${toId}:1000000`)
    .row()
    .text("✏️ Nominal Transfer Lain", `flow:tr:custom:${fromId}:${toId}`)
    .row()
    .text("🔙 Kembali", `flow:tr:from:${fromId}`);
}

/**
 * Wizard Atur Gaji - Step 1: Pilih Gaji Pokok
 */
export function getSetGajiBaseKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("Rp2.500.000", "flow:sg:base:2500000:monthly")
    .text("Rp3.500.000", "flow:sg:base:3500000:monthly")
    .row()
    .text("Rp5.000.000", "flow:sg:base:5000000:monthly")
    .text("Rp7.000.000", "flow:sg:base:7000000:monthly")
    .row()
    .text("Rp100.000 / Hari", "flow:sg:base:100000:daily")
    .text("Rp150.000 / Hari", "flow:sg:base:150000:daily")
    .row()
    .text("✏️ Masukkan Gaji Pokok Custom", "flow:sg:custom:base")
    .row()
    .text("🔙 Kembali", "act:gaji");
}

/**
 * Wizard Atur Gaji - Step 2: Pilih Tunjangan Harian
 */
export function getSetGajiAllowanceKeyboard(base: number, type: string): InlineKeyboard {
  return new InlineKeyboard()
    .text("Rp15.000 / hari", `flow:sg:alw:${base}:${type}:15000`)
    .text("Rp20.000 / hari", `flow:sg:alw:${base}:${type}:20000`)
    .row()
    .text("Rp25.000 / hari", `flow:sg:alw:${base}:${type}:25000`)
    .text("Rp30.000 / hari", `flow:sg:alw:${base}:${type}:30000`)
    .row()
    .text("Rp50.000 / hari", `flow:sg:alw:${base}:${type}:50000`)
    .text("Tidak Ada (Rp0)", `flow:sg:alw:${base}:${type}:0`)
    .row()
    .text("✏️ Masukkan Tunjangan Custom", `flow:sg:custom:alw:${base}:${type}`)
    .row()
    .text("🔙 Kembali", "flow:setgaji:start");
}

/**
 * Wizard Atur Gaji - Step 3: Pilih Tanggal Gajian
 */
export function getSetGajiPaydayKeyboard(
  base: number,
  type: string,
  allowance: number
): InlineKeyboard {
  return new InlineKeyboard()
    .text("Tiap Tanggal 25", `flow:sg:save:${base}:${type}:${allowance}:25`)
    .text("Tiap Tanggal 28", `flow:sg:save:${base}:${type}:${allowance}:28`)
    .row()
    .text("Tiap Tanggal 1", `flow:sg:save:${base}:${type}:${allowance}:1`)
    .text("Akhir Bulan (Tgl 30)", `flow:sg:save:${base}:${type}:${allowance}:30`)
    .row()
    .text("✏️ Pilih Tanggal Lain (1-31)", `flow:sg:custom:day:${base}:${type}:${allowance}`)
    .row()
    .text("🔙 Kembali", `flow:sg:base:${base}:${type}`);
}

/**
 * Pilihan Potongan Rutin Bulanan (BPJS, Kasbon, dll)
 */
export function getSetGajiDeductionKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("Rp0 (Tanpa Potongan)", "flow:sg:ded:save:0")
    .row()
    .text("Rp50.000", "flow:sg:ded:save:50000")
    .text("Rp100.000", "flow:sg:ded:save:100000")
    .row()
    .text("Rp150.000", "flow:sg:ded:save:150000")
    .text("Rp250.000", "flow:sg:ded:save:250000")
    .row()
    .text("✏️ Masukkan Potongan Custom", "flow:sg:ded:custom")
    .row()
    .text("🔙 Kembali ke Info Gaji", "act:gaji");
}

/**
 * Pilihan Dompet untuk 1-Tap Klaim / Catat Gaji Masuk
 */
export function getClaimSalaryWalletKeyboard(
  amount: number,
  periodMonth: string,
  wallets: Array<{ id: number; name: string; type: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  let col = 0;
  for (const w of wallets) {
    keyboard.text(
      `${getWalletIcon(w.type)} ${w.name}`,
      `flow:gaji:pay:${amount}:${periodMonth}:${w.id}`
    );
    col++;
    if (col % 2 === 0) keyboard.row();
  }
  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Batal", "act:gaji");
  return keyboard;
}

/**
 * Inline keyboard aksi cepat setelah transaksi dicatat (Ganti Dompet, Ganti Kategori, Undo)
 */
export function getTransactionActionKeyboard(transactionId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text("💳 Ganti Dompet", `tx:chwal:${transactionId}`)
    .text("📂 Ganti Kategori", `tx:chcat:${transactionId}`)
    .row()
    .text("🗑️ Hapus (Undo)", `tx:delete:${transactionId}`)
    .text("🎛️ Menu Utama", "act:dashboard");
}

/**
 * Keyboard daftar transaksi terakhir untuk hapus cepat per nomor (#1, #2, ...)
 */
export function getRecentTransactionsKeyboard(
  txItems: Array<{ id: number }>
): InlineKeyboard {
  const kb = new InlineKeyboard();
  let col = 0;
  txItems.forEach((tx, idx) => {
    kb.text(`🗑️ Hapus #${idx + 1}`, `tx:del_list:${tx.id}`);
    col++;
    if (col % 3 === 0) kb.row();
  });
  if (col % 3 !== 0) kb.row();
  kb.text("💸 Catat Baru", "flow:catat:start").text("🔙 Menu Utama", "act:dashboard");
  return kb;
}

/**
 * Navigasi bulan (◀️ Bulan Lalu | Bulan Ini ▶️) untuk Laporan & Rekap Absen
 */
export function getMonthNavigationKeyboard(
  actionPrefix: "act:laporan" | "act:rekapabsen",
  periodMonth: string,
  extraButtons?: Array<{ label: string; data: string }>
): InlineKeyboard {
  const prevMonth = shiftMonthPeriod(periodMonth, -1);
  const nextMonth = shiftMonthPeriod(periodMonth, 1);

  const kb = new InlineKeyboard()
    .text(`◀️ ${prevMonth}`, `${actionPrefix}:${prevMonth}`)
    .text(`${nextMonth} ▶️`, `${actionPrefix}:${nextMonth}`)
    .row();

  if (extraButtons && extraButtons.length > 0) {
    for (const btn of extraButtons) {
      kb.text(btn.label, btn.data);
    }
    kb.row();
  }

  kb.text("🔙 Menu Utama", "act:dashboard");
  return kb;
}

/**
 * Wizard Atur Anggaran - Step 1: Pilih Kategori Pengeluaran
 */
export function getBudgetCategoryKeyboard(
  categories: Array<{ id: number; name: string; emoji: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  let col = 0;
  for (const cat of categories) {
    keyboard.text(`${cat.emoji} ${cat.name}`, `flow:bg:cat:${cat.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }
  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Kembali", "act:budget");
  return keyboard;
}

/**
 * Wizard Atur Anggaran - Step 2: Pilih Batas Nominal Anggaran Bulanan (+ Opsi Hapus Anggaran)
 */
export function getBudgetAmountKeyboard(catId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text("Rp300.000", `flow:bg:save:${catId}:300000`)
    .text("Rp500.000", `flow:bg:save:${catId}:500000`)
    .row()
    .text("Rp1.000.000", `flow:bg:save:${catId}:1000000`)
    .text("Rp1.500.000", `flow:bg:save:${catId}:1500000`)
    .row()
    .text("Rp2.000.000", `flow:bg:save:${catId}:2000000`)
    .text("Rp3.000.000", `flow:bg:save:${catId}:3000000`)
    .row()
    .text("✏️ Masukkan Angka Bebas", `flow:bg:custom:${catId}`)
    .text("🗑️ Hapus Batas", `flow:bg:save:${catId}:0`)
    .row()
    .text("🔙 Kembali", "flow:bg:start");
}

/**
 * Keyboard Menu Pengaturan (/pengaturan)
 */
export function getSettingsKeyboard(
  morningEnabled: boolean,
  nightEnabled: boolean
): InlineKeyboard {
  return new InlineKeyboard()
    .text("💳 Ubah Dompet Default", "flow:set:wallet")
    .row()
    .text(
      `🌅 Pengingat Pagi: ${morningEnabled ? "ON ✅" : "OFF 🔕"}`,
      "flow:set:toggle_morning"
    )
    .text("📅 Ubah Hari Pengingat", "flow:set:cycle_days")
    .row()
    .text(
      `🌙 Rekap Malam: ${nightEnabled ? "ON ✅" : "OFF 🔕"}`,
      "flow:set:toggle_night"
    )
    .text("🏷️ Tambah Kategori", "flow:set:addcat")
    .row()
    .text("🔙 Menu Utama", "act:dashboard");
}
