# Распознавание голосовых клиентов на нашем сервере (без внешних сервисов):
# Whisper (faster-whisper, int8 на процессоре). Модель скачивается при первом
# запуске в том stt_models и дальше берётся оттуда.
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_PROGRESS_BARS=1 HF_HOME=/models/.hf
WORKDIR /app
# Папка модели — для пользователя nobody (том stt_models создаётся с этими правами)
RUN mkdir -p /models && chown nobody /models
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY server.py .
USER nobody
CMD ["python", "server.py"]
