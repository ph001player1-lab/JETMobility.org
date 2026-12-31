// ESLint: ищет настоящие ошибки (опечатки в именах, недостижимый код, дубли ключей),
// а не спорит о стиле. Ошибка — проверка на GitHub красная; предупреждение — просто подсказка.
import js from '@eslint/js';
import globals from 'globals';

const rules = {
  ...js.configs.recommended.rules,
  'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
  'no-empty': ['warn', { allowEmptyCatch: true }],
  // Управляющие символы в регулярках — намеренно (чистим ввод от них)
  'no-control-regex': 'off',
  'no-useless-escape': 'warn',
  'no-prototype-builtins': 'off',
  'no-cond-assign': ['error', 'except-parens'],
  'no-async-promise-executor': 'warn',
  'no-misleading-character-class': 'warn',
  'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true, skipRegExps: true, skipComments: true }]
};

export default [
  { ignores: ['**/node_modules/**', 'web/site/vendor/**', 'web/staff/vendor/**', 'web/staff/qrcode.js'] },
  {
    // Сервер, наблюдатель, WhatsApp-бот, тесты, служебные скрипты — Node, ES-модули
    files: ['server/**/*.js', 'observer/**/*.js', 'wabot/**/*.js', 'tools/**/*.js', 'tv/**/*.js', 'eslint.config.js'],
    languageOptions: { ecmaVersion: 2025, sourceType: 'module', globals: { ...globals.node } },
    rules
  },
  {
    // Портал и сайт — обычные скрипты браузера: файлы видят общие имена друг друга,
    // поэтому «неизвестное имя» здесь не проверяем
    files: ['web/**/*.js'],
    languageOptions: { ecmaVersion: 2025, sourceType: 'script', globals: { ...globals.browser } },
    rules: { ...rules, 'no-undef': 'off', 'no-unused-vars': 'off', 'no-redeclare': 'off' }
  },
  {
    // Новая графика игры — ES-модуль (грузится через import() только во вкладке «Игра»)
    files: ['web/staff/game3d.js', 'web/staff/gamecity.js', 'web/staff/emo.js'],
    languageOptions: { ecmaVersion: 2025, sourceType: 'module', globals: { ...globals.browser } },
    rules
  }
];
