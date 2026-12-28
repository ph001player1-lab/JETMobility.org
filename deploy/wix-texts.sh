#!/usr/bin/env bash
# ============================================================================
# KOKON — тексты kokoncar.com в Wix: исправить ошибки, заполнить русские и китайские описания
# ============================================================================
# Показать и исправить:      bash /opt/kokon/app/deploy/wix-texts.sh
# Вернуть прежние тексты:    bash /opt/kokon/app/deploy/wix-texts.sh --back
#
# Сначала показывает «было → стало», меняет только после «да». Прежние тексты
# сохраняются на сервере. Цены, адреса страниц и дизайн не трогает.
# Ключ Wix — тот, что уже на сервере (WIX_API_KEY, на нём статистика сайта). Не
# хватает прав — их добавляют этому же ключу в Wix, второй не нужен. Если всё же
# вставить другой ключ, он живёт до конца этой команды и никуда не записывается.
# Что именно исправляется — server/src/wixTexts.js, описания — server/src/wixRu.json и wixZh.json.
# ============================================================================

set -euo pipefail

# Помочь с доступом: 0 — пробуем ещё раз, 1 — отказались. $1 — файл с ключами сервера, $2 — какая это попытка
get_access() {
  local value=""
  if [[ "$2" -gt 1 ]]; then
    echo
    echo "Wix пока не пускает. Проверьте, что права сохранились, подождите минуту и попробуйте ещё раз."
  elif grep -q '^WIX_API_KEY=.' "$1" 2>/dev/null; then
    cat <<'TEXT'

Ключ Wix на сервере есть, но ему не хватает прав на тексты сайта.
Новый ключ не нужен, добавьте права этому:
  1. Откройте https://manage.wix.com/account/api-keys
  2. У вашего ключа нажмите «⋯» (More Actions) → «Edit».
     «Rotate» не нажимайте: эта кнопка заменит ключ, и статистика сайта остановится.
  3. В «Permissions» отметьте «All site permissions», прежние галочки не снимайте.
  4. «Save & Close» → «Yes, Save Changes» → «Send Code» → код из почты → «Verify & Save Changes».
TEXT
  else
    cat <<'TEXT'

Ключа Wix на сервере нет. Как его сделать:
  1. Откройте https://manage.wix.com/account/api-keys и нажмите «Generate API Key».
  2. Имя любое, например texts. В правах отметьте «All site permissions».
  3. Нажмите «Generate Key», подтвердите по почте, скопируйте ключ и вставьте сюда.
TEXT
  fi
  echo
  read -rsp "Готово — нажмите Enter, отказаться — напишите «нет». Другой ключ можно вставить сюда же (символы не видны): " value || [[ -n "$value" ]] || { echo; return 1; }
  echo
  value="${value//[$'\r\n\t ']/}"
  case "$value" in нет|Нет|НЕТ|no|n) return 1 ;; esac
  # Не похоже на ключ («да», «готово») — то же, что Enter: берём ключ с сервера
  if [[ "$value" =~ ^[A-Za-z0-9._-]+$ ]]; then export WIX_TEXTS_KEY="$value"; else export WIX_TEXTS_KEY=""; fi
}

main() {
  local home="${KOKON_HOME:-/opt/kokon}" back="" code=0 answer="" try=0 asked=""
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

  # Выполнить; не хватает прав (коды из $2) — подсказать, как добавить, и повторить, до трёх раз
  attempt() {
    code=0; try=0
    wix "$1" || code=$?
    while [[ " $2 " == *" $code "* && "$try" -lt 3 ]]; do
      try=$((try + 1)); asked=1
      get_access "$home/.env" "$try" || break
      code=0
      wix "$1" || code=$?
    done
  }

  if [[ -n "$back" ]]; then
    attempt undo "3"
    [[ "$code" -eq 10 ]] && code=0
    exit "$code"
  fi

  echo "Читаю тексты kokoncar.com в Wix (ничего не меняю)…"
  attempt show "3 4"
  case "$code" in
    0) ;;
    4) echo; echo "Русские и китайские страницы этим ключом не исправить, английские — можно." ;;
    10) exit 0 ;;
    3) echo "Без доступа к Wix тексты не открыть. Ничего не менял."; exit 1 ;;
    *) echo "Ничего не менял. Пришлите этот текст Claude."; exit 1 ;;
  esac

  echo
  read -r -p "Сделать это на сайте? Напишите «да»: " answer || true
  case "$answer" in да|Да|ДА|yes|y) ;; *) echo "Ничего не менял."; exit 0 ;; esac

  attempt apply "3"
  [[ "$code" -eq 10 ]] && exit 0
  if [[ "$code" -eq 0 ]]; then
    echo "Вернуть как было: bash $app_dir/deploy/wix-texts.sh --back"
    if [[ -n "$WIX_TEXTS_KEY" ]]; then echo "Вставленный ключ больше не нужен, удалите его: https://manage.wix.com/account/api-keys"
    elif [[ -n "$asked" ]]; then echo "Добавленные права у ключа можно снять там же: статистике хватает прежних."; fi
    exit 0
  fi
  echo "Пришлите этот текст Claude. Вернуть как было: bash $app_dir/deploy/wix-texts.sh --back"
  exit 1
}

main "$@"
