// Для тестов, которым нужна база: пустая временная папка данных до загрузки модулей сервера
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function tempDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-test-'));
  process.env.DATA_DIR = dir;
  process.env.UPLOADS_DIR = path.join(dir, 'uploads');
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
