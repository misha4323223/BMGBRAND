/**
 * Ozon Delivery API — статусы отправления.
 *
 * Два метода: /v1/posting/info (текущий статус и параметры доставки) и
 * /v1/posting/status-history (история статусов прямого потока). Ответы
 * кэшируются на минуту, чтобы личный кабинет и страница отслеживания не
 * дёргали Ozon на каждый рендер.
 *
 * У Ozon есть только внутренние статусы отправления: публичной страницы
 * трекинга по номеру нет, поэтому на сайте показываем свой таймлайн.
 */

import { logWarn } from "../logger";
import type { OzonDeliveryApiClient } from "./client";

export const OZON_POSTING_INFO_PATH = "/v1/posting/info";
export const OZON_POSTING_STATUS_HISTORY_PATH = "/v1/posting/status-history";
export const OZON_POSTING_CACHE_TTL_MS = 60_000;
export const OZON_POSTING_HISTORY_LIMIT = 20;
export const OZON_POSTING_APPROVE_PATH = "/v1/posting/approve";
export const OZON_POSTING_LABEL_PATH = "/v1/posting/label";

export type OzonPostingStatus =
  | "unknown"
  | "created"
  | "forming"
  | "forming_failed"
  | "ready_for_shipping"
  | "in_container"
  | "acceptance_in_progress"
  | "on_way"
  | "not_accepted_to_delivery"
  | "in_delivery_point"
  | "in_courier_service"
  | "delivered"
  | "canceled";

/** Статусная модель Ozon Delivery API. */
const OZON_POSTING_STATUS_LABELS: Record<OzonPostingStatus, string> = {
  unknown: "Статус уточняется",
  created: "Создано",
  forming: "Собирается",
  forming_failed: "Ошибка при подтверждении",
  ready_for_shipping: "Готово к отгрузке",
  in_container: "В грузоместе",
  acceptance_in_progress: "Идёт приёмка",
  on_way: "Доставляется",
  not_accepted_to_delivery: "Не принято в сортировочном центре",
  in_delivery_point: "В пункте выдачи",
  in_courier_service: "У курьера Ozon",
  delivered: "Доставлено",
  canceled: "Отменено",
};

const OZON_POSTING_STATUSES = new Set<string>(
  Object.keys(OZON_POSTING_STATUS_LABELS),
);

export function normalizeOzonPostingStatus(value: unknown): OzonPostingStatus {
  const raw = String(value ?? "").trim().toLowerCase();
  return (
    OZON_POSTING_STATUSES.has(raw) ? raw : "unknown"
  ) as OzonPostingStatus;
}

export function ozonPostingStatusLabel(value: unknown): string {
  return OZON_POSTING_STATUS_LABELS[normalizeOzonPostingStatus(value)];
}

/** Доставлено или отменено — дальше статус не изменится. */
export function isOzonPostingFinal(value: unknown): boolean {
  const status = normalizeOzonPostingStatus(value);
  return status === "delivered" || status === "canceled";
}

/** Порядок статусов заказа: синхронизация только двигает статус вперёд. */
const ORDER_STATUS_RANK: Record<string, number> = {
  awaiting_payment: 0,
  pending: 0,
  paid: 1,
  confirmed: 1,
  processing: 2,
  shipped: 3,
  ready_for_pickup: 4,
  delivered: 5,
};

export function mapOzonPostingStatusToOrderStatus(value: unknown): string | null {
  switch (normalizeOzonPostingStatus(value)) {
    case "created":
    case "forming":
    case "forming_failed":
    case "ready_for_shipping":
    case "in_container":
    case "acceptance_in_progress":
      return "processing";
    case "on_way":
    case "in_courier_service":
      return "shipped";
    case "in_delivery_point":
      return "ready_for_pickup";
    case "delivered":
      return "delivered";
    default:
      return null;
  }
}

/** Отправление ещё не подтверждено к отгрузке (Ozon ждёт approve). */
export function isOzonApproveRequired(value: unknown): boolean {
  const status = normalizeOzonPostingStatus(value);
  return status === "created" || status === "forming_failed";
}

export function shouldAdvanceOrderStatus(
  current: unknown,
  next: unknown,
): boolean {
  const from = ORDER_STATUS_RANK[String(current ?? "").toLowerCase()];
  const to = ORDER_STATUS_RANK[String(next ?? "").toLowerCase()];
  if (from === undefined || to === undefined) return false;
  return to > from;
}

export const OZON_NOTIFIABLE_STATUSES = [
  "on_way",
  "in_delivery_point",
  "delivered",
] as const;

