/**
 * Подтверждение сборки (approve) отправления Ozon для заказа магазина.
 *
 * Вызывается не при оплате, а когда заказ реально готов к передаче в
 * логистику: менеджер нажимает кнопку в админке или планировщик предзаказов
 * переводит кампанию в статус «Отправка». Иначе approve запустил бы часы
 * отгрузки Ozon за дни или месяцы до отправки.
 */

import { logInfo, logWarn } from "./logger";
import { storage } from "./storage";
import { ozonDeliveryApi } from "./ozon-delivery-api";

export interface ApproveOzonOrderResult {
  success: boolean;
  skipped?: boolean;
  postingNumber?: string;
  code?: string;
  error?: string;
}

function parseAddon(raw: unknown): any {
  if (raw && typeof raw === "object") return { ...(raw as any) };
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export async function approveOzonPostingForOrder(
  orderId: number,
): Promise<ApproveOzonOrderResult> {
  const order = await storage.getOrder(orderId).catch(() => null);
  if (!order) {
    return { success: false, skipped: true, error: "Заказ не найден" };
  }

  const addon = parseAddon((order as any).addonData);
  const postingNumber =
    typeof addon.ozonPostingNumber === "string"
      ? addon.ozonPostingNumber.trim()
      : "";
  if (!postingNumber) {
    return { success: false, skipped: true };
  }

  // Уже подтверждали (например, менеджер нажал кнопку раньше) — не дублируем:
  // повторный approve вернул бы ошибку и затёр дату подтверждения.
  if (typeof addon.ozonApprovedAt === "string" && addon.ozonApprovedAt) {
    return { success: true, skipped: true, postingNumber };
  }

  if (!ozonDeliveryApi.getStatus().configured) {
    return {
      success: false,
      postingNumber,
      code: "not_configured",
      error:
        "OZON_DELIVERY_API_CLIENT_ID / OZON_DELIVERY_API_CLIENT_SECRET не заданы",
    };
  }

  const approve = await ozonDeliveryApi.approvePosting(postingNumber);
  const next = { ...addon };

  if (approve.success) {
    next.ozonApprovedAt = new Date().toISOString();
    delete next.ozonApproveError;
    delete next.ozonApproveErrorCode;
    delete next.ozonApproveFailedAt;
    await storage.updateOrderAddonData(orderId, JSON.stringify(next)).catch(() => {});
    logInfo(
      `[Ozon Approve] Заказ #${orderId}: отправление ${postingNumber} подтверждено к отгрузке`,
    );
    return { success: true, postingNumber };
  }

  next.ozonApproveError = approve.error || approve.code || "unknown";
  next.ozonApproveErrorCode = approve.code;
  next.ozonApproveFailedAt = new Date().toISOString();
  next.ozonApproveAttempts = Number(next.ozonApproveAttempts || 0) + 1;
  await storage.updateOrderAddonData(orderId, JSON.stringify(next)).catch(() => {});

  logWarn(
    `[Ozon Approve] Заказ #${orderId}: ${approve.code || "error"} ${approve.error || ""}`.trim(),
  );
  if (approve.code === "NotEnoughBalance") {
    logWarn(
      "[Ozon Approve] Пополните баланс в кабинете Ozon Доставки — без него отправление не уйдёт",
    );
  }

  return {
    success: false,
    postingNumber,
    code: approve.code,
    error: approve.error,
  };
}
