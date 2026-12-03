import { Keyboard, InlineKeyboard } from "grammy";
import { getWalletIcon, formatCompactRupiah } from "../lib/format.js";
import { shiftMonthPeriod } from "../lib/date.js";
import { PaydayAllocationInput } from "../lib/payday-math.js";

/**
 * Menu keyboard bawah yang ringkas (4 tombol dalam 2 baris — bersih di layar HP)
 */
export function getMainMenuKeyboard(): Keyboard {
  return new Keyboard()
    .text("🚗 Absen Kerja")
    .text("💸 Catat Uang")
    .row()
    .text("👨‍👩‍👧 Keluarga")
    .text("💳 Saldo & Gaji")
    .resized()
    .persistent();
}

/**
 * Dashboard Menu Utama yang ringkas (6 tombol dalam 3 baris)
 */
export function getDashboardKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("🚗 Absen Hari Ini", "act:absen_menu")
    .text("💸 Catat Uang", "flow:catat:start")
    .row()
    .text("👨‍👩‍👧 Ringkasan Keluarga", "act:keluarga")
    .text("💳 Saldo & Kas", "act:saldo")
    .row()
    .text("💰 Gaji & Tabungan", "act:gaji_hub")
    .text("📊 Rekap & Pengaturan", "act:more");
}

/**
 * Submenu ringkas: Rekap & Pengaturan (memuat fitur sekunder agar layar utama tetap bersih)
 */
export function getMoreMenuKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("📊 Ringkasan Hari Ini", "act:hariini")
    .text("🧾 Riwayat & Hapus", "act:riwayat")
    .row()
    .text("📈 Laporan Bulanan", "act:laporan")
    .text("🎯 Anggaran Kategori", "act:budget")
    .row()
    .text("📁 Unduh Excel/CSV", "act:export")
    .text("⚙️ Pengaturan", "act:settings")
    .row()
    .text("🔄 Refresh Dashboard", "act:dashboard");
}

/**
 * Menu Absensi Kerja Ringkas (1 layar untuk Berangkat, Tidak Masuk, & Kalender/Susulan)
 */
export function getAbsenMenuKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("✅ Berangkat Kerja", "act:berangkat")
    .text("🏖️ Tidak Masuk", "act:tidak_masuk")
    .row()
    .text("📅 Kalender & Absen Susulan", "act:rekapabsen")
    .row()
    .text("🔙 Dashboard Utama", "act:dashboard");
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
    .text("🔙 Kembali", "act:absen_menu");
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
    .text(
      `⏮️ Kemarin (${yesterday.slice(8, 10)}/${yesterday.slice(5, 7)})`,
      `flow:abs:pick:${yesterday}`
    )
    .text(
      `⏪ 2 Hari Lalu (${twoDaysAgo.slice(8, 10)}/${twoDaysAgo.slice(5, 7)})`,
      `flow:abs:pick:${twoDaysAgo}`
    )
    .row()
    .text("✏️ Pilih Tanggal Lain (Ketik Tgl)", "flow:abs:custom")
    .row()
    .text("🔙 Kembali ke Kalender", "act:rekapabsen");
}

/**
 * Inline keyboard konfirmasi cepat ongkos setelah absen berangkat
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
 * Alur Catat Uang 2 Langkah - Step 1: Langsung pilih Kategori (Gabungan Keluarga paling atas + switch Keluar/Masuk)
 */
