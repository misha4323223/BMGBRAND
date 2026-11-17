import { describe, it, expect, vi } from "vitest";
import {
  OZON_POSTING_APPROVE_PATH,
  OZON_POSTING_LABEL_PATH,
  OzonDeliveryPostingService,
  buildOzonTrackingAddonUpdate,
  extractOzonLabelPdf,
  isOzonApproveRequired,
  isOzonStatusNotifiable,
  mapOzonPostingStatusToOrderStatus,
  normalizeOzonPostingStatus,
  shouldAdvanceOrderStatus,
  shouldSyncOzonOrder,
  type OzonPostingInfo,
  type OzonPostingTracking,
} from "../ozon-delivery-api/posting";
import { OzonHttpClient } from "../ozon-delivery-api/http";
import type { OzonDeliveryApiClient } from "../ozon-delivery-api/client";

const NOW_ISO = "2026-07-18T10:00:00.000Z";
const PDF = Buffer.from("%PDF-1.4\n%test label\n%%EOF", "latin1");

function makeTracking(
  status: string,
  overrides: Partial<OzonPostingInfo> = {},
): OzonPostingTracking {
  const normalized = normalizeOzonPostingStatus(status);
  return {
    success: true,
    postingNumber: "P-1",
    fetchedAt: NOW_ISO,
    history: [],
    info: {
      postingNumber: "P-1",
      orderNumber: "YY-1",
      status: normalized,
      statusLabel: normalized,
      statusChangedAt: "2026-07-18T09:00:00.000Z",
      deliveryType: "courier",
      deliveryPointId: "9000000000000001",
      fullAddress: "г. Москва, ул. Ленина, д. 1",
      estimatedDeliveryDays: 3,
      deliveryAt: "2026-07-22T09:30:00.000Z",
      storageExpiresAt: null,
      ...overrides,
    },
  };
}

function makeClient(handler: (path: string) => any) {
  const calls: Array<{ path: string; body: any }> = [];
  const request = vi.fn(async (path: string, body: any) => {
    calls.push({ path, body });
    return handler(path);
  });
  const client = { request } as unknown as OzonDeliveryApiClient;
  return { client, calls };
}

describe("статус Ozon → статус заказа", () => {
  it("переводит статусы отправления в статусы сайта", () => {
    expect(mapOzonPostingStatusToOrderStatus("created")).toBe("processing");
    expect(mapOzonPostingStatusToOrderStatus("acceptance_in_progress")).toBe(
      "processing",
    );
    expect(mapOzonPostingStatusToOrderStatus("on_way")).toBe("shipped");
    expect(mapOzonPostingStatusToOrderStatus("in_courier_service")).toBe(
      "shipped",
    );
    expect(mapOzonPostingStatusToOrderStatus("in_delivery_point")).toBe(
      "ready_for_pickup",
    );
    expect(mapOzonPostingStatusToOrderStatus("delivered")).toBe("delivered");
    expect(mapOzonPostingStatusToOrderStatus("canceled")).toBeNull();
    expect(mapOzonPostingStatusToOrderStatus("not_accepted_to_delivery")).toBeNull();
  });

  it("не откатывает статус заказа назад", () => {
    expect(shouldAdvanceOrderStatus("processing", "shipped")).toBe(true);
    expect(shouldAdvanceOrderStatus("shipped", "ready_for_pickup")).toBe(true);
    expect(shouldAdvanceOrderStatus("delivered", "shipped")).toBe(false);
    expect(shouldAdvanceOrderStatus("paid", "processing")).toBe(true);
    expect(shouldAdvanceOrderStatus("cancelled", "shipped")).toBe(false);
    expect(shouldAdvanceOrderStatus("unknown", "shipped")).toBe(false);
  });

  it("подтверждение требуется только для created/forming_failed", () => {
    expect(isOzonApproveRequired("created")).toBe(true);
    expect(isOzonApproveRequired("FORMING_FAILED")).toBe(true);
    expect(isOzonApproveRequired("ready_for_shipping")).toBe(false);
    expect(isOzonApproveRequired("on_way")).toBe(false);
    expect(isOzonApproveRequired(undefined)).toBe(false);
  });

  it("выбирает только открытые отправления", () => {
    expect(
      shouldSyncOzonOrder("paid", { ozonPostingNumber: "P-1", ozonStatus: "created" }),
    ).toBe(true);
    expect(
      shouldSyncOzonOrder("shipped", { ozonPostingNumber: "P-1", ozonStatus: "on_way" }),
    ).toBe(true);
    expect(
      shouldSyncOzonOrder("delivered", { ozonPostingNumber: "P-1", ozonStatus: "delivered" }),
    ).toBe(false);
    expect(
      shouldSyncOzonOrder("cancelled", { ozonPostingNumber: "P-1" }),
    ).toBe(false);
    expect(shouldSyncOzonOrder("paid", { ozonPostingNumber: "   " })).toBe(false);
    expect(shouldSyncOzonOrder("paid", null)).toBe(false);
  });
});

