import { config } from '../config.js';
import { tg } from '../telegram/api.js';
import { helperAttachment } from './helper.js';
import { event } from './store.js';

const max = 12 * 1024 * 1024;
async function download(url, headers = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30000), redirect: 'error' });
  if (!response.ok || Number(response.headers.get('content-length')) > max)
    throw new Error('file_unavailable');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw new Error('file_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('base64');
}
export function telegramAttachment(msg) {
  const a = msg.photo?.at(-1) || msg.document || msg.video || msg.voice || msg.audio;
  if (!a) return null;
  const mime = a.mime_type || (msg.photo ? 'image/jpeg' : 'application/octet-stream');
  return {
    name: a.file_name || mime,
    load: async () => {
      if (a.file_size > max) throw new Error('file_too_large');
      const f = await tg('getFile', { file_id: a.file_id });
      return {
        mime,
        name: a.file_name || mime,
        data: await download(
          config.telegram.apiBase + '/file/bot' + config.telegram.token + '/' + f.file_path,
        ),
      };
    },
  };
}
export function kapsoAttachment(msg) {
  const a = msg[msg.type];
  if (!a?.id) return null;
  return {
    name: a.filename || msg.type,
    load: async () => {
      const headers = { 'X-API-Key': config.whatsapp.apiKey };
      const res = await fetch(config.whatsapp.apiBase + '/' + encodeURIComponent(a.id), {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error('file_unavailable');
      const meta = await res.json(),
        url = new URL(meta.url);
      if (meta.file_size > max || url.protocol !== 'https:') throw new Error('file_unavailable');
      const same = url.origin === new URL(config.whatsapp.apiBase).origin;
      if (!same && !['lookaside.fbsbx.com', 'lookaside.facebook.com'].includes(url.hostname))
        throw new Error('media_host_unknown');
      return {
        mime: a.mime_type || meta.mime_type,
        name: a.filename || msg.type,
        data: await download(url, same ? headers : {}),
      };
    },
  };
}
export async function captureFile(t, attachment) {
  if (!attachment) return {};
  try {
    const f = await helperAttachment(t, await attachment.load());
    return { file: f.id, filename: f.name };
  } catch {
    event(t.id, 'system', 'Вложение недоступно', attachment.name || 'Файл', 'failed');
    return { filename: attachment.name };
  }
}
