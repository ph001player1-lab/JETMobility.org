/**
 * ============================================================================
 * Голосовые сообщения клиентов → текст (внешний сервис распознавания речи)
 * ============================================================================
 * Клиент прислал голосовое в WhatsApp или Telegram — бот переводит его в текст
 * и отвечает, как на обычное сообщение (обычный бот или ИИ). Текст виден и в
 * переписке во вкладке «Боты» («🎤 …»).
 *
 * Сервис — любой с API «audio/transcriptions» как у OpenAI (OpenAI, Groq и др.):
 *   STT_API_KEY — ключ (bash /opt/kokon/app/deploy/set-secret.sh STT_API_KEY)
 *   STT_API_URL — адрес (по умолчанию OpenAI)
 *   STT_MODEL   — модель (по умолчанию gpt-4o-mini-transcribe)
 * Ключа нет — голосовые, как раньше, пересылаются менеджеру.
 * ============================================================================
 */

const DEFAULT_URL = 'https://api.openai.com/v1/audio/transcriptions';
const DEFAULT_MODEL = 'gpt-4o-mini-transcribe';
const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 40000;
const EXT = { 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/webm': 'webm', 'audio/x-m4a': 'm4a' };

export const sttConfigured = () => Boolean(process.env.STT_API_KEY);

/** Текст голосового или null (нет ключа, слишком большое, ошибка сервиса) */
export async function transcribe(buffer, mime = 'audio/ogg') {
  if (!sttConfigured() || !buffer?.length || buffer.length > MAX_BYTES) return null;
  const type = String(mime || 'audio/ogg').split(';')[0].trim().toLowerCase();
  const form = new FormData();
  form.set('file', new Blob([buffer], { type }), `voice.${EXT[type] || 'ogg'}`);
  form.set('model', process.env.STT_MODEL || DEFAULT_MODEL);
  form.set('response_format', 'json');
  const started = Date.now();
  try {
    const response = await fetch(process.env.STT_API_URL || DEFAULT_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.STT_API_KEY}` },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error(`Speech-to-text failed: HTTP ${response.status} ${data?.error?.message || ''}`.trim());
      return null;
    }
    const text = String(data.text || '').replace(/\s+/g, ' ').trim();
    console.log(`Speech-to-text: ${Math.round(buffer.length / 1024)} KB → ${text.length} chars (${Date.now() - started} ms)`);
    return text || null;
  } catch (err) {
    console.error('Speech-to-text failed:', err.name === 'TimeoutError' ? 'timeout' : err.message);
    return null;
  }
}
