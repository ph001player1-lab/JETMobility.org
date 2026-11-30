FROM alpine:3.22 AS speech-build
RUN apk add --no-cache git build-base cmake
# CPU-only multilingual speech recognition. Disable host-specific instructions so the image is portable.
RUN git init /src && cd /src && git fetch --depth 1 https://github.com/ggml-org/whisper.cpp.git a8d002cfd879315632a579e73f0148d06959de36 && git checkout --detach FETCH_HEAD && \
    cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DWHISPER_BUILD_TESTS=OFF && \
    cmake --build build --target whisper-cli -j2

FROM node:24-alpine
COPY --from=speech-build /src/build/bin/whisper-cli /usr/local/bin/whisper-cli

# Chromium — печать договоров, актов и квитанций в PDF (src/docs/pdf.js).
# Шрифты (латиница, кириллица, тайский) встроены в сами документы — assets/fonts
RUN apk add --no-cache chromium font-dejavu ffmpeg

WORKDIR /app
ENV NODE_ENV=production
ENV CHROMIUM_PATH=/usr/bin/chromium-browser

COPY package.json package-lock.json ./
# Зависимости — строго по package-lock.json; чужие скрипты при установке не запускаем
RUN npm ci --omit=dev --ignore-scripts

COPY assets ./assets
COPY src ./src

# Папки для базы SQLite (том bot_data) и фото с сайта сотрудников (том
# site_uploads), доступные пользователю node
RUN mkdir -p /data /uploads && chown node:node /data /uploads

USER node
EXPOSE 3000
CMD ["node", "src/index.js"]
