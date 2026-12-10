/**
 * Правки сообщений «нового вида»: WhatsApp присылает исправленный текст зашифрованным (secretEncryptedMessage).
 * Ключ — из секрета исходного сообщения (messageSecret), его id, отправителя исходного и отправителя правки:
 * HKDF-SHA256(секрет, info = id + отправитель исходного + отправитель правки + «Message Edit»), AES-256-GCM.
 * Какой вид адреса отправителя (телефон или внутренний номер @lid) брал WhatsApp — заранее неизвестно,
 * поэтому пробуем все варианты: неверный ключ GCM отвергает сам (проверка подлинности), ошибки не будет.
 */
import crypto from 'node:crypto';

export const MESSAGE_EDIT = 'Message Edit';

/** Адрес без устройства: «123:5@s.whatsapp.net» → «123@s.whatsapp.net» */
export function bareJid(jid) {
  const [user, server] = String(jid || '').split('@');
  if (!user || !server) return '';
  return `${user.split(':')[0]}@${server}`;
}

export function secretKey(secret, origId, origSender, modSender, useCase = MESSAGE_EDIT) {
  const info = Buffer.from(`${origId}${bareJid(origSender)}${bareJid(modSender)}${useCase}`);
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret), Buffer.alloc(0), info, 32));
}

function gcmOpen(key, iv, payload, aad) {
  const data = Buffer.from(payload);
  if (data.length <= 16) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv));
    if (aad) decipher.setAAD(aad);
    decipher.setAuthTag(data.subarray(data.length - 16));
    return Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
  } catch {
    return null;
  }
}

/**
 * Расшифровать: senders — все известные адреса автора (исходного сообщения и правки; телефон и @lid).
 * Вернёт байты (сообщение WhatsApp) или null, если ни один вариант не подошёл
 */
export function openSecret({ secret, origId, senders, payload, iv, useCase = MESSAGE_EDIT }) {
  if (!secret || !origId || !payload || !iv) return null;
  const list = [...new Set((senders || []).map(bareJid).filter(Boolean))];
  for (const orig of list) {
    for (const mod of list) {
      const key = secretKey(secret, origId, orig, mod, useCase);
      for (const aad of [null, Buffer.from(`${origId}\u0000${mod}`)]) {
        const plain = gcmOpen(key, iv, payload, aad);
        if (plain) return plain;
      }
    }
  }
  return null;
}

/** Для проверки (тесты): зашифровать так же, как WhatsApp */
export function sealSecret({ secret, origId, origSender, modSender, plain, useCase = MESSAGE_EDIT }) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(secret, origId, origSender, modSender, useCase), iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { iv, payload: Buffer.concat([body, cipher.getAuthTag()]) };
}

/** Секреты недавних сообщений: id → { секрет, адреса автора }; правка приходит в течение 15 минут — держим сутки */
export function secretStore({ ttlMs = 24 * 3600e3, max = 3000, now = () => Date.now() } = {}) {
  const map = new Map();
  const prune = () => {
    const edge = now() - ttlMs;
    for (const [id, v] of map) if (v.at < edge || map.size > max) map.delete(id); else break;
  };
  return {
    put(id, secret, senders) {
      if (!id || !secret?.length) return false;
      map.delete(id);
      map.set(id, { secret: Buffer.from(secret), senders: [...new Set((senders || []).filter(Boolean))], at: now() });
      prune();
      return true;
    },
    get: (id) => map.get(id) || null,
    size: () => map.size,
    toJSON: () => [...map].map(([id, v]) => [id, v.secret.toString('base64'), v.senders, v.at]),
    load(rows) {
      const list = (Array.isArray(rows) ? rows : []).filter(Array.isArray).sort((a, b) => (Number(a[3]) || 0) - (Number(b[3]) || 0));
      for (const [id, b64, senders, at] of list) {
        if (id && b64) map.set(String(id), { secret: Buffer.from(String(b64), 'base64'), senders: Array.isArray(senders) ? senders : [], at: Number(at) || 0 });
      }
      prune();
    }
  };
}

/** Байты расшифрованной правки иногда дополнены случайным хвостом (как обычные сообщения): последний байт — его длина */
export function unpad(buf) {
  const n = buf?.length ? buf[buf.length - 1] : 0;
  return n >= 1 && n <= 16 && n < buf.length ? buf.subarray(0, buf.length - n) : null;
}
