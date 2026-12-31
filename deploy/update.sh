#!/usr/bin/env bash
# ============================================================================
# KOKON — обновление и запуск сервисов на сервере
# ============================================================================
# Забирает свежий код из GitHub, пересобирает и перезапускает контейнеры.
# Запуск на сервере:  bash /opt/kokon/app/deploy/update.sh
#
# Замок (решение владельца 25.12): версия не ставится, если
#  - проверка кода на GitHub красная;
#  - новая версия, запущенная отдельно на копии базы, не прошла самопроверку
#    (server/src/selfcheck.js). Старая версия при этом продолжает работать.
# Перед заменой версии база копируется на этом же сервере (server/src/dbCopy.js, последние 5 копий).
# Новая версия не ответила за 2 минуты — прежняя возвращается сама; базу назад не откатываем: за это
# время в неё могли попасть новые записи (решение владельца 27.12).
# Поставить всё равно:   bash /opt/kokon/app/deploy/update.sh --force
# Вернуть предыдущую:    bash /opt/kokon/app/deploy/update.sh --back
# Вернуть базу из копии: bash /opt/kokon/app/deploy/restore.sh
# ============================================================================

set -euo pipefail

# Проверка кода на GitHub для коммита $2 (репозиторий $1 — владелец/имя): 0 — зелёная,
# 1 — красная, 2 — ответа нет. Пока проверка идёт — ждём до 10 минут
github_checks() {
  local repo="$1" sha="$2" answer total pending bad waited=0
  while :; do
    answer="$(curl -fsS --max-time 20 -H 'Accept: application/vnd.github+json' \
      "https://api.github.com/repos/$repo/commits/$sha/check-runs?per_page=50" 2>/dev/null)" || return 2
    total="$(grep -oE '"total_count": *[0-9]+' <<<"$answer" | head -1 | grep -oE '[0-9]+' || true)"
    bad="$(grep -cE '"conclusion": *"(failure|timed_out|cancelled|action_required|startup_failure)"' <<<"$answer" || true)"
    pending="$(grep -cE '"status": *"(queued|in_progress|waiting|pending|requested)"' <<<"$answer" || true)"
    if [[ "${bad:-0}" -gt 0 ]]; then return 1; fi
    if [[ "${total:-0}" -gt 0 && "${pending:-0}" -eq 0 ]]; then return 0; fi
    # Проверок нет совсем: только что отправили — подождём минуту, потом не держим
    if [[ "${total:-0}" -eq 0 && "$waited" -ge 60 ]]; then return 2; fi
    if [[ "$waited" -ge 600 ]]; then return 2; fi
    if [[ "$waited" -eq 0 ]]; then echo "Проверка кода на GitHub ещё идёт — жду (обычно 2–4 минуты)…"; fi
    sleep "${KOKON_WAIT:-15}"
    waited=$((waited + 15))
  done
}

# Ждём, пока портал ответит нужной версией ($1) — до 2 минут
wait_health() {
  local want="$1" answer i
  for i in $(seq 1 24); do
    answer="$("${compose[@]}" exec -T bot wget -qO- http://127.0.0.1:3000/health 2>/dev/null || true)"
    if grep -q "\"version\":\"$want\"" <<<"$answer"; then return 0; fi
    sleep "${KOKON_WAIT:-5}"
  done
  return 1
}

# Образы работающей версии помечены в этой выкатке (kokon-bot:previous и другие наши)
image_saved=""
images=(kokon-bot kokon-observer kokon-wabot kokon-workphone)

