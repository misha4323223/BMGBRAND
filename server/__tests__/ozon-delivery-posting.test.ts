import { describe, it, expect, vi } from "vitest";
import {
  OZON_POSTING_INFO_PATH,
  OZON_POSTING_STATUS_HISTORY_PATH,
  OzonDeliveryPostingService,
  isOzonPostingFinal,
  normalizeOzonPostingStatus,
  ozonPostingStatusLabel,
  parseOzonPostingHistory,
  parseOzonPostingInfo,
} from "../ozon-delivery-api/posting";
import type { OzonDeliveryApiClient } from "../ozon-delivery-api/client";

const NOW = 1_700_000_000_000;

function infoResponse(overrides: Record<string, unknown> = {}) {
  return {
    postings: [
      {
        posting_number: "123BE456PY78-90YY",
        order_number: "YY-123BE456PY78-90YY",
        status: "on_way",
        status_changed_at: "2026-07-18T09:30:00Z",
        delivery: {
          type: "courier",
          delivery_point_id: "9000000000000001",
          full_address: "г. Москва, ул. Ленина, д. 1",
        },
        estimated_delivery_days: 3,
        delivery_at: "2026-07-22T09:30:00Z",
        storage_expires_at: "2026-07-30T20:59:59Z",
        ...overrides,
      },
    ],
  };
}

function historyResponse() {
  return {
    history: [
      {
        status: "created",
        status_changed_at: "2026-07-14T09:30:00Z",
      },
      {
        status: "on_way",
        status_changed_at: "2026-07-18T09:30:00Z",
      },
      {
        status: "ready_for_shipping",
        status_changed_at: "2026-07-15T12:00:00Z",
      },
    ],
  };
}

function makeClient(handler: (path: string) => any) {
  const calls: Array<{ path: string; body: any }> = [];
  const request = vi.fn(async (path: string, body: any) => {
    calls.push({ path, body });
    return handler(path);
  });
  const client = { request } as unknown as OzonDeliveryApiClient;
  return { client, calls, request };
}

describe("normalizeOzonPostingStatus", () => {
  it("приводит статусы Ozon к нижнему регистру", () => {
    expect(normalizeOzonPostingStatus("ON_WAY")).toBe("on_way");
    expect(normalizeOzonPostingStatus(" in_delivery_point ")).toBe(
      "in_delivery_point",
    );
  });

  it("неизвестный статус превращает в unknown", () => {
    expect(normalizeOzonPostingStatus("posting_received")).toBe("unknown");
    expect(normalizeOzonPostingStatus(undefined)).toBe("unknown");
  });

  it("отдаёт русские подписи и признак завершения", () => {
    expect(ozonPostingStatusLabel("in_delivery_point")).toBe(
      "В пункте выдачи",
    );
    expect(ozonPostingStatusLabel("nonsense")).toBe("Статус уточняется");
    expect(isOzonPostingFinal("DELIVERED")).toBe(true);
    expect(isOzonPostingFinal("canceled")).toBe(true);
    expect(isOzonPostingFinal("on_way")).toBe(false);
  });
});

describe("parseOzonPostingInfo", () => {
  it("разбирает ответ /v1/posting/info", () => {
    const info = parseOzonPostingInfo(infoResponse());
    expect(info).not.toBeNull();
    expect(info).toMatchObject({
      postingNumber: "123BE456PY78-90YY",
      orderNumber: "YY-123BE456PY78-90YY",
      status: "on_way",
      statusLabel: "Доставляется",
      statusChangedAt: "2026-07-18T09:30:00.000Z",
      deliveryType: "courier",
      deliveryPointId: "9000000000000001",
      fullAddress: "г. Москва, ул. Ленина, д. 1",
      estimatedDeliveryDays: 3,
      deliveryAt: "2026-07-22T09:30:00.000Z",
      storageExpiresAt: "2026-07-30T20:59:59.000Z",
    });
  });

  it("подставляет номер, если Ozon его не вернул", () => {
    const data = infoResponse({ posting_number: "" });
    expect(parseOzonPostingInfo(data, "EXT-1")?.postingNumber).toBe("EXT-1");
  });

  it("возвращает null на пустом ответе", () => {
    expect(parseOzonPostingInfo({ postings: [] })).toBeNull();
    expect(parseOzonPostingInfo(null)).toBeNull();
  });
});

