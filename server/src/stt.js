/**
 * ============================================================================
 * Голосовые сообщения клиентов → текст (на нашем сервере)
 * ============================================================================
 * Клиент прислал голосовое в WhatsApp или Telegram — бот переводит его в текст
 * и отвечает, как на обычное сообщение (обычный бот или ИИ). Текст виден и в
 * переписке во вкладке «Боты» («🎤 …»).
 *
 * Распознаёт сервис stt (папка stt/, модель Whisper на процессоре этого же
 * сервера): голос никуда не уходит, ключи не нужны. Адрес — STT_URL (в
 * docker-compose: http://stt:8000). Сервис недоступен или модель ещё
 * загружается — голосовые, как раньше, пересылаются менеджеру.
 * ============================================================================
 */

const MAX_BYTES = 20 * 1024 * 1024;
// Распознавание на процессоре: минутное голосовое — до минуты; дольше не ждём
const TIMEOUT_MS = 90000;
const base = () => String(process.env.STT_URL || '').replace(/\/+$/, '');

export const sttConfigured = () => Boolean(base());

/** Текст голосового или null (сервиса нет, файл большой, не распознали). lang — язык чата, если известен */
export async function transcribe(buffer, mime = 'audio/ogg', lang = null) {
  if (!sttConfigured() || !buffer?.length || buffer.length > MAX_BYTES) return null;
  const started = Date.now();
  try {
    const response = await fetch(`${base()}/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': String(mime || 'audio/ogg').split(';')[0], ...(lang ? { 'X-Language': String(lang).slice(0, 5) } : {}) },
      body: buffer,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error(`Speech-to-text failed: HTTP ${response.status} ${data.error || ''}`.trim());
      return null;
    }
    const text = String(data.text || '').replace(/\s+/g, ' ').trim();
    console.log(`Speech-to-text: ${data.seconds ?? '?'} s of audio (${data.language || '?'}) → ${text.length} chars in ${Date.now() - started} ms`);
    return text || null;
  } catch (err) {
    console.error('Speech-to-text failed:', err.name === 'TimeoutError' ? 'timeout' : err.message);
    return null;
  }
}

/** Для вкладки «Боты»: сервис на связи, модель загружена? { ready, model, error } или null (недоступен) */
let health = { at: 0, value: null };
export async function sttHealth() {
  if (!sttConfigured()) return null;
  if (Date.now() - health.at < 60000) return health.value;
  let value = null;
  try {
    const response = await fetch(`${base()}/health`, { signal: AbortSignal.timeout(3000) });
    if (response.ok) value = await response.json();
  } catch { /* недоступен */ }
  health = { at: Date.now(), value };
  return value;
}