# Пометить образы работающей версии / вернуть их на место
save_images() {
  local name
  for name in "${images[@]}"; do
    if docker image tag "$name:latest" "$name:previous" 2>/dev/null && [[ "$name" == kokon-bot ]]; then image_saved=1; fi
  done
}
return_images() {
  local name
  [[ -n "$image_saved" ]] || return 0
  for name in "${images[@]}"; do docker image tag "$name:previous" "$name:latest" 2>/dev/null || true; done
}
reload_caddy() {
  # Caddyfile мог измениться — перечитываем без остановки
  "${compose[@]}" exec -T caddy caddy reload --config /etc/caddy/kokon/Caddyfile --adapter caddyfile \
    || echo "Внимание: Caddy не перечитал настройки, смотрите: docker compose logs caddy"
}

# Новая версия не запустилась: возвращаем прежнюю ($1). 0 — портал снова работает
go_back() {
  local old="$1"
  echo
  echo "Возвращаю прежнюю версию $(git rev-parse --short "$old")…"
  git reset --quiet --keep "$old" || { echo "Код не вернулся к прежней версии (есть правки на сервере)"; return 1; }
  return_images
  APP_VERSION="$(git rev-parse --short HEAD)"
  APP_VERSION_DATE="$(git log -1 --format=%cI)"
  "${compose[@]}" up -d --remove-orphans || return 1
  reload_caddy
  wait_health "$APP_VERSION"
}

# Весь код внутри main: bash сначала дочитывает файл целиком, поэтому
# git pull может безопасно обновить и этот же скрипт.

# Не ставим: код на место, образ на место — работающая версия не тронута
refuse() {
  local why="$1" old="${2:-}"
  if [[ -n "$old" && "$(git rev-parse HEAD)" != "$old" ]]; then
    git reset --quiet --keep "$old" || echo "Внимание: код не вернулся к прежней версии (есть правки на сервере)"
  fi
  return_images
  echo
  echo "⛔ Не поставлено: $why."
  echo "   Портал работает на прежней версии, данные не тронуты. Пришлите этот текст Claude."
  echo "   Поставить всё равно: bash /opt/kokon/app/deploy/update.sh --force"
  exit 1
}

# Проверка кода на GitHub: красная — не ставим
check_github() {
  local sha="$1" old="${2:-}" repo code=0
  repo="$(git remote get-url origin | sed -E 's#^(https?://[^/]+/|git@[^:]+:|ssh://[^/]+/)##; s#\.git$##')"
  github_checks "$repo" "$sha" || code=$?
  case "$code" in
    0) echo "Проверка кода на GitHub зелёная (${sha:0:7})" ;;
    1) refuse "проверка кода на GitHub красная (${sha:0:7})" "$old" ;;
    *) echo "Внимание: GitHub не ответил про проверку кода — продолжаю, дальше самопроверка" ;;
  esac
}