export function isOzonStatusNotifiable(value: unknown): boolean {
  return (OZON_NOTIFIABLE_STATUSES as readonly string[]).includes(
    normalizeOzonPostingStatus(value),
  );
}

/** Заказ ещё в работе и его отправление нужно опрашивать. */
export function shouldSyncOzonOrder(orderStatus: unknown, addon: any): boolean {
  const status = String(orderStatus ?? "").toLowerCase();
  if (["cancelled", "refunded", "expired"].includes(status)) return false;
  if (!addon || typeof addon !== "object") return false;
  const posting = addon.ozonPostingNumber;
  if (typeof posting !== "string" || !posting.trim()) return false;
  return !isOzonPostingFinal(addon.ozonStatus);
}

export interface OzonTrackingAddonUpdate {
  addon: any;
  notifyStatus: OzonPostingStatus | null;
}

/**
 * Переносит статус из Ozon в addon_data. Уведомление возвращается только
 * один раз на статус, поэтому повторные проходы синхронизации письма не шлют.
 */
export function buildOzonTrackingAddonUpdate(
  addon: any,
  tracking: OzonPostingTracking,
  nowIso: string,
): OzonTrackingAddonUpdate {
  const base = addon && typeof addon === "object" ? { ...addon } : {};
  const info = tracking.info;
  if (!info) return { addon: base, notifyStatus: null };

  const notified: string[] = Array.isArray(base.ozonNotifiedStatuses)
    ? base.ozonNotifiedStatuses.filter(
        (value: unknown) => typeof value === "string",
      )
    : [];

  base.ozonStatus = info.status;
  base.ozonStatusLabel = info.statusLabel;
  base.ozonStatusChangedAt = info.statusChangedAt ?? undefined;
  base.ozonStatusSyncedAt = nowIso;
  if (info.fullAddress) base.ozonPointAddress = info.fullAddress;
  if (info.deliveryAt) base.ozonDeliveryAt = info.deliveryAt;
  if (info.estimatedDeliveryDays != null) {
    base.ozonEstimatedDeliveryDays = info.estimatedDeliveryDays;
  }

  let notifyStatus: OzonPostingStatus | null = null;
  if (isOzonStatusNotifiable(info.status) && !notified.includes(info.status)) {
    notified.push(info.status);
    notifyStatus = info.status;
  }
  base.ozonNotifiedStatuses = notified.slice(-10);

  return { addon: base, notifyStatus };
}

export interface OzonPostingInfo {
  postingNumber: string;
  orderNumber: string | null;
  status: OzonPostingStatus;
  statusLabel: string;
  statusChangedAt: string | null;
  deliveryType: string | null;
  deliveryPointId: string | null;
  fullAddress: string | null;
  estimatedDeliveryDays: number | null;
  deliveryAt: string | null;
  storageExpiresAt: string | null;
}

export interface OzonPostingHistoryEntry {
  status: OzonPostingStatus;
  label: string;
  changedAt: string | null;
}

export type OzonPostingTrackingErrorCode =
  | "not_found"
  | "api_error"
  | "not_configured"
  | "invalid_number";

export interface OzonPostingTracking {
  success: boolean;
  postingNumber: string;
  info: OzonPostingInfo | null;
  history: OzonPostingHistoryEntry[];
  fetchedAt: string;
  cached?: boolean;
  code?: OzonPostingTrackingErrorCode;
  error?: string;
  status?: number;
  traceId?: string;
}

export interface OzonPostingApproveResult {
  success: boolean;
  postingNumber: string;
  code?: string;
  error?: string;
  status?: number;
  traceId?: string;
}

export interface OzonPostingLabelResult {
  success: boolean;
  postingNumber: string;
  pdf?: Buffer;
  code?: string;
  error?: string;
  status?: number;
  traceId?: string;
}

const OZON_LABEL_BASE64_FIELDS = ["label", "file", "pdf", "content", "data"] as const;

/**
 * Этикетка приходит либо готовым PDF, либо JSON с base64 — поддерживаем оба
 * варианта: схему ответа Ozon в документации не публикует.
 */