export function getQuickCategoryKeyboard(
  type: "expense" | "income",
  cats: Array<{ id: number; name: string; emoji: string; isShared?: boolean }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();

  let col = 0;
  for (const cat of cats) {
    const label = cat.isShared
      ? `👨‍👩‍👧 ${cat.emoji} ${cat.name}`
      : `${cat.emoji} ${cat.name}`;
    keyboard.text(label, `flow:catat:cat:${type}:${cat.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }

  if (col % 2 !== 0) keyboard.row();

  if (type === "expense") {
    keyboard.text("🟢 Ganti ke Pemasukan", "flow:catat:type:income");
  } else {
    keyboard.text("🔴 Ganti ke Pengeluaran", "flow:catat:type:expense");
  }
  keyboard.text("🔙 Dashboard", "act:dashboard");

  return keyboard;
}

/**
 * Alur Catat Uang 2 Langkah - Step 2: Pilih Nominal Cepat (langsung simpan!) ATAU Nominal & Catatan Bebas
 */
export function getQuickAmountKeyboard(type: string, catId: number): InlineKeyboard {
  if (type === "income") {
    return new InlineKeyboard()
      .text("Rp250.000", `flow:catat:qsave:${type}:${catId}:250000`)
      .text("Rp500.000", `flow:catat:qsave:${type}:${catId}:500000`)
      .row()
      .text("Rp1.000.000", `flow:catat:qsave:${type}:${catId}:1000000`)
      .text("Rp2.000.000", `flow:catat:qsave:${type}:${catId}:2000000`)
      .row()
      .text("Rp3.000.000", `flow:catat:qsave:${type}:${catId}:3000000`)
      .text("Rp5.000.000", `flow:catat:qsave:${type}:${catId}:5000000`)
      .row()
      .text("✏️ Nominal & Catatan Bebas", `flow:catat:custom:${type}:${catId}`)
      .row()
      .text("🔙 Ganti Kategori", `flow:catat:type:${type}`);
  }

  return new InlineKeyboard()
    .text("Rp10.000", `flow:catat:qsave:${type}:${catId}:10000`)
    .text("Rp15.000", `flow:catat:qsave:${type}:${catId}:15000`)
    .text("Rp20.000", `flow:catat:qsave:${type}:${catId}:20000`)
    .row()
    .text("Rp25.000", `flow:catat:qsave:${type}:${catId}:25000`)
    .text("Rp35.000", `flow:catat:qsave:${type}:${catId}:35000`)
    .text("Rp50.000", `flow:catat:qsave:${type}:${catId}:50000`)
    .row()
    .text("Rp100.000", `flow:catat:qsave:${type}:${catId}:100000`)
    .text("Rp200.000", `flow:catat:qsave:${type}:${catId}:200000`)
    .text("Rp500.000", `flow:catat:qsave:${type}:${catId}:500000`)
    .row()
    .text("✏️ Nominal & Catatan Bebas", `flow:catat:custom:${type}:${catId}`)
    .row()
    .text("🔙 Ganti Kategori", `flow:catat:type:${type}`);
}

/**
 * Keyboard Onboarding Keluarga (jika belum tergabung ke keluarga)
 */
export function getFamilyOnboardingKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("👨 Buat Keluarga (Saya Suami)", "flow:fam:create:suami")
    .row()
    .text("👩 Buat Keluarga (Saya Istri)", "flow:fam:create:istri")
    .row()
    .text("🔗 Gabung Pakai Kode Undang", "flow:fam:join")
    .row()
    .text("🔙 Dashboard Utama", "act:dashboard");
}

/**
 * Keyboard Menu Ringkasan Keluarga (navigasi bulan + aksi cepat keluarga)
 */
export function getFamilyOverviewKeyboard(periodMonth: string): InlineKeyboard {
  const prev = shiftMonthPeriod(periodMonth, -1);
  const next = shiftMonthPeriod(periodMonth, 1);

  return new InlineKeyboard()
    .text("🤝 Setor Kas Keluarga", "flow:kas:start")
    .text("➕ Kategori Gabungan", "flow:fam:addcat")
    .row()
    .text(`◀️ ${prev}`, `act:keluarga:${prev}`)
    .text(`${next} ▶️`, `act:keluarga:${next}`)
    .row()
    .text("💑 Undang / Kelola Keluarga", "flow:fam:manage")
    .text("🔙 Dashboard", "act:dashboard");
}

/**
 * Keyboard Kelola Keluarga (Undang Pasangan, Ganti Peran Suami/Istri)
 */
export function getFamilyManageKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("🔗 Buat Link Undang Pasangan", "flow:fam:invite")
    .row()
    .text("👨 Set Peran: Suami", "flow:fam:role:suami")
    .text("👩 Set Peran: Istri", "flow:fam:role:istri")
    .row()
    .text("🔙 Kembali ke Keluarga", "act:keluarga");
}

/**
 * Wizard Setor Kas Keluarga - Step 1: Pilih Pos Alokasi Sumber Pribadi
 */
export function getContributeKasWalletKeyboard(
  personalWallets: Array<{ id: number; name: string; type: string; emoji?: string }>
): InlineKeyboard {
  const kb = new InlineKeyboard();
  let col = 0;
  for (const w of personalWallets) {
    kb.text(`${getWalletIcon(w.type, w.emoji)} ${w.name}`, `flow:kas:from:${w.id}`);
    col++;
    if (col % 2 === 0) kb.row();
  }
  if (col % 2 !== 0) kb.row();
  kb.text("🔙 Batal", "act:keluarga");
  return kb;
}

/**
 * Wizard Setor Kas Keluarga - Step 2: Pilih Nominal Patungan
 */
export function getContributeKasAmountKeyboard(fromWalletId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text("Rp100.000", `flow:kas:exec:${fromWalletId}:100000`)
    .text("Rp250.000", `flow:kas:exec:${fromWalletId}:250000`)
    .row()
    .text("Rp500.000", `flow:kas:exec:${fromWalletId}:500000`)
    .text("Rp1.000.000", `flow:kas:exec:${fromWalletId}:1000000`)
    .row()
    .text("✏️ Nominal Setoran Lain", `flow:kas:custom:${fromWalletId}`)
    .row()
    .text("🔙 Pilih Dompet Lain", "flow:kas:start");
}

/**
 * Hub Gaji & Tabungan
 */
export function getGajiTabunganHubKeyboard(
  estimatedSalary: number,
  periodMonth: string
): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (estimatedSalary > 0) {
    kb.text(
      `💸 Terima & Bagi Gaji`,
      `flow:split:preview:${estimatedSalary}:${periodMonth}`
    )
      .text("🎯 Kelola Tabungan", "act:tabungan")
      .row();
  } else {
    kb.text("🎯 Kelola Tabungan", "act:tabungan")
      .text("💸 Bagi Gaji Manual", "flow:split:custom_amt")
      .row();
  }

  kb.text("🎛️ Atur Pos Gajian (%)", "flow:split:config")
    .text("⚙️ Profil & Potongan Gaji", "act:gaji")
    .row()
    .text("🔙 Dashboard Utama", "act:dashboard");

  return kb;
}

/**
 * Keyboard Daftar Target Tabungan (Keluarga & Pribadi)
 */
export function getSavingGoalsKeyboard(
  goals: Array<{ id: number; name: string; emoji: string; isShared: boolean }>,
  hasHousehold: boolean
): InlineKeyboard {
  const kb = new InlineKeyboard();

  for (const g of goals) {
    const scopeIcon = g.isShared ? "👨‍👩‍👧 " : "";
    kb.text(`➕ Setor: ${scopeIcon}${g.emoji} ${g.name}`, `flow:goal:dep:${g.id}`).row();
  }

  if (hasHousehold) {
    kb.text("✨ Target Keluarga Baru", "flow:goal:new:shared")
      .text("✨ Target Pribadi Baru", "flow:goal:new:personal")
      .row();
  } else {
    kb.text("✨ Buat Target Tabungan Baru", "flow:goal:new:personal").row();
  }

  if (goals.length > 0) {
    kb.text("➖ Tarik / Hapus Target", "flow:goal:manage").row();
  }

  kb.text("🔙 Gaji & Tabungan", "act:gaji_hub").text("🏠 Menu", "act:dashboard");
  return kb;
}

/**
 * Keyboard Nominal Setor Target Tabungan
 */
export function getSavingDepositAmountKeyboard(goalId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text("Rp50.000", `flow:goal:dexec:${goalId}:50000`)
    .text("Rp100.000", `flow:goal:dexec:${goalId}:100000`)
    .row()
    .text("Rp250.000", `flow:goal:dexec:${goalId}:250000`)
    .text("Rp500.000", `flow:goal:dexec:${goalId}:500000`)
    .row()
    .text("Rp1.000.000", `flow:goal:dexec:${goalId}:1000000`)
    .text("✏️ Nominal Lain", `flow:goal:dcustom:${goalId}`)
    .row()
    .text("🔙 Kembali ke Tabungan", "act:tabungan");
}

/**
 * Keyboard Pengaturan Pos Bagi Gajian (Fokus Mode Manual Rupiah + Kelola per Pos + Opsi Preset Persen)
 */
export function getPaydayConfigKeyboard(allocations: PaydayAllocationInput[]): InlineKeyboard {
  const kb = new InlineKeyboard();

  for (const a of allocations) {
    if (!a.id) continue;
    const type = a.allocationType || "percent";
    const badge =
      type === "fixed"
        ? formatCompactRupiah(a.fixedAmount || 0)
        : type === "remainder"
        ? "Sisa"
        : `${a.percentage}%`;
    kb.text(`✏️ ${a.emoji} ${a.name} (${badge})`, `flow:split:item:${a.id}`).row();
  }

  kb.text("➕ Tambah 1 Pos Manual", "flow:split:add")
    .text("✏️ Ketik Semua Sekaligus", "flow:split:custom_pos")
    .row()
    .text("📊 Pakai Template Persen (%)", "flow:split:presets")
    .text("🔙 Kembali", "act:gaji_hub");

  return kb;
}

/**
 * Keyboard Edit 1 Pos Gajian (Ubah Nominal/Sisa, Ganti Dompet, Kaitkan Tabungan, Hapus)
 */
export function getEditPaydayItemKeyboard(
  itemId: number,
  hasGoalLinked: boolean
): InlineKeyboard {
  return new InlineKeyboard()
    .text("💵 Ubah Nominal / Sisa", `flow:split:item_amt:${itemId}`)
    .row()
    .text("💳 Ganti Pos Tujuan", `flow:split:item_wal:${itemId}`)
    .text(hasGoalLinked ? "🎯 Ubah Tabungan" : "🎯 Kaitkan Tabungan", `flow:split:item_goal:${itemId}`)
    .row()
    .text("🗑️ Hapus Pos Ini", `flow:split:item_del:${itemId}`)
    .text("🔙 Daftar Pos", "flow:split:config");
}

/**
 * Submenu Template Persen (%) Opsional
 */
export function getPaydayPresetKeyboard(hasHousehold: boolean): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (hasHousehold) {
    kb.text("🏠 40% Kas Keluarga / 40% Pribadi / 20% Tabungan", "flow:split:preset:family_40_40_20").row();
  }
  kb.text("📊 50% Pokok / 30% Harian / 20% Tabungan", "flow:split:preset:50_30_20")
    .row()
    .text("🛡️ 60% Pokok / 20% Harian / 20% Tabungan", "flow:split:preset:60_20_20")
    .row()
    .text("🔙 Kembali ke Atur Pos", "flow:split:config");
  return kb;
}

/**
 * Wizard Sesuaikan Saldo - Step 1: Pilih Pos Alokasi (termasuk Kas Keluarga)
 */
export function getAdjustWalletSelectKeyboard(
  wallets: Array<{ id: number; name: string; type: string; emoji?: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  let col = 0;
  for (const w of wallets) {
    keyboard.text(`${getWalletIcon(w.type, w.emoji)} ${w.name}`, `flow:adj:w:${w.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }
  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Kembali ke Saldo", "act:saldo");
  return keyboard;
}

/**
 * Wizard Sesuaikan Saldo - Step 2: Pilih Saldo Baru / Custom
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
    .text("🔙 Pilih Pos Lain", "flow:adj:start");
}

/**
 * Wizard Pindah Saldo Antar Pos - Step 1: Pilih Pos Asal
 */
export function getTransferFromKeyboard(
  wallets: Array<{ id: number; name: string; type: string; emoji?: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  let col = 0;
  for (const w of wallets) {
    keyboard.text(`${getWalletIcon(w.type, w.emoji)} ${w.name}`, `flow:tr:from:${w.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }
  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Batal", "act:saldo");
  return keyboard;
}

/**
 * Wizard Pindah Saldo Antar Pos - Step 2: Pilih Pos Tujuan
 */
export function getTransferToKeyboard(
  fromId: number,
  wallets: Array<{ id: number; name: string; type: string; emoji?: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  let col = 0;
  for (const w of wallets) {
    if (w.id === fromId) continue;
    keyboard.text(`${getWalletIcon(w.type, w.emoji)} ${w.name}`, `flow:tr:to:${fromId}:${w.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }
  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Kembali", "flow:tr:start");
  return keyboard;
}

/**
 * Menu Kelola Pos Alokasi Uang (Tambah, Ubah Nama/Emoji, Jadikan Default, Arsipkan)
 */
export function getManageWalletsKeyboard(
  personalWallets: Array<{ id: number; name: string; type: string; emoji?: string }>,
  defaultWalletId?: number | null
): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const w of personalWallets) {
    const defBadge = w.id === defaultWalletId ? " ⭐" : "";
    kb.text(
      `✏️ ${getWalletIcon(w.type, w.emoji)} ${w.name}${defBadge}`,
      `flow:wal:item:${w.id}`
    ).row();
  }
  kb.text("➕ Tambah Pos Alokasi Baru", "flow:wal:add")
    .row()
    .text("🔙 Kembali ke Saldo", "act:saldo");
  return kb;
}

/**
 * Detail Edit 1 Pos Alokasi Pribadi
 */
export function getEditWalletDetailKeyboard(
  walletId: number,
  isDefault: boolean
): InlineKeyboard {
  const kb = new InlineKeyboard()
    .text("✏️ Ubah Nama & Emoji", `flow:wal:rename:${walletId}`)
    .row();
  if (!isDefault) {
    kb.text("⭐ Jadikan Pos Default", `flow:wal:default:${walletId}`).row();
  }
  kb.text("🗑️ Arsipkan / Hapus Pos", `flow:wal:del:${walletId}`)
    .text("🔙 Daftar Pos", "flow:wal:manage");
  return kb;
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
 * Pilihan Potongan Rutin Bulanan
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
    .text("🔙 Kembali", "act:gaji");
}

/**
 * Inline keyboard aksi cepat setelah transaksi dicatat (Ganti Dompet, Ganti Kategori, Undo)
 */
export function getTransactionActionKeyboard(transactionId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text("💳 Ganti Pos Alokasi", `tx:chwal:${transactionId}`)
    .text("📂 Ganti Kategori", `tx:chcat:${transactionId}`)
    .row()
    .text("🗑️ Hapus (Undo)", `tx:delete:${transactionId}`)
    .text("💸 Catat Lagi", "flow:catat:start")
    .text("🏠 Menu", "act:dashboard");
}

/**
 * Keyboard daftar transaksi terakhir untuk hapus cepat per nomor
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
  kb.text("💸 Catat Baru", "flow:catat:start").text("🔙 Menu", "act:dashboard");
  return kb;
}

/**
 * Navigasi bulan untuk Laporan & Rekap Absen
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

  kb.text("🔙 Dashboard", "act:dashboard");
  return kb;
}

/**
 * Wizard Atur Anggaran - Step 1: Pilih Kategori Pengeluaran
 */
export function getBudgetCategoryKeyboard(
  cats: Array<{ id: number; name: string; emoji: string }>
): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  let col = 0;
  for (const cat of cats) {
    keyboard.text(`${cat.emoji} ${cat.name}`, `flow:bg:cat:${cat.id}`);
    col++;
    if (col % 2 === 0) keyboard.row();
  }
  if (col % 2 !== 0) keyboard.row();
  keyboard.text("🔙 Kembali", "act:budget");
  return keyboard;
}

/**
 * Wizard Atur Anggaran - Step 2: Pilih Batas Nominal Anggaran Bulanan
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
    .text("✏️ Angka Bebas", `flow:bg:custom:${catId}`)
    .text("🗑️ Hapus Batas", `flow:bg:save:${catId}:0`)
    .row()
    .text("🔙 Kembali", "flow:bg:start");
}

/**
 * Keyboard Menu Pengaturan (/pengaturan)
 */
export function getSettingsKeyboard(
  morningEnabled: boolean,
  nightEnabled: boolean,
  partnerNotifyEnabled: boolean
): InlineKeyboard {
  return new InlineKeyboard()
    .text("💳 Ubah Pos Default", "flow:set:wallet")
    .text("🏷️ Tambah Kategori", "flow:set:addcat")
    .row()
    .text(
      `💑 Info Pasangan: ${partnerNotifyEnabled ? "ON ✅" : "OFF 🔕"}`,
      "flow:set:toggle_partner"
    )
    .row()
    .text(
      `🌅 Pengingat Absen: ${morningEnabled ? "ON ✅" : "OFF 🔕"}`,
      "flow:set:toggle_morning"
    )
    .text("📅 Hari Absen", "flow:set:cycle_days")
    .row()
    .text(
      `🌙 Rekap Malam: ${nightEnabled ? "ON ✅" : "OFF 🔕"}`,
      "flow:set:toggle_night"
    )
    .text("🔙 Menu Utama", "act:dashboard");
}
