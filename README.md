# Framewise Photo Tagger

Небольшая self-hosted фототека: оригиналы лежат в Google Drive, а теги,
связи и очередь обработки принадлежат приложению и хранятся в SQLite. ComfyUI
подключается с backend-а и сохраняет результат как предложения — пользователь
сам решает, какие из них принять.

## Что уже есть

- множественная загрузка и drag-and-drop с независимыми ошибками файлов;
- адаптивная галерея, поиск и AND-фильтры по нескольким тегам;
- собственный каталог тегов: создание, цвет, переименование и удаление;
- массовое добавление/снятие тегов и запуск автотеггинга;
- очередь ComfyUI с состояниями и понятными ошибками;
- OAuth для личного Google Drive и service account для Shared Drive;
- пароль приложения, подписанная `HttpOnly` cookie и same-origin API;
- zero-dependency Node.js runtime, Dockerfile и Compose.

## Запуск без Docker

Нужен только Node.js 24 или новее: внешних npm-зависимостей у приложения нет.
Переменные из `.env` напрямую не загружаются — для обычного запуска задайте их
в PowerShell, как в примерах ниже.

### Локальный режим для знакомства

Google credentials и ComfyUI не нужны:

```powershell
cd "C:\path\to\photo-tagger"
$env:NODE_ENV = 'development'
$env:STORAGE_DRIVER = 'local'
$env:APP_PASSWORD = ''
npm test
npm start
```

Откройте `http://127.0.0.1:8080`. Фото и база попадут в `data/`. В development
сервер по умолчанию слушает только loopback. Local-режим явно отмечен в
интерфейсе и предназначен для разработки.

### Google Drive и ComfyUI без Docker

Сначала экспортируйте workflow ComfyUI в
`config/autotagger.api.json`, затем в новом окне PowerShell задайте конфигурацию:

```powershell
cd "C:\path\to\photo-tagger"
npm test

$env:NODE_ENV = 'production'
$env:HOST = '127.0.0.1'
$env:PORT = '8080'
$env:PUBLIC_URL = 'http://127.0.0.1:8080'
$env:APP_PASSWORD = Read-Host 'Пароль приложения (минимум 12 символов)'

$secretBytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($secretBytes)
$rng.Dispose()
$env:SESSION_SECRET = [Convert]::ToBase64String($secretBytes)

$env:STORAGE_DRIVER = 'google'
$env:GOOGLE_AUTH_MODE = 'oauth'
$env:GOOGLE_DRIVE_FOLDER_ID = 'ID_ПАПКИ_GOOGLE_DRIVE'
$env:GOOGLE_CLIENT_ID = 'CLIENT_ID'
$env:GOOGLE_CLIENT_SECRET = 'CLIENT_SECRET'
$env:GOOGLE_REFRESH_TOKEN = 'REFRESH_TOKEN'

$env:COMFYUI_BASE_URL = 'http://127.0.0.1:8188'
$env:COMFYUI_WORKFLOW_FILE = (Resolve-Path '.\config\autotagger.api.json').Path
$env:COMFYUI_INPUT_NODE_ID = '12'
$env:COMFYUI_INPUT_FIELD = 'image'
$env:COMFYUI_OUTPUT_NODE_ID = '42'
$env:COMFYUI_OUTPUT_POINTER = '/tags'

npm start
```

Откройте `http://127.0.0.1:8080`. Значения `12`, `42` и `/tags` замените на
узлы и путь результата своего workflow. Для запуска с другого компьютера
поставьте приложение за HTTPS reverse proxy, задайте внешний адрес в
`PUBLIC_URL`, а также `COOKIE_SECURE=true` и `TRUST_PROXY=true`. Подробности по
получению Google credentials и настройке workflow приведены ниже.

## Развёртывание через Docker

```powershell
Copy-Item .env.example .env
# следующая команда печатает случайный SESSION_SECRET для файла .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
# задайте APP_PASSWORD, полученный SESSION_SECRET и параметры Google из раздела 1;
# для первого локального запуска можно вместо этого указать STORAGE_DRIVER=local
# затем положите workflow в config/autotagger.api.json
docker compose up -d --build
```

Нужен Docker Compose 2.24+ (используется optional `env_file`). Откройте порт из
`PORT` (по умолчанию `http://localhost:8080`). Если меняете `PORT`, одновременно
обновите порт в `PUBLIC_URL`, иначе same-origin защита отклонит POST-запросы.
Compose по умолчанию публикует порт только на `127.0.0.1`. Для внешнего домена
поставьте контейнер за HTTPS reverse proxy, задайте точный
`PUBLIC_URL=https://photos.example.com` и
`COOKIE_SECURE=true`. Если контейнер доступен только через доверенный proxy,
задайте `TRUST_PROXY=true`, чтобы лимит входа учитывал клиентский IP. Не
публикуйте порт контейнера в обход proxy и не запускайте больше одной реплики с
одним SQLite volume.