export function extractOzonLabelPdf(
  bytes: Buffer | undefined,
  contentType?: string,
): Buffer | null {
  if (!bytes || bytes.length < 4) return null;
  if (bytes.subarray(0, 4).toString("latin1") === "%PDF") return bytes;

  const looksJson =
    /json/i.test(contentType || "") ||
    bytes.subarray(0, 1).toString("latin1") === "{";
  if (!looksJson) return null;

  try {
    const parsed = JSON.parse(bytes.toString("utf8"));
    const candidates: unknown[] = OZON_LABEL_BASE64_FIELDS.map(
      (field) => parsed?.[field],
    );
    candidates.push(parsed?.data?.label, parsed?.data?.file, parsed?.result?.label);

    for (const candidate of candidates) {
      if (typeof candidate !== "string" || !candidate.trim()) continue;
      const base64 = candidate
        .replace(/^data:application\/pdf;base64,/, "")
        .replace(/\s+/g, "");
      const decoded = Buffer.from(base64, "base64");
      if (decoded.subarray(0, 4).toString("latin1") === "%PDF") return decoded;
    }
  } catch {
    /* не JSON — значит не этикетка */
  }
  return null;
}

function toTrimmedString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function toIsoOrNull(value: unknown): string | null {
  const raw = toTrimmedString(value);
  if (!raw) return null;
  const timestamp = Date.parse(raw);
  return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString();
}

function toIntOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed =
    typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

/** Ответ /v1/posting/info: { postings: [...] }. */
export function parseOzonPostingInfo(
  data: any,
  fallbackPostingNumber?: string,
): OzonPostingInfo | null {
  const list: any[] = Array.isArray(data?.postings)
    ? data.postings
    : Array.isArray(data)
      ? data
      : data && typeof data === "object"
        ? [data]
        : [];

  const candidates = list.filter((item) => item && typeof item === "object");
  const raw =
    candidates.find((item) => toTrimmedString(item?.posting_number)) ??
    candidates.find((item) => toTrimmedString(item?.status)) ??
    null;
  if (!raw) return null;

  const postingNumber =
    toTrimmedString(raw.posting_number) ?? fallbackPostingNumber ?? "";
  if (!postingNumber) return null;

  const delivery =
    raw.delivery && typeof raw.delivery === "object" ? raw.delivery : {};
  const status = normalizeOzonPostingStatus(raw.status);

  return {
    postingNumber,
    orderNumber: toTrimmedString(raw.order_number),
    status,
    statusLabel: OZON_POSTING_STATUS_LABELS[status],
    statusChangedAt: toIsoOrNull(raw.status_changed_at),
    deliveryType: toTrimmedString(delivery.type),
    deliveryPointId: toTrimmedString(delivery.delivery_point_id),
    fullAddress: toTrimmedString(delivery.full_address),
    estimatedDeliveryDays: toIntOrNull(raw.estimated_delivery_days),
    deliveryAt: toIsoOrNull(raw.delivery_at),
    storageExpiresAt: toIsoOrNull(raw.storage_expires_at),
  };
}

/**
 * Ответ /v1/posting/status-history: { history: [...] }. Отдаём от свежих
 * записей к старым: страница показывает первую запись как текущий статус.
 */
export function parseOzonPostingHistory(
  data: any,
  limit: number = OZON_POSTING_HISTORY_LIMIT,
): OzonPostingHistoryEntry[] {
  const list: any[] = Array.isArray(data?.history)
    ? data.history
    : Array.isArray(data)
      ? data
      : [];

  const entries = list
    .filter((entry) => entry && typeof entry === "object")
    .map((entry) => {
      const status = normalizeOzonPostingStatus(entry.status);
      return {
        status,
        label: OZON_POSTING_STATUS_LABELS[status],
        changedAt: toIsoOrNull(entry.status_changed_at ?? entry.changed_at),
      };
    });

  entries.sort((a, b) => {
    const timeA = a.changedAt ? Date.parse(a.changedAt) : Number.NEGATIVE_INFINITY;
    const timeB = b.changedAt ? Date.parse(b.changedAt) : Number.NEGATIVE_INFINITY;
    return timeB - timeA;
  });

  return limit > 0 ? entries.slice(0, limit) : entries;
}

export interface OzonDeliveryPostingServiceOptions {
  client: OzonDeliveryApiClient;
  cacheTtlMs?: number;
  now?: () => number;
}

export class OzonDeliveryPostingService {
  private readonly client: OzonDeliveryApiClient;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<
    string,
    { at: number; value: OzonPostingTracking }
  >();

