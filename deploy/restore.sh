#!/usr/bin/env bash
# ============================================================================
# KOKON — восстановление портала из копии базы
# ============================================================================
# Какие копии есть на сервере:   bash /opt/kokon/app/deploy/restore.sh
# Восстановить:                  bash /opt/kokon/app/deploy/restore.sh ФАЙЛ
#
# ФАЙЛ — имя из этого списка либо путь к своему файлу: .db.gz из Telegram или
# письма, .zip из «Скачать всё» (тогда вернутся и фото для сайта).
#
# Что происходит: копия проверяется, пока портал работает; потом портал
# останавливается на несколько секунд, прежняя база откладывается в сторону
# (не удаляется), на её место встаёт копия. Портал не поднялся — прежняя база
# возвращается сама. После восстановления все входят заново: код придёт на почту.
#
# Новый сервер с нуля — docs/RESTORE.md.
# ============================================================================

set -euo pipefail

wait_health() {
  local i
  for i in $(seq 1 24); do
    if "${compose[@]}" exec -T bot wget -qO- http://127.0.0.1:3000/health 2>/dev/null | grep -q '"status":"ok"'; then return 0; fi
    sleep "${KOKON_WAIT:-5}"
  done
  return 1
}

main() {
  local home="${KOKON_HOME:-/opt/kokon}"
  local app_dir="$home/app" env_file file="" yes="" arg
  env_file="$home/.env"
  compose=(docker compose -f "$app_dir/deploy/docker-compose.yml")
  for arg in "$@"; do
    case "$arg" in
      --yes) yes=1 ;;
      -*) echo "Не понимаю «$arg». Нужен только файл копии."; exit 2 ;;
      *) file="$arg" ;;
    esac
  done

  # Те же переменные, что и при выкатке: иначе Docker пересоздаст сервисы без них
  INTERNAL_SECRET="$(grep '^INTERNAL_SECRET=' "$env_file" 2>/dev/null | tail -1 | cut -d= -f2- || true)"
  APP_VERSION="$(git -C "$app_dir" rev-parse --short HEAD)"
  APP_VERSION_DATE="$(git -C "$app_dir" log -1 --format=%cI)"
  export INTERNAL_SECRET APP_VERSION APP_VERSION_DATE

  # Команда в отдельном контейнере: ей нужны только данные, сам сервер может быть остановлен
  local mount=() inner="$file"
  if [[ -n "$file" && -f "$file" ]]; then
    mount=(-v "$(cd "$(dirname "$file")" && pwd):/restore:ro")
    inner="/restore/$(basename "$file")"
  fi
  base() { "${compose[@]}" run --rm --no-deps -T ${mount[@]+"${mount[@]}"} bot node --no-warnings src/dbCopy.js "$@" </dev/null; }

  if [[ -z "$file" ]]; then
    echo "Копии базы на этом сервере:"
    base list
    echo
    echo "Восстановить: bash $app_dir/deploy/restore.sh ИМЯ_ИЛИ_ФАЙЛ"
    exit 0
  fi

  echo "Проверяю копию (портал пока работает)…"
  if ! base check "$inner"; then
    echo "⛔ Эту копию поставить нельзя. Портал не тронут."
    exit 1
  fi
  if [[ -z "$yes" ]]; then
    echo
    echo "База портала станет такой, какой была в этой копии: записи после неё пропадут из портала."
    local answer=""
    read -r -p "Продолжить? Напишите «да»: " answer || true
    case "$answer" in да|Да|ДА|yes|y) ;; *) echo "Ничего не менял."; exit 0 ;; esac
  fi

  "${compose[@]}" stop bot
  local out code=0
  out="$(base restore "$inner" 2>&1)" || code=$?
  echo "$out"
  if [[ "$code" -ne 0 ]]; then
    "${compose[@]}" up -d --no-deps bot
    echo "⛔ Не восстановлено, прежняя база на месте. Пришлите этот текст Claude."
    exit 1
  fi
  "${compose[@]}" up -d
  if wait_health; then
    echo
    echo "✅ Готово: портал работает на базе из копии. Входить нужно заново — код придёт на почту."
    exit 0
  fi
  echo "❌ Портал не отвечает. Последние строки журнала:"
  "${compose[@]}" logs --tail 25 bot || true
  if grep -q 'прежняя база сохранена' <<<"$out"; then
    "${compose[@]}" stop bot
    base undo
    "${compose[@]}" up -d --no-deps bot
    if wait_health; then echo "⛔ Вернул прежнюю базу, портал работает. Пришлите этот текст Claude."
    else echo "❌ С прежней базой портал тоже не отвечает. Пришлите этот текст Claude."; fi
  fi
  exit 1
}

main "$@"
exit
