FROM node:24-alpine

# Chromium — печать договоров, актов и квитанций в PDF (src/docs/pdf.js).
# Шрифты (латиница, кириллица, тайский) встроены в сами документы — assets/fonts
# Сервер пакетов Alpine иногда отвечает ошибкой (TLS) — пробуем ещё раз, а не роняем всю выкатку
RUN for i in 1 2 3 4 5; do \
      apk add --no-cache chromium font-dejavu && exit 0; \
      echo "apk: не скачалось, попытка $i из 5 — повтор через $((i * 10)) с"; sleep $((i * 10)); \
    done; exit 1

WORKDIR /app
ENV NODE_ENV=production
ENV CHROMIUM_PATH=/usr/bin/chromium-browser

COPY package.json package-lock.json ./
# Зависимости — строго по package-lock.json; чужие скрипты при установке не запускаем
RUN npm ci --omit=dev --ignore-scripts

COPY assets ./assets
COPY src ./src

# Папки для базы SQLite (том bot_data) и фото с сайта сотрудников (том
# site_uploads), доступные пользователю node; /tv-media — ролик и музыка телевизора (том tv_media)
RUN mkdir -p /data /uploads /tv-media && chown node:node /data /uploads /tv-media

USER node
EXPOSE 3000
CMD ["node", "src/index.js"]