  constructor(options: OzonDeliveryPostingServiceOptions) {
    this.client = options.client;
    this.cacheTtlMs = options.cacheTtlMs ?? OZON_POSTING_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  invalidate(postingNumber?: string): void {
    if (postingNumber === undefined) {
      this.cache.clear();
      return;
    }
    this.cache.delete(String(postingNumber).trim());
  }

  /** Подтверждение сборки: без него отправление остаётся в created. */
  async approve(postingNumber: string): Promise<OzonPostingApproveResult> {
    const number = String(postingNumber ?? "").trim();
    if (!number) {
      return {
        success: false,
        postingNumber: number,
        code: "invalid_number",
        error: "Пустой номер отправления",
      };
    }

    const response = await this.client.request(OZON_POSTING_APPROVE_PATH, {
      posting_number: number,
    });

    if (!response.ok) {
      return {
        success: false,
        postingNumber: number,
        code: response.error?.code || "http_error",
        error: response.error?.message || "Ozon не подтвердил отправление",
        status: response.status,
        traceId: response.traceId,
      };
    }

    // Статус изменился: следующий чтение должно идти в Ozon, а не в кэш.
    this.invalidate(number);
    return {
      success: true,
      postingNumber: number,
      status: response.status,
      traceId: response.traceId,
    };
  }

  /** PDF-этикетка для приёмки в логистику Ozon (только ready_for_shipping). */
  async getLabel(postingNumber: string): Promise<OzonPostingLabelResult> {
    const number = String(postingNumber ?? "").trim();
    if (!number) {
      return {
        success: false,
        postingNumber: number,
        code: "invalid_number",
        error: "Пустой номер отправления",
      };
    }

    const response = await this.client.request<null>(
      OZON_POSTING_LABEL_PATH,
      { posting_number: number },
      {},
      { binary: true },
    );

    if (!response.ok) {
      return {
        success: false,
        postingNumber: number,
        code: response.error?.code || "http_error",
        error: response.error?.message || "Ozon не вернул этикетку",
        status: response.status,
        traceId: response.traceId,
      };
    }

    const pdf = extractOzonLabelPdf(response.bytes, response.contentType);
    if (!pdf) {
      return {
        success: false,
        postingNumber: number,
        code: "invalid_label",
        error: "Ozon вернул ответ без PDF-этикетки",
        status: response.status,
        traceId: response.traceId,
      };
    }

    return {
      success: true,
      postingNumber: number,
      pdf,
      status: response.status,
      traceId: response.traceId,
    };
  }

  async getTracking(
    postingNumber: string,
    options: { force?: boolean } = {},
  ): Promise<OzonPostingTracking> {
    const number = String(postingNumber ?? "").trim();
    if (!number) {
      return {
        success: false,
        postingNumber: number,
        info: null,
        history: [],
        fetchedAt: new Date(this.now()).toISOString(),
        code: "invalid_number",
        error: "Пустой номер отправления",
      };
    }

    const cached = this.cache.get(number);
    if (
      !options.force &&
      cached &&
      this.now() - cached.at < this.cacheTtlMs
    ) {
      return { ...cached.value, cached: true };
    }

    const [infoResponse, historyResponse] = await Promise.all([
      this.client.request(OZON_POSTING_INFO_PATH, {
        posting_numbers: [number],
      }),
      this.client.request(OZON_POSTING_STATUS_HISTORY_PATH, {
        posting_number: number,
      }),
    ]);

    const fetchedAt = new Date(this.now()).toISOString();
    const info = infoResponse.ok
      ? parseOzonPostingInfo(infoResponse.data, number)
      : null;
    const history = historyResponse.ok
      ? parseOzonPostingHistory(historyResponse.data)
      : [];

    if (!info) {
      const notFound = infoResponse.status === 404;
      if (!notFound) {
        logWarn(
          `[OzonDeliveryAPI] Статус отправления ${number} не получен: ${infoResponse.error?.code ?? "empty_response"} (HTTP ${infoResponse.status})`,
        );
      }
      return {
        success: false,
        postingNumber: number,
        info: null,
        history: [],
        fetchedAt,
        code: notFound ? "not_found" : "api_error",
        error: notFound
          ? "Отправление не найдено в Ozon"
          : infoResponse.error?.message ||
            "Ozon не вернул информацию об отправлении",
        status: infoResponse.status,
        traceId: infoResponse.traceId,
      };
    }

    if (!historyResponse.ok) {
      logWarn(
        `[OzonDeliveryAPI] История статусов ${number} недоступна: ${historyResponse.error?.code ?? "error"} (HTTP ${historyResponse.status})`,
      );
    }

    const result: OzonPostingTracking = {
      success: true,
      postingNumber: number,
      info,
      history,
      fetchedAt,
      traceId: infoResponse.traceId,
    };
    this.cache.set(number, { at: this.now(), value: result });
    return result;
  }
}