describe("обновление addon_data статусом Ozon", () => {
  it("пишет статус, адрес и дату доставки", () => {
    const { addon, notifyStatus } = buildOzonTrackingAddonUpdate(
      { ozonOrderId: "123" },
      makeTracking("on_way"),
      NOW_ISO,
    );
    expect(notifyStatus).toBe("on_way");
    expect(addon).toMatchObject({
      ozonOrderId: "123",
      ozonStatus: "on_way",
      ozonStatusLabel: "on_way",
      ozonStatusSyncedAt: NOW_ISO,
      ozonPointAddress: "г. Москва, ул. Ленина, д. 1",
      ozonDeliveryAt: "2026-07-22T09:30:00.000Z",
      ozonNotifiedStatuses: ["on_way"],
    });
  });

  it("не повторяет уведомление о том же статусе", () => {
    const first = buildOzonTrackingAddonUpdate({}, makeTracking("on_way"), NOW_ISO);
    const second = buildOzonTrackingAddonUpdate(
      first.addon,
      makeTracking("on_way"),
      NOW_ISO,
    );
    expect(second.notifyStatus).toBeNull();
    expect(second.addon.ozonNotifiedStatuses).toEqual(["on_way"]);
  });

  it("уведомляет о прибытии в ПВЗ и выдаче по одному разу", () => {
    const onWay = buildOzonTrackingAddonUpdate({}, makeTracking("on_way"), NOW_ISO);
    const pickup = buildOzonTrackingAddonUpdate(
      onWay.addon,
      makeTracking("in_delivery_point"),
      NOW_ISO,
    );
    expect(pickup.notifyStatus).toBe("in_delivery_point");
    const delivered = buildOzonTrackingAddonUpdate(
      pickup.addon,
      makeTracking("delivered"),
      NOW_ISO,
    );
    expect(delivered.notifyStatus).toBe("delivered");
    expect(delivered.addon.ozonNotifiedStatuses).toEqual([
      "on_way",
      "in_delivery_point",
      "delivered",
    ]);
  });

  it("не уведомляет о промежуточных статусах", () => {
    for (const status of ["created", "forming", "ready_for_shipping", "in_container"]) {
      expect(isOzonStatusNotifiable(status)).toBe(false);
      expect(
        buildOzonTrackingAddonUpdate({}, makeTracking(status), NOW_ISO).notifyStatus,
      ).toBeNull();
    }
    expect(isOzonStatusNotifiable("on_way")).toBe(true);
  });
});

describe("PDF-этикетка Ozon", () => {
  it("отдаёт PDF как есть", () => {
    expect(extractOzonLabelPdf(PDF, "application/pdf")).toEqual(PDF);
  });

  it("декодирует base64 из JSON", () => {
    const body = Buffer.from(
      JSON.stringify({ label: `data:application/pdf;base64,${PDF.toString("base64")}` }),
      "utf8",
    );
    expect(extractOzonLabelPdf(body, "application/json")).toEqual(PDF);
  });

  it("возвращает null на мусоре и пустом ответе", () => {
    expect(extractOzonLabelPdf(Buffer.from("not a pdf"), "text/plain")).toBeNull();
    expect(extractOzonLabelPdf(Buffer.from(JSON.stringify({ ok: true })), "application/json")).toBeNull();
    expect(extractOzonLabelPdf(undefined, "application/pdf")).toBeNull();
  });
});

describe("approve и label через сервис", () => {
  it("подтверждает отправление", async () => {
    const { client, calls } = makeClient(() => ({ ok: true, status: 200 }));
    const service = new OzonDeliveryPostingService({ client, now: () => 0 });

    const result = await service.approve("P-1");
    expect(result.success).toBe(true);
    expect(calls[0]).toEqual({
      path: OZON_POSTING_APPROVE_PATH,
      body: { posting_number: "P-1" },
    });
  });

  it("пробрасывает NotEnoughBalance", async () => {
    const { client } = makeClient(() => ({
      ok: false,
      status: 400,
      error: {
        code: "NotEnoughBalance",
        message: "Недостаточно средств на балансе",
      },
    }));
    const service = new OzonDeliveryPostingService({ client, now: () => 0 });

    const result = await service.approve("P-1");
    expect(result.success).toBe(false);
    expect(result.code).toBe("NotEnoughBalance");
    expect(result.error).toBe("Недостаточно средств на балансе");
  });

  it("скачивает PDF-этикетку", async () => {
    const { client, calls } = makeClient(() => ({
      ok: true,
      status: 200,
      bytes: PDF,
      contentType: "application/pdf",
    }));
    const service = new OzonDeliveryPostingService({ client, now: () => 0 });

    const result = await service.getLabel("P-1");
    expect(result.success).toBe(true);
    expect(result.pdf).toEqual(PDF);
    expect(calls[0].path).toBe(OZON_POSTING_LABEL_PATH);
  });

  it("ошибку label отдаёт с кодом", async () => {
    const { client } = makeClient(() => ({
      ok: false,
      status: 400,
      error: { code: "PostingNotReady", message: "Отправление не готово" },
    }));
    const service = new OzonDeliveryPostingService({ client, now: () => 0 });

    const result = await service.getLabel("P-1");
    expect(result.success).toBe(false);
    expect(result.code).toBe("PostingNotReady");
  });
});

describe("OzonHttpClient: бинарный ответ", () => {
  it("сохраняет байты PDF и content-type", async () => {
    const http = new OzonHttpClient({
      fetchImpl: async () =>
        new Response(PDF, {
          status: 200,
          headers: { "content-type": "application/pdf" },
        }),
      attempts: 1,
    });

    const result = await http.post(
      "https://api-delivery.ozon.ru/v1/posting/label",
      { posting_number: "P-1" },
      {},
      { binary: true },
    );

    expect(result.ok).toBe(true);
    expect(result.bytes?.subarray(0, 4).toString("latin1")).toBe("%PDF");
    expect(result.bytes?.equals(PDF)).toBe(true);
    expect(result.contentType).toContain("application/pdf");
  });

  it("разбирает JSON-ошибку при бинарном запросе", async () => {
    const http = new OzonHttpClient({
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { code: "PostingNotFound", message: "Нет" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      attempts: 1,
    });

    const result = await http.post(
      "https://api-delivery.ozon.ru/v1/posting/label",
      { posting_number: "P-1" },
      {},
      { binary: true },
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe(404);
    expect(result.data?.error?.code).toBe("PostingNotFound");
  });
});
