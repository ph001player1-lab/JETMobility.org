import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from '../config.js';
import { HttpError } from '../http.js';

const run = promisify(execFile);
const model = path.join(config.dataDir, 'speech', 'ggml-base.bin');
// Published checksum of the multilingual base weights in whisper.cpp v1.7.6 models/README.md.
const expected = '465707469ff3a37a2b9b8d8f89f2f99de7299dac';
async function verified(file) {
  const hash = createHash('sha1');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === expected;
}
async function prepareModel() {
  await fs.mkdir(path.dirname(model), { recursive: true });
  try {
    if (await verified(model)) return model;
    throw new Error('speech_model_checksum');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const tmp = model + '.' + randomUUID();
  try {
    const res = await fetch('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin', {
      signal: AbortSignal.timeout(180000),
    });
    if (!res.ok) throw new HttpError(503, 'speech_model_unavailable');
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp, { flags: 'wx' }));
    if (!(await verified(tmp))) throw new Error('speech_model_checksum');
    await fs.rename(tmp, model);
    return model;
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
let ready,
  queue = Promise.resolve(),
  waiting = 0;
export async function transcribe(wav, dir) {
  if (waiting >= 4) throw new HttpError(429, 'speech_busy');
  waiting++;
  const job = queue.then(async () => {
    ready ||= prepareModel().catch((err) => {
      ready = null;
      throw err;
    });
    const output = path.join(dir, 'transcript');
    await run(
      'whisper-cli',
      ['-m', await ready, '-f', wav, '-l', 'auto', '-t', '2', '-otxt', '-of', output],
      { timeout: 180000 },
    );
    return (await fs.readFile(output + '.txt', 'utf8')).trim().slice(0, 12000);
  });
  queue = job.catch(() => {});
  try {
    return await job;
  } finally {
    waiting--;
  }
}
