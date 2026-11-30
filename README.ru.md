[English](./README.md) | [Русский](./README.ru.md)

# playwright-pii-artifacts

Приватные диагностические артефакты для Playwright (privacy-by-design): **рекурсивный редактор ПДн**, **маскированные скриншоты**, **недеструктивные санитизированные HTML-дампы** и **безопасная ротация артефактов**.

## Зачем это нужно?

При падении E2E-тестов или воркеров на формах входа, оплаты и профиля выгрузка артефактов в CI/уведомления часто приводит к утечке персональных данных:
- Обычные скриншоты сохраняют введённые пароли, email, OTP-коды и номера документов.
- Сырой `page.content()` экспортирует чувствительные атрибуты и бейджи `[data-pii]`.
- Прямой `JSON.stringify(payload)` логирует токены, пароли и телефоны/email внутри строк.
- Папки артефактов бесконечно растут, а удаление заблокированных профилей на Windows падает по `EBUSY` / `EPERM`.

`playwright-pii-artifacts` обезличивает данные до того, как они попадут на диск или в логи.

## Возможности

- **Zero-Dependency редактор payload (`playwright-pii-artifacts/redact`)**:
  - Рекурсивно заменяет значения чувствительных ключей (`password`, `token`, `otp`, `email`, `phone`, `ssn` и т.д.), удаляет ключи с заданными префиксами (`dropKeyPrefixes`), маскирует email/документы/телефоны в тексте и ограничивает глубину и размер.
- **Маскированные скриншоты и санитизированный HTML (`playwright-pii-artifacts`)**:
  - `captureMaskedScreenshot(page, outPath, opts?)` закрашивает чёрным поля паролей, email, телефонов, OTP, карт и элементы `[data-pii]` / `[data-sensitive]`.
  - `getSanitizedHtml(page, opts?)` / `dumpSanitizedHtml(page, outPath, opts?)` клонируют DOM, очищают все `<input>`, `<textarea>`, `<option selected>` и `[data-pii]`, не трогая живую страницу.
  - `captureDiagnostics(page, dir, label, opts?)` сохраняет пару `.png` + `.html` в режиме best-effort (не падает на закрытой странице).
  - `detectAppVersion(page)` и `appVersionFromHeaders(headers)` извлекают версию из `<meta>`, `[ng-version]` и заголовков `x-app-version`.
- **Ротация артефактов и сессий (`playwright-pii-artifacts/cleanup`)**:
  - Удаляет устаревшие скриншоты, HTML-дампы, трейсы, логи и `-report.json`, не затрагивая `.pdf` и защищённые файлы (`runtime-state.json`, `last-success.json`).
  - Очищает неактивные директории сессий по regex и корректно пропускает заблокированные файлы на Windows (`EBUSY` / `EPERM`).

## Архитектура

```mermaid
flowchart LR
    Page["Страница Playwright"] --> Mask["captureMaskedScreenshot()\nЗакрашивание паролей/OTP/ПДн"]
    Page --> San["dumpSanitizedHtml()\nКлон DOM без значений input"]
    Payload["Ошибка / API Payload"] --> Redact["redactPayload()\nКлючи + regex + лимит глубины"]
    Disk["Папка артефактов"] --> Clean["cleanupArtifacts()\nРотация + защита важных файлов"]
```

## Установка

```bash
npm install -D playwright-pii-artifacts playwright
```

Модули редактирования и очистки можно использовать отдельно без Playwright и без внешних зависимостей:

```ts
import { redactPayload } from 'playwright-pii-artifacts/redact';
import { cleanupArtifacts } from 'playwright-pii-artifacts/cleanup';
```

## Быстрый старт

### 1. Снятие безопасной диагностики при сбое в Playwright

```ts
import { captureDiagnostics, detectAppVersion } from 'playwright-pii-artifacts';

const appVersion = await detectAppVersion(page);
const { screenshot, html } = await captureDiagnostics(page, './artifacts', 'checkout-error', {
  screenshotOptions: { extraMaskSelectors: ['#custom-ssn-field'] },
});

console.log({ appVersion, screenshot, html });
```

### 2. Очистка API-ответов и ошибок от ПДн перед логированием

```ts
import { redactPayload } from 'playwright-pii-artifacts/redact';

const safePayload = redactPayload(
  {
    USER_SECRET_KEY: 'omit-me',
    authorization: 'Bearer eyJ...',
    message: 'Rejected request for alice@example.com (+1 555-010-2030)',
  },
  { dropKeyPrefixes: ['USER_SECRET_'] },
);
```

### 3. Безопасная очистка старых артефактов

```ts
import { cleanupArtifacts } from 'playwright-pii-artifacts/cleanup';

const result = await cleanupArtifacts({
  artifactsDir: './artifacts',
  retentionDays: 7,
  sessionDirs: {
    dir: './profiles',
    dirNamePattern: /^s-\d+-[0-9a-f]{8}$/,
    ttlMs: 3_600_000,
    activeIds: ['s-1700000000002-cafebabe'],
  },
});
```

## Справочник API

| Экспорт | Подмодуль | Описание |
| :--- | :--- | :--- |
| `redactString(value, opts?)` | `/redact` | Удаляет email, номера документов, телефоны и пользовательские шаблоны из строк |
| `redactPayload(value, opts?)` | `/redact` | Рекурсивно маскирует ключи, удаляет префиксы, ограничивает глубину/размер |
| `captureMaskedScreenshot(page, out, opts?)` | `.` | Полный скриншот страницы с маскированием ПДн-селекторов |
| `getSanitizedHtml(page, opts?)` | `.` | Возвращает очищенный клон HTML без изменения живой страницы |
| `dumpSanitizedHtml(page, out, opts?)` | `.` | Сохраняет результат `getSanitizedHtml()` на диск |
| `captureDiagnostics(page, dir, label, opts?)` | `.` | Best-effort сохранение маскированного `.png` и санитизированного `.html` |
| `detectAppVersion(page)` / `appVersionFromHeaders(h)` | `.` | Извлекает версию приложения из `<meta>`, `[ng-version]` и заголовков |
| `cleanupArtifacts(opts)` | `/cleanup` | Удаляет устаревшие артефакты и сессии, сохраняя защищённые файлы |
| `isProtectedArtifact(name, rules?)` | `/cleanup` | Проверяет, защищён ли файл от ротации |
| `isRetainedArtifact(name, rules?)` | `/cleanup` | Проверяет, подпадает ли файл под срок хранения `retentionDays` |

## Проверка и сборка

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Лицензия

[MIT](./LICENSE)
