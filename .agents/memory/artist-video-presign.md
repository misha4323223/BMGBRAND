# Видео страниц артистов: прямая загрузка в бакет (2026-12-09)

## Проблема
Видео артиста загружалось через наш сервер (`POST /api/partner/artist/upload-video`),
а платформа режет тело запроса: API Gateway — 2.5 МБ, Serverless Container — 3.5 МБ
(см. `1c-file-parts.md`). UI при этом обещал «до 500 МБ», поэтому файл >3 МБ падал
с 413/обрывом ещё до нашего кода.

## Реализация
Браузер заливает файл прямо в Object Storage, наш сервер только подписывает ссылку —
как уже сделано для аудио треков (`generateAudioPresignedUrl`, админка).

- `server/lib/storage-s3.ts`:
  - `ARTIST_VIDEO_MAX_BYTES = 30 МиБ`, `ARTIST_VIDEO_CONTENT_TYPES`;
  - `artistVideoKeyPrefix(slug)` → `site/artist/<slug>/videos/`;
  - `generateArtistVideoPresignedUrl(...)` — PresignedPut (ACL public-read,
    immutable-кэш, срок 15 мин);
  - `headObjectFromStorage(key)` — размер и Content-Type объекта.
- `server/partner-routes.ts`:
  - `POST /api/partner/artist/presign-video` — проверяет партию (isArtist, тип,
    размер ≤ 30 МБ, имя файла), отдаёт `{ uploadUrl, publicUrl, key, maxBytes }`;
    без ключей хранилища — `503 { code: "STORAGE_NOT_CONFIGURED" }`;
  - `POST /api/partner/artist/confirm-video` — принимает `key`, проверяет префикс
    папки своего артиста, HEAD-запросом размер/тип и отдаёт публичный URL;
  - старый `upload-video` остался как fallback для локальной разработки.
- `client/src/pages/partner/ArtistTab.tsx` (VideoUploader): presign → XHR PUT в бакет
  с прогрессом → confirm → `videoUrl`. Лимит 30 МБ, текст подсказки обновлён.
  На `503` (dev без ключей) грузит через серверный эндпоинт, как раньше.

## Обязательный шаг в инфраструктуре: CORS бакета
Presigned PUT из браузера требует CORS. Проверено preflight-запросом:
`https://booomerangs.ru` — разрешён, `https://www.booomerangs.ru` — **403**.
Основной домен сайта — www (`APP_DOMAIN`), поэтому без правки правила загрузка
с www не пойдёт.

`scripts/set-bucket-cors.ts` добавляет недостающие origin в правило с PUT,
не удаляя остальные. Запуск с ключами хранилища:
`npm exec tsx scripts/set-bucket-cors.ts --check` (посмотреть),
`npm exec tsx scripts/set-bucket-cors.ts` (записать).
Домены: `https://booomerangs.ru`, `https://www.booomerangs.ru`, localhost:3000/5000,
плюс `TEMP_PUBLIC_ORIGIN`, если задан.

## Проверка после правки CORS
1. Загрузить файл > 4 МБ из партнёрки.
2. В Network: PUT на `storage.yandexcloud.net` → 200, затем
   `POST /api/partner/artist/confirm-video` → `{ url }`.
3. Открыть страницу артиста — видео играет с `storage.yandexcloud.net`.

## Ограничения
- Админские поля видео (`/api/admin/upload-video`, герой главной, concept, кружки)
  по-прежнему идут через сервер и режутся на 3.5 МБ — отдельная задача,
  можно перевести на тот же presign.
- CORS даёт доступ только перечисленным origin; новый домен/превью нужно добавить.
