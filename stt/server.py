"""
Распознавание голосовых клиентов (WhatsApp, Telegram) на нашем сервере.

Бот присылает аудио (ogg/opus, mp3, m4a…) — в ответ текст. Голос никуда не
уходит: модель Whisper работает здесь же, на процессоре (faster-whisper, int8).
Порт наружу не открыт — к сервису обращается только бот внутри Docker.

  GET  /health      — {ready, model, error}: модель загружена?
  POST /transcribe  — тело: аудио; X-Language: язык чата (ru/en/th/zh), если известен
                      → {text, language, seconds, ms}

Модель — STT_MODEL (по умолчанию small; точнее — medium, но втрое медленнее).
Скачивается при первом запуске в /models (том stt_models), потом берётся оттуда.
Одновременно распознаём одно сообщение (остальные ждут) — сервер небольшой.
"""

import io
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio

MODEL_NAME = os.environ.get('STT_MODEL', 'small')
THREADS = int(os.environ.get('STT_THREADS', '2'))
PORT = int(os.environ.get('PORT', '8000'))
MODELS_DIR = os.environ.get('MODELS_DIR', '/models')
MAX_BYTES = 20 * 1024 * 1024
MAX_SECONDS = 600
# Языки бота: если Whisper не уверен в языке, выбираем из них (с учётом языка чата)
BOT_LANGS = ('ru', 'en', 'th', 'zh')
SURE = 0.7

model = None
model_error = None
lock = threading.Lock()


def log(*parts):
    print(time.strftime('%Y-%m-%d %H:%M:%S'), *parts, flush=True)


def load():
    global model, model_error
    started = time.time()
    try:
        log(f'loading model «{MODEL_NAME}» (first start downloads it)…')
        model = WhisperModel(MODEL_NAME, device='cpu', compute_type='int8', cpu_threads=THREADS, download_root=MODELS_DIR)
        log(f'model «{MODEL_NAME}» ready in {time.time() - started:.0f}s')
    except Exception as err:  # noqa: BLE001 — показываем причину в /health
        model_error = str(err)[:300]
        log('model failed to load:', model_error)


def choose(info, hint):
    """Язык речи: Whisper уверен — его выбор; нет — лучший из языков бота (язык чата — с запасом)."""
    if info.language_probability >= SURE:
        return info.language
    table = dict(info.all_language_probs or [])
    best = max(BOT_LANGS, key=lambda code: table.get(code, 0.0))
    if hint in BOT_LANGS and table.get(hint, 0.0) * 2 >= table.get(best, 0.0):
        return hint
    return best


def transcribe(data, hint):
    try:
        audio = decode_audio(io.BytesIO(data), sampling_rate=16000)
    except Exception as err:  # noqa: BLE001 — не аудио или битый файл
        raise ValueError('bad_audio') from err
    seconds = len(audio) / 16000
    if seconds > MAX_SECONDS:
        raise ValueError('too_long')
    with lock:
        started = time.time()
        # Обычно — один проход: Whisper сам определяет язык. Не уверен — ещё раз с выбранным языком
        segments, info = model.transcribe(audio, vad_filter=True, beam_size=1)
        language = choose(info, hint)
        if language != info.language:
            segments, info = model.transcribe(audio, language=language, vad_filter=True, beam_size=1)
        text = ' '.join(s.text.strip() for s in segments).strip()
        ms = int((time.time() - started) * 1000)
    log(f'{seconds:.1f}s of audio → {language}, {len(text)} chars in {ms} ms')
    return {'text': text, 'language': language, 'seconds': round(seconds, 1), 'ms': ms}


class Handler(BaseHTTPRequestHandler):
    def send(self, code, body):
        raw = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == '/health':
            return self.send(200, {'ready': model is not None, 'model': MODEL_NAME, 'error': model_error})
        return self.send(404, {'error': 'not_found'})

    def do_POST(self):
        if self.path.split('?')[0] != '/transcribe':
            return self.send(404, {'error': 'not_found'})
        size = int(self.headers.get('Content-Length') or 0)
        if size <= 0 or size > MAX_BYTES:
            return self.send(413, {'error': 'bad_size'})
        data = self.rfile.read(size)
        if model is None:
            return self.send(503, {'error': 'loading' if model_error is None else 'model_failed'})
        hint = (self.headers.get('X-Language') or '').strip().lower()[:5] or None
        try:
            return self.send(200, transcribe(data, hint))
        except ValueError as err:
            return self.send(400, {'error': str(err) if str(err) in ('bad_audio', 'too_long') else 'bad_audio'})
        except Exception as err:  # noqa: BLE001 — битый файл и т.п.
            log('transcribe failed:', str(err)[:200])
            return self.send(400, {'error': 'bad_audio'})

    def log_message(self, *_args):
        pass


if __name__ == '__main__':
    threading.Thread(target=load, daemon=True).start()
    log(f'stt listening on {PORT}')
    ThreadingHTTPServer(('0.0.0.0', PORT), Handler).serve_forever()
