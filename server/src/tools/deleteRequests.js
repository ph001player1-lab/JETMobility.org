/**
 * Удаление тестовых заявок из базы бота. Запуск на сервере:
 *   docker compose -f /opt/kokon/app/deploy/docker-compose.yml exec bot node src/tools/deleteRequests.js --status taken
 * --status taken — взятые в работу, new — новые. Перед удалением копия
 * заявок сохраняется в /data/deleted-requests-<дата>.json (на всякий случай).
 */

import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import * as db from '../db.js';

const args = process.argv.slice(2);
const status = args[args.indexOf('--status') + 1];
if (!args.includes('--status') || !['new', 'taken'].includes(status)) {
  console.log('Usage: node src/tools/deleteRequests.js --status taken|new');
  process.exit(1);
}

const rows = db.requestsByStatus(status);
if (!rows.length) {
  console.log(`No requests with status "${status}" — nothing to delete.`);
  process.exit(0);
}

const backup = path.join(config.dataDir, `deleted-requests-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
fs.writeFileSync(backup, JSON.stringify(rows, null, 1));
db.deleteRequests(rows.map((r) => r.id));
console.log(`Deleted ${rows.length} request(s): #${rows.map((r) => r.id).join(', #')}`);
console.log(`Backup: ${backup}`);
