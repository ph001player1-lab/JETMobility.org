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

import { HttpError, sendJson, readJson, rateLimiter } from './http.js';
import { count } from './metrics.js';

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
      count('stt', { ok: false, ms: Date.now() - started, error: `HTTP ${response.status} ${data.error || ''}` });
      return null;
    }
    count('stt', { ms: Date.now() - started });
    const text = String(data.text || '').replace(/\s+/g, ' ').trim();
    console.log(`Speech-to-text: ${data.seconds ?? '?'} s of audio (${data.language || '?'}) → ${text.length} chars in ${Date.now() - started} ms`);
    return text || null;
  } catch (err) {
    console.error('Speech-to-text failed:', err.name === 'TimeoutError' ? 'timeout' : err.message);
    count('stt', { ok: false, ms: Date.now() - started, error: err.name === 'TimeoutError' ? 'timeout' : err });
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

/*
 * 🎙 в портале сотрудников (помощник, переписка с клиентом): на телефоне голос
 * записывает браузер, а текст получаем здесь — тем же Whisper, что и голосовые клиентов.
 */
const VOICE_JSON_BYTES = 8 * 1024 * 1024;   // ~ минута речи в base64 с большим запасом
const voiceLimiter = rateLimiter(60 * 1000, 20);
const VOICE_LANGS = ['ru', 'en', 'th'];

/** POST /api/staff/voice { audio: base64, mime, lang } → { text } («» — ничего не разобрали) */
export async function staffVoice(staff, req, res) {
  if (!sttConfigured()) throw new HttpError(503, 'stt_off');
  if (!voiceLimiter.hit(staff.email)) throw new HttpError(429, 'too_many_requests');
  const body = await readJson(req, VOICE_JSON_BYTES);
  const mime = String(body.mime || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (!/^audio\/[a-z0-9.+-]{2,20}$/.test(mime)) throw new HttpError(400, 'bad_audio');
  const audio = Buffer.from(String(body.audio || ''), 'base64');
  if (audio.length < 1000) throw new HttpError(400, 'too_short');
  const health = await sttHealth();
  if (!health?.ready) throw new HttpError(503, health ? 'stt_loading' : 'stt_down');
  const text = await transcribe(audio, mime, VOICE_LANGS.includes(body.lang) ? body.lang : null);
  sendJson(res, 200, { text: text || '' });
}