describe("parseOzonPostingHistory", () => {
  it("сортирует историю от свежих к старым", () => {
    const history = parseOzonPostingHistory(historyResponse());
    expect(history.map((entry) => entry.status)).toEqual([
      "on_way",
      "ready_for_shipping",
      "created",
    ]);
    expect(history[0].label).toBe("Доставляется");
    expect(history[0].changedAt).toBe("2026-07-18T09:30:00.000Z");
  });

  it("обрезает историю по лимиту", () => {
    expect(parseOzonPostingHistory(historyResponse(), 1)).toHaveLength(1);
  });

  it("возвращает пустой массив без данных", () => {
    expect(parseOzonPostingHistory({})).toEqual([]);
  });
});

describe("OzonDeliveryPostingService", () => {
  it("запрашивает info и history и кэширует результат", async () => {
    const { client, calls } = makeClient((path) =>
      path === OZON_POSTING_INFO_PATH
        ? { ok: true, status: 200, data: infoResponse(), traceId: "trace-1" }
        : { ok: true, status: 200, data: historyResponse() },
    );
    const service = new OzonDeliveryPostingService({
      client,
      now: () => NOW,
    });

    const first = await service.getTracking("123BE456PY78-90YY");
    expect(first.success).toBe(true);
    expect(first.info?.status).toBe("on_way");
    expect(first.history).toHaveLength(3);
    expect(first.cached).toBeUndefined();
    expect(calls.map((call) => call.path).sort()).toEqual(
      [OZON_POSTING_INFO_PATH, OZON_POSTING_STATUS_HISTORY_PATH].sort(),
    );
    expect(calls.find((call) => call.path === OZON_POSTING_INFO_PATH)?.body).toEqual({
      posting_numbers: ["123BE456PY78-90YY"],
    });
    expect(
      calls.find((call) => call.path === OZON_POSTING_STATUS_HISTORY_PATH)?.body,
    ).toEqual({ posting_number: "123BE456PY78-90YY" });

    const second = await service.getTracking("123BE456PY78-90YY");
    expect(second.cached).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("force обходит кэш", async () => {
    const { client, calls } = makeClient((path) =>
      path === OZON_POSTING_INFO_PATH
        ? { ok: true, status: 200, data: infoResponse() }
        : { ok: true, status: 200, data: historyResponse() },
    );
    const service = new OzonDeliveryPostingService({ client, now: () => NOW });

    await service.getTracking("123BE456PY78-90YY");
    await service.getTracking("123BE456PY78-90YY", { force: true });
    expect(calls).toHaveLength(4);
  });

  it("404 превращает в not_found", async () => {
    const { client } = makeClient(() => ({
      ok: false,
      status: 404,
      error: { code: "http_error", message: "HTTP 404" },
    }));
    const service = new OzonDeliveryPostingService({ client, now: () => NOW });

    const result = await service.getTracking("123BE456PY78-90YY");
    expect(result.success).toBe(false);
    expect(result.code).toBe("not_found");
    expect(result.error).toBe("Отправление не найдено в Ozon");
  });

  it("ошибку API отдаёт как api_error", async () => {
    const { client } = makeClient(() => ({
      ok: false,
      status: 429,
      error: { code: "too_many_requests", message: "Слишком много запросов" },
    }));
    const service = new OzonDeliveryPostingService({ client, now: () => NOW });

    const result = await service.getTracking("123BE456PY78-90YY");
    expect(result.success).toBe(false);
    expect(result.code).toBe("api_error");
    expect(result.error).toBe("Слишком много запросов");
    expect(result.status).toBe(429);
  });

  it("недоступная история не ломает статус", async () => {
    const { client } = makeClient((path) =>
      path === OZON_POSTING_INFO_PATH
        ? { ok: true, status: 200, data: infoResponse() }
        : { ok: false, status: 500, error: { code: "server_error", message: "HTTP 500" } },
    );
    const service = new OzonDeliveryPostingService({ client, now: () => NOW });

    const result = await service.getTracking("123BE456PY78-90YY");
    expect(result.success).toBe(true);
    expect(result.info?.status).toBe("on_way");
    expect(result.history).toEqual([]);
  });

  it("пустой номер не уходит в API", async () => {
    const { client, request } = makeClient(() => ({
      ok: true,
      status: 200,
      data: infoResponse(),
    }));
    const service = new OzonDeliveryPostingService({ client, now: () => NOW });

    const result = await service.getTracking("   ");
    expect(result.success).toBe(false);
    expect(result.code).toBe("invalid_number");
    expect(request).not.toHaveBeenCalled();
  });
});
