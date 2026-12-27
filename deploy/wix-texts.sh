#!/usr/bin/env bash
# ============================================================================
# KOKON — исправить тексты kokoncar.com в Wix
# ============================================================================
# Показать и исправить:      bash /opt/kokon/app/deploy/wix-texts.sh
# Вернуть прежние тексты:    bash /opt/kokon/app/deploy/wix-texts.sh --back
#
# Сначала показывает «было → стало», меняет только после «да». Прежние тексты
# сохраняются на сервере. Цены, адреса страниц и дизайн не трогает.
# Ключ Wix, если нужен новый, вводится скрыто, живёт до конца этой команды и
# никуда не записывается. Что именно исправляется — server/src/wixTexts.js.
# ============================================================================

set -euo pipefail

ask_key() {
  cat <<'TEXT'

Нужен временный ключ Wix. Как его сделать:
  1. Откройте https://manage.wix.com/account/api-keys и нажмите «Generate API Key».
  2. Имя любое, например texts. В правах выберите «All site permissions» (все права сайта).
     Если Wix спросит, для каких сайтов, — только kokoncar.com.
  3. Нажмите «Generate Key», подтвердите по почте и скопируйте ключ.
После правки этот ключ удалите там же.

TEXT
  local value=""
  read -rsp "Вставьте ключ (символы не видны) и нажмите Enter: " value || true
  echo
  value="${value//[$'\r\n\t ']/}"
  [[ -n "$value" ]] || return 1
  export WIX_TEXTS_KEY="$value"
}

main() {
  local home="${KOKON_HOME:-/opt/kokon}" back="" code=0 answer=""
  local app_dir="$home/app"
  case "${1:-}" in
    "") ;;
    --back) back=1 ;;
    *) echo "Не понимаю «$1». Можно без слов или --back."; exit 2 ;;
  esac
  local compose=(docker compose -f "$app_dir/deploy/docker-compose.yml")
  # Те же переменные, что и при выкатке
  INTERNAL_SECRET="$(grep '^INTERNAL_SECRET=' "$home/.env" 2>/dev/null | tail -1 | cut -d= -f2- || true)"
  export INTERNAL_SECRET WIX_TEXTS_KEY=""
  # Ключ передаём по имени переменной: в списке процессов его не видно
  wix() { "${compose[@]}" run --rm --no-deps -T -e WIX_TEXTS_KEY bot node --no-warnings src/wixTexts.js "$1" </dev/null; }

  if [[ -n "$back" ]]; then
    wix undo || code=$?
    if [[ "$code" -eq 3 ]] && ask_key; then code=0; wix undo || code=$?; fi
    [[ "$code" -eq 10 ]] && code=0
    exit "$code"
  fi

  echo "Читаю тексты kokoncar.com в Wix (ничего не меняю)…"
  wix show || code=$?
  if [[ "$code" -eq 3 || "$code" -eq 4 ]]; then
    if ask_key; then
      code=0
      wix show || code=$?
    elif [[ "$code" -eq 3 ]]; then
      echo "Без ключа тексты не открыть. Ничего не менял."
      exit 1
    fi
  fi
  case "$code" in
    0) ;;
    4) echo; echo "Русские страницы этим ключом не исправить, остальные — можно." ;;
    10) exit 0 ;;
    3) echo "И с этим ключом Wix не пускает. Ничего не менял. Пришлите этот текст Claude."; exit 1 ;;
    *) echo "Ничего не менял. Пришлите этот текст Claude."; exit 1 ;;
  esac

  echo
  read -r -p "Исправить эти тексты на сайте? Напишите «да»: " answer || true
  case "$answer" in да|Да|ДА|yes|y) ;; *) echo "Ничего не менял."; exit 0 ;; esac

  code=0
  wix apply || code=$?
  if [[ "$code" -eq 3 && -z "$WIX_TEXTS_KEY" ]]; then
    echo "Этому ключу Wix разрешает читать, но не менять."
    if ask_key; then code=0; wix apply || code=$?; fi
  fi
  if [[ "$code" -eq 0 ]]; then
    echo "Вернуть как было: bash $app_dir/deploy/wix-texts.sh --back"
    [[ -z "$WIX_TEXTS_KEY" ]] || echo "Временный ключ удалите: https://manage.wix.com/account/api-keys"
    exit 0
  fi
  echo "Пришлите этот текст Claude. Вернуть как было: bash $app_dir/deploy/wix-texts.sh --back"
  exit 1
}

main "$@"
