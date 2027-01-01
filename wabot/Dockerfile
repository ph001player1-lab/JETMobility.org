# WhatsApp-бот для клиентов. Отдельный контейнер: сторонняя библиотека
# WhatsApp Web изолирована от бота и его секретов.
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

# Библиотека WhatsApp у номеров своя: номер компании — эта папка, рабочий телефон — work/ (новее: старая не привязывает
# телефон по коду). Обновлять номер компании без нужды нельзя: на нём переписка с клиентами.
ARG LIB=.
COPY ${LIB}/package.json ${LIB}/package-lock.json ./
# --ignore-scripts: при установке не запускаем чужие скрипты
RUN npm ci --omit=dev --ignore-scripts

COPY src ./src

# Ключи входа WhatsApp и настройки — в томе wabot_data
RUN mkdir -p /data && chown node:node /data

USER node
EXPOSE 3200
CMD ["node", "src/index.js"]
