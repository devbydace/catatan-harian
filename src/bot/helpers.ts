import { Context, InlineKeyboard } from "grammy";

/**
 * Menjawab callback_query secara aman tanpa melempar error jika query sudah kedaluwarsa
 */
export async function safeAnswerCallback(
  ctx: Context,
  text?: string,
  showAlert: boolean = false
): Promise<void> {
  try {
    await ctx.answerCallbackQuery(
      text ? { text, show_alert: showAlert } : undefined
    );
  } catch {
    // Abaikan error callback query expired ("query is too old")
  }
}

/**
 * Mengedit pesan dengan parse_mode HTML secara aman:
 * - Mengabaikan error "message is not modified" (saat user tap Refresh/tombol dua kali dengan isi sama)
 * - Otomatis fallback ke ctx.reply() bila pesan asli sudah tidak bisa diedit
 */
export async function safeEditMessageHtml(
  ctx: Context,
  html: string,
  replyMarkup?: InlineKeyboard
): Promise<void> {
  try {
    await ctx.editMessageText(html, {
      parse_mode: "HTML",
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  } catch (err: any) {
    const desc = String(err?.description || err?.message || "");
    if (desc.includes("message is not modified")) {
      return;
    }
    if (
      desc.includes("message can't be edited") ||
      desc.includes("message to edit not found")
    ) {
      await ctx.reply(html, {
        parse_mode: "HTML",
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      return;
    }
    throw err;
  }
}
