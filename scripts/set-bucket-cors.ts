/**
 * Настраивает CORS бакета Object Storage для прямой загрузки больших файлов из браузера.
 *
 * Зачем: API Gateway пропускает тело до 2.5 МБ, Serverless Container — до 3.5 МБ.
 * Видео страниц артистов (до 30 МБ) браузер заливает прямо в бакет по presigned PUT
 * (`/api/partner/artist/presign-video`), а для этого бакет должен разрешить PUT
 * с домена сайта. Сейчас правило есть только для https://booomerangs.ru, а рабочий
 * адрес — https://www.booomerangs.ru, поэтому оттуда браузер получает 403 на preflight.
 *
 * Запуск (нужны YANDEX_STORAGE_ACCESS_KEY / SECRET_KEY / BUCKET_NAME в окружении):
 *   npm exec tsx scripts/set-bucket-cors.ts --check   # только показать текущее
 *   npm exec tsx scripts/set-bucket-cors.ts           # добавить недостающие origin
 *
 * Скрипт не удаляет существующие правила: он только расширяет список origin
 * в правиле с PUT (или добавляет новое правило, если PUT не разрешён).
 */
import {
  S3Client,
  GetBucketCORSCommand,
  PutBucketCORSCommand,
  type CORSRule,
} from "@aws-sdk/client-s3";

const bucket = process.env.YANDEX_STORAGE_BUCKET_NAME;
const accessKeyId = process.env.YANDEX_STORAGE_ACCESS_KEY;
const secretAccessKey = process.env.YANDEX_STORAGE_SECRET_KEY;

if (!bucket || !accessKeyId || !secretAccessKey) {
  console.error(
    "[CORS] Нужны YANDEX_STORAGE_BUCKET_NAME, YANDEX_STORAGE_ACCESS_KEY и YANDEX_STORAGE_SECRET_KEY",
  );
  process.exit(1);
}

// Основной домен сайта — www (APP_DOMAIN), apex тоже рабочий: там админка/партнёрка.
const REQUIRED_ORIGINS = [
  "https://booomerangs.ru",
  "https://www.booomerangs.ru",
  "http://localhost:3000",
  "http://localhost:5000",
];

// В аварийном режиме «сайт на адресе контейнера» форма живёт на другом origin.
if (process.env.TEMP_PUBLIC_ORIGIN) {
  const origin = process.env.TEMP_PUBLIC_ORIGIN.replace(/\/+$/, "");
  if (origin && !REQUIRED_ORIGINS.includes(origin)) REQUIRED_ORIGINS.push(origin);
}

const s3 = new S3Client({
  region: "ru-central1",
  endpoint: "https://storage.yandexcloud.net",
  credentials: { accessKeyId, secretAccessKey },
});

const checkOnly = process.argv.includes("--check");

function coversAll(rules: CORSRule[]) {
  return rules.some((rule) => {
    const methods = rule.AllowedMethods || [];
    const origins = rule.AllowedOrigins || [];
    if (!methods.includes("PUT")) return false;
    return REQUIRED_ORIGINS.every((o) => origins.includes(o) || origins.includes("*"));
  });
}

async function main() {
  let rules: CORSRule[] = [];
  try {
    const current = await s3.send(new GetBucketCORSCommand({ Bucket: bucket }));
    rules = current.CORSRules ? [...current.CORSRules] : [];
  } catch (error: any) {
    if (error?.name === "NoSuchCORSConfiguration" || error?.Code === "NoSuchCORSConfiguration") {
      rules = [];
    } else {
      throw error;
    }
  }

  if (coversAll(rules)) {
    console.log("[CORS] Все нужные origin уже разрешены для PUT:", REQUIRED_ORIGINS.join(", "));
    return;
  }

  if (checkOnly) {
    console.log("[CORS] Текущие правила:", JSON.stringify(rules, null, 2));
    console.log("[CORS] Не хватает origin для PUT:", REQUIRED_ORIGINS.join(", "));
    return;
  }

  const putRule = rules.find((rule) => (rule.AllowedMethods || []).includes("PUT"));
  if (putRule) {
    putRule.AllowedOrigins = [
      ...new Set([...(putRule.AllowedOrigins || []), ...REQUIRED_ORIGINS]),
    ];
    putRule.AllowedHeaders = [
      ...new Set([...(putRule.AllowedHeaders || []), "*"]),
    ];
  } else {
    rules.push({
      AllowedOrigins: [...REQUIRED_ORIGINS],
      AllowedMethods: ["GET", "PUT", "HEAD"],
      AllowedHeaders: ["*"],
      ExposeHeaders: ["ETag"],
      MaxAgeSeconds: 3600,
    });
  }

  await s3.send(
    new PutBucketCORSCommand({
      Bucket: bucket,
      CORSConfiguration: { CORSRules: rules },
    }),
  );

  const updated = await s3.send(new GetBucketCORSCommand({ Bucket: bucket }));
  console.log("[CORS] Правила обновлены:", JSON.stringify(updated.CORSRules, null, 2));
}

main().catch((error) => {
  console.error("[CORS] Ошибка:", error?.message || error);
  process.exit(1);
});
