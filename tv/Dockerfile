# Ролик, музыка и фото для телевизора в офисе (/tv): один раз скачать, собрать и выйти (make.js).
# Ничего не слушает и ключей не знает; готовое складывает в том tv_media, раздаёт его бот.
FROM node:24-alpine
# Сервер пакетов Alpine иногда отвечает ошибкой (TLS) — пробуем ещё раз, а не роняем всю выкатку
RUN for i in 1 2 3 4 5; do \
      apk add --no-cache ffmpeg && exit 0; \
      echo "apk: не скачалось, попытка $i из 5 — повтор через $((i * 10)) с"; sleep $((i * 10)); \
    done; exit 1
WORKDIR /app
COPY package.json make.js media.json ./
RUN mkdir -p /media && chown node:node /media
USER node
CMD ["node", "make.js"]
