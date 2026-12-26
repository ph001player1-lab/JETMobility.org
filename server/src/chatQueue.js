/**
 * Сообщения одного чата — строго по очереди: следующее начинаем, когда предыдущее
 * обработано (как в WhatsApp-боте). Иначе два быстрых сообщения клиента читают одно
 * и то же состояние разговора и отвечают вперемешку. Разные чаты — параллельно.
 * Изнутри задачи чата ставить в очередь того же чата нельзя: задача ждала бы сама себя (так с 13 по 26.12
 * зависали сообщения сотрудников и агентов в Telegram) — там вызываем сразу.
 */

const tails = new Map();

/** Выполнить task после всех уже начатых задач этого чата; key пустой — сразу */
export function inChatOrder(key, task) {
  if (!key) return Promise.resolve().then(task);
  const run = (tails.get(key) || Promise.resolve()).then(task);
  const tail = run.catch(() => {});
  tails.set(key, tail);
  // Очередь чата опустела — убираем, чтобы карта не росла
  tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
  return run;
}

/** Сколько чатов сейчас с очередью (для проверок) */
export const queuedChats = () => tails.size;