main() {
  # KOKON_HOME — только для проверки самого скрипта (server/test/deployScripts.test.js)
  local home="${KOKON_HOME:-/opt/kokon}"
  local app_dir="$home/app"
  compose=(docker compose -f "$app_dir/deploy/docker-compose.yml")

  local force="" back="" arg
  for arg in "$@"; do
    case "$arg" in
      --force) force=1 ;;
      --back) back=1 ;;
      *) echo "Не понимаю «$arg». Можно: --force (поставить без проверок), --back (вернуть предыдущую версию)"; exit 2 ;;
    esac
  done

  cd "$app_dir"
  # Предыдущая рабочая версия — её возвращает --back
  local last_file="$home/.last-version"
  if [[ -n "$back" ]]; then
    local prev
    prev="$(cat "$last_file" 2>/dev/null || true)"
    if [[ -z "$prev" ]] || ! git rev-parse -q --verify "$prev^{commit}" >/dev/null; then
      echo "Предыдущая версия неизвестна — возвращать не к чему"; exit 1
    fi
    echo "Возвращаю версию $prev"
    git reset --keep "$prev"
    force=1
  elif [[ "${KOKON_PULLED:-}" != "1" ]]; then
    # Репозиторий переехал: Kokon-Car-Bike-Service → JETMobility.org (адрес меняем один раз,
    # способ входа — https или ssh — остаётся прежним)
    local origin_url new_url
    origin_url="$(git remote get-url origin 2>/dev/null || true)"
    new_url="$(printf '%s' "$origin_url" | sed -E 's#[Kk]okon-[Cc]ar-[Bb]ike-[Ss]ervice#JETMobility.org#')"
    if [[ -n "$origin_url" && "$new_url" != "$origin_url" ]]; then
      git remote set-url origin "$new_url"
      echo "Адрес репозитория обновлён: JETMobility.org"
    fi
    # Сначала только смотрим, что пришло: красную версию не берём совсем
    KOKON_OLD="$(git rev-parse HEAD)"
    git fetch --quiet
    if [[ -z "$force" ]]; then check_github "$(git rev-parse '@{u}')"; fi
    git pull --ff-only
    # Свежий код мог изменить и этот скрипт — дальше работает уже новая версия,
    # иначе новые шаги (например, установка программ) сработали бы только со
    # второго запуска
    KOKON_PULLED=1 KOKON_OLD="$KOKON_OLD" exec bash "$app_dir/deploy/update.sh" "$@"
  fi
  # Какая версия работает сейчас: её и оставим, если новая не пройдёт проверку
  local running old_sha
  running="$("${compose[@]}" exec -T bot printenv APP_VERSION 2>/dev/null | tr -d '\r' || true)"
  old_sha="$(git rev-parse -q --verify "${running:-нет}^{commit}" 2>/dev/null || true)"
  old_sha="${old_sha:-${KOKON_OLD:-}}"
  # Первый запуск с замком: код забрал ещё старый скрипт — GitHub спрашиваем здесь
  if [[ -z "$force" && -z "${KOKON_OLD:-}" ]]; then check_github "$(git rev-parse HEAD)" "$old_sha"; fi

  # Счётчик трафика сервера vnStat (вкладка «Сервер» на сайте сотрудников).
  # Ставится один раз; sudo может спросить пароль пользователя ubuntu.
  if ! command -v vnstat >/dev/null 2>&1; then
    echo "Ставлю vnStat — счётчик трафика сервера"
    sudo env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a sh -c \
      'apt-get install -y vnstat || (apt-get update && apt-get install -y vnstat)' \
      || echo "Внимание: vnStat не установился — на вкладке «Сервер» не будет трафика VPS"
  fi

  # Общий секрет для связи бота с наблюдателем WhatsApp — создаётся один раз
  local env_file="$home/.env"
  if ! grep -q '^INTERNAL_SECRET=' "$env_file" 2>/dev/null; then
    touch "$env_file"
    chmod 600 "$env_file"
    printf 'INTERNAL_SECRET=%s\n' "$(openssl rand -hex 32)" >> "$env_file"
    echo "Создан INTERNAL_SECRET для наблюдателя WhatsApp"
  fi
  # Ключ служебной диагностики (журналы и заявки только на чтение по адресу
  # bot.jetmobility.org/diag/…) — создаётся один раз. Посмотреть:
  #   grep '^DIAG_TOKEN=' /opt/kokon/.env | cut -d= -f2-
  if ! grep -q '^DIAG_TOKEN=' "$env_file" 2>/dev/null; then
    printf 'DIAG_TOKEN=%s\n' "$(openssl rand -hex 32)" >> "$env_file"
    echo "Создан DIAG_TOKEN — ключ служебной диагностики. Показать: grep '^DIAG_TOKEN=' /opt/kokon/.env | cut -d= -f2-"
  fi
  # Переезд на jetmobility.org: старые адреса jetrental.click в настройках
  # отключаем (комментируем) — тогда работают новые адреса по умолчанию
  if grep -qE '^(PUBLIC_BASE_URL|STAFF_URL|MAIL_FROM|JETRENTAL_HOSTS|KOKON_PREVIEW_HOSTS)=.*jetrental\.click' "$env_file"; then
    sed -i -E 's/^((PUBLIC_BASE_URL|STAFF_URL|MAIL_FROM|JETRENTAL_HOSTS|KOKON_PREVIEW_HOSTS)=.*jetrental\.click.*)$/# \1  # отключено при переезде на jetmobility.org/' "$env_file"
    echo "Старые адреса jetrental.click в /opt/kokon/.env отключены"
  fi

  # Наблюдателю и WhatsApp-боту передаём только этот секрет, остальные им не нужны
  INTERNAL_SECRET="$(grep '^INTERNAL_SECRET=' "$env_file" | tail -1 | cut -d= -f2-)"
  export INTERNAL_SECRET

  # Версия кода — её видно на вкладке «Сервер» и в /health
  APP_VERSION="$(git rev-parse --short HEAD)"
  APP_VERSION_DATE="$(git log -1 --format=%cI)"
  export APP_VERSION APP_VERSION_DATE

  # Собираем новую версию, старая пока работает. Её образ помечаем, чтобы вернуть
  save_images
  "${compose[@]}" build
  if [[ -z "$force" ]]; then
    echo
    echo "Самопроверка новой версии на копии базы…"
    local code=0
    "${compose[@]}" run --rm --no-deps -T bot node --no-warnings src/selfcheck.js || code=$?
    case "$code" in
      0) echo "Самопроверка пройдена" ;;
      11) echo "Самопроверка пройдена с замечаниями (⚠ выше) — ставлю" ;;
      10) refuse "новая версия не прошла самопроверку (✖ выше)" "$old_sha" ;;
      *) echo "Внимание: самопроверка не запустилась (код $code) — ставлю без неё" ;;
    esac
    echo
  fi

  # Копия базы до замены версии: новая версия может поменять устройство базы
  local copy
  if copy="$("${compose[@]}" run --rm --no-deps -T bot node --no-warnings src/dbCopy.js save </dev/null | tr -d '\r' | tail -1)" && [[ -n "$copy" ]]; then
    echo "Копия базы перед выкаткой: $copy"
  else
    copy=""
    echo "Внимание: копия базы перед выкаткой не сделана — продолжаю"
  fi

  "${compose[@]}" up -d --remove-orphans
  reload_caddy
  "${compose[@]}" ps

  echo
  if ! wait_health "$APP_VERSION"; then
    echo "❌ Портал не отвечает новой версией $APP_VERSION. Последние строки журнала:"
    "${compose[@]}" logs --tail 25 bot || true
    local failed="$APP_VERSION"
    if [[ -n "$old_sha" && -n "$image_saved" && "$(git rev-parse HEAD)" != "$old_sha" ]]; then
      if go_back "$old_sha"; then
        echo
        echo "⛔ Версия $failed не запустилась — вернул прежнюю $APP_VERSION, портал работает."
        echo "   Данные на месте.${copy:+ Копия базы до выкатки: $copy.} Пришлите весь этот текст Claude."
        exit 1
      fi
      git rev-parse --short "$old_sha" > "$last_file" || true
      echo
      echo "❌ Прежняя версия тоже не отвечает. Пришлите весь этот текст Claude."
      if [[ -n "$copy" ]]; then echo "   Вернуть базу, какой она была до выкатки: bash $app_dir/deploy/restore.sh $copy"; fi
    fi
    exit 1
  fi
  # Для --back: та версия, что работала до этой
  if [[ -n "$old_sha" && "$(git rev-parse HEAD)" != "$old_sha" ]]; then
    git rev-parse --short "$old_sha" > "$last_file" || echo "Внимание: не записал предыдущую версию в $last_file — --back не сработает"
  fi

  echo "✅ Готово, работает версия $APP_VERSION. Проверка:"
  echo "  https://bot.jetmobility.org/health"
  echo "  https://staff.jetmobility.org"
  echo "  https://jetmobility.org"
}

main "$@"
exit