Для согласованной резервной копии сначала остановите приложение (`Ctrl+C` или
`docker compose stop`), затем скопируйте весь каталог `data/` либо named volume
`photo-tagger-data`; после копирования Compose можно вернуть командой
`docker compose start`. Восстановление выполняется только на остановленном
приложении заменой всего `data/`/volume сохранённой копией. Команда
`docker compose down -v` удаляет volume: оригиналы останутся в Drive, но
каталог, собственные теги и связи из SQLite будут потеряны.

### 1. Google Drive

Для личного My Drive используйте `GOOGLE_AUTH_MODE=oauth`:

1. В Google Cloud включите Drive API и создайте OAuth client.
2. Получите refresh token для аккаунта-владельца папки. Удобно использовать
   OAuth 2.0 Playground со своими client credentials и scope
   `https://www.googleapis.com/auth/drive`.
3. Скопируйте ID целевой папки из URL Google Drive.
4. Заполните `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
   `GOOGLE_REFRESH_TOKEN` и `GOOGLE_DRIVE_FOLDER_ID`.

Этот режим использует полный scope `drive`, потому что приложение работает с
заранее выбранной произвольной папкой. Для ограничения последствий утечки
refresh token рекомендуется отдельный Google-аккаунт только для фототеки.

Официальные материалы: [OAuth for web-server apps](https://developers.google.com/identity/protocols/oauth2/web-server),
[Drive upload guide](https://developers.google.com/workspace/drive/api/guides/manage-uploads).

Для Google Workspace Shared Drive можно использовать service account:

1. Добавьте service account участником именно Shared Drive.
2. Положите JSON key как `config/google-service-account.json`; каталог уже
   монтируется read-only, а ключ исключён из Git и Docker build context.
3. Задайте `GOOGLE_AUTH_MODE=service-account`, `GOOGLE_SHARED_DRIVE_ID`,
   `GOOGLE_DRIVE_FOLDER_ID` и `GOOGLE_SERVICE_ACCOUNT_FILE`.

При запуске без Docker в `GOOGLE_SERVICE_ACCOUNT_FILE` укажите абсолютный путь
Windows к JSON-файлу, а не контейнерный путь `/config/...`.

У service account нет собственной Drive quota: обычная папка, расшаренная из
личного My Drive, не заменяет Shared Drive. См. [Shared Drives](https://developers.google.com/workspace/drive/api/guides/about-shareddrives).

### 2. ComfyUI

1. В ComfyUI включите developer mode и экспортируйте workflow через
   **Export Workflow (API)**.
2. Положите JSON в `config/autotagger.api.json`.
3. Укажите input node/field и output node/JSON pointer в `.env` для Docker или
   в переменных среды для запуска без Docker.
4. Убедитесь, что output node возвращает тег-текст как UI output. Обычный
   внутренний `STRING` в history не появляется.

Для ComfyUI на той же Windows-машине и приложения в Docker:

```powershell
python main.py --listen 0.0.0.0 --port 8188 --disable-auto-launch --max-upload-size 25
```

В `.env` для Docker задайте
`COMFYUI_BASE_URL=http://host.docker.internal:8188`; при запуске Node.js и
ComfyUI на одной машине используйте `http://127.0.0.1:8188`. Маршруты
self-hosted ComfyUI — `/upload/image`, `/prompt`, `/history/{prompt_id}` без
префикса `/api`. Подробности и формат профиля — в [config/README.md](config/README.md).

Порт 8188 не имеет полноценной встроенной авторизации — держите его только в
приватной сети/VPN. Загруженные input-файлы остаются в `ComfyUI/input`, поэтому
на стороне ComfyUI нужна периодическая политика очистки.

## Проверка

```powershell
npm test
node --check public/app.js
node --check server.mjs
docker compose config
```

Проверяются доменные правила тегов, byte-signature изображений, SQLite
транзакции, Drive resumable upload и idempotency key, контракт ComfyUI и полный
HTTP-сценарий `upload → custom tag → gallery → content`.

Ручной smoke-test:

1. загрузить JPG/PNG/WebP/GIF/AVIF кнопкой и drag-and-drop;
2. перезагрузить страницу и убедиться, что фото и теги сохранились;
3. применить два фильтра и проверить AND-семантику;
4. запустить ComfyUI и увидеть переход `queued → running → completed`;
5. принять один тег, затем остальные; отклонить предложения на другом фото;
6. отключить ComfyUI и убедиться, что ручные теги продолжают работать;
7. проверить ширину 360 px и управление клавиатурой (`/`, `T`, стрелки, Esc).

Архитектурная схема и ограничения: [docs/architecture.md](docs/architecture.md).
