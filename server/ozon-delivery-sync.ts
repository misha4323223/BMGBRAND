/**
 * Синхронизация статусов отправлений Ozon Delivery API.
 *
 * Каждые 15 минут (и по кнопке в админке) опрашивает открытые отправления:
 *  - пишет статус в addon_data (карточка заказа в админке и кабинете);
 *  - двигает статус заказа только вперёд и синхронизирует Bitrix24 + push;
 *  - один раз на статус шлёт письмо: отправлен / в ПВЗ / получен.
 *
 * Сборку здесь НЕ подтверждаем: approve запускает часы отгрузки Ozon, а сроки
 * у магазина разные (от дня до месяца у предзаказа). Подтверждение делает
 * менеджер при упаковке или планировщик предзаказов — ozon-delivery-approve.ts.
 *
 * Дубли исключены на двух уровнях: lease-ключ в bonus_settings (второй
 * инстанс не начнёт проход) и отметка ozonNotifiedStatuses в addon_data.
 */

import { logError, logInfo, logWarn } from "./logger";
import { storage } from "./storage";
import { ozonDeliveryApi } from "./ozon-delivery-api";
import {
  buildOzonTrackingAddonUpdate,
  mapOzonPostingStatusToOrderStatus,
  shouldAdvanceOrderStatus,
  shouldSyncOzonOrder,
  type OzonPostingStatus,
} from "./ozon-delivery-api/posting";
import { getOzonDeliveryStatusEmailHtml, sendEmail } from "./email";
import { orderStatusPushPayload, sendPushToUser } from "./push-service";
import { syncOrderStatusToBitrix } from "./bitrix24";

export const OZON_STATUS_SYNC_INTERVAL_MS = 15 * 60 * 1000;
const OZON_SYNC_FIRST_DELAY_MS = 2 * 60 * 1000;
const OZON_SYNC_MAX_ORDERS = 40;
const OZON_SYNC_LOCK_KEY = "ozon_delivery_status_sync_at";
const OZON_SYNC_LOCK_TTL_MS = 10 * 60 * 1000;

let isOzonSyncRunning = false;
let isOzonSyncStarted = false;

export interface OzonStatusSyncStats {
  checked: number;
  updated: number;
  emailed: number;
  failed: number;
  skipped: boolean;
}

function parseJson(value: unknown): any {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") return value;
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function readAddon(order: any): any {
  const addon = parseJson(order?.addonData);
  return addon && typeof addon === "object" && !Array.isArray(addon) ? addon : {};
}

function readPostingNumber(addon: any): string | null {
  const posting = addon?.ozonPostingNumber;
  return typeof posting === "string" && posting.trim() ? posting.trim() : null;
}

export function ozonDeliveryStatusEmailSubject(
  orderId: number,
  status: OzonPostingStatus | string,
): string {
  switch (status) {
    case "on_way":
      return `Заказ #${orderId} отправлен — BOOOMERANGS`;
    case "in_delivery_point":
      return `Заказ #${orderId} ждёт вас в пункте выдачи — BOOOMERANGS`;
    case "delivered":
      return `Заказ #${orderId} получен — спасибо!`;
    default:
      return `Заказ #${orderId}: статус доставки обновлён`;
  }
}

async function saveAddon(orderId: number, addon: any): Promise<void> {
  await storage.updateOrderAddonData(orderId, JSON.stringify(addon));
}

export async function runOzonDeliveryStatusSync(
  options: { force?: boolean } = {},
): Promise<OzonStatusSyncStats> {
  const stats: OzonStatusSyncStats = {
    checked: 0,
    updated: 0,
    emailed: 0,
    failed: 0,
    skipped: false,
  };

  if (isOzonSyncRunning) {
    stats.skipped = true;
    return stats;
  }
  if (!ozonDeliveryApi.getStatus().configured) return stats;

  isOzonSyncRunning = true;
  try {
    if (!options.force) {
      const now = Date.now();
      const last = Number(
        (await storage.getBonusSetting(OZON_SYNC_LOCK_KEY).catch(() => undefined)) || 0,
      );
      if (Number.isFinite(last) && last > 0 && now - last < OZON_SYNC_LOCK_TTL_MS) {
        logInfo(`[Ozon Sync] Пропуск: другой проход был ${Math.round((now - last) / 1000)} с назад`);
        stats.skipped = true;
        return stats;
      }
      await storage.setBonusSetting(OZON_SYNC_LOCK_KEY, String(now)).catch(() => {});
    }

    const allOrders = await storage.getOrders();
    const candidates = allOrders
      .filter((order) => shouldSyncOzonOrder(order.status, readAddon(order)))
      .slice(0, OZON_SYNC_MAX_ORDERS);

    if (candidates.length === 0) return stats;
    logInfo(`[Ozon Sync] Проверяем ${candidates.length} отправлений Ozon...`);

    for (const candidate of candidates) {
      const postingNumber = readPostingNumber(readAddon(candidate));
      if (!postingNumber) continue;
      stats.checked++;

      try {
        const tracking = await ozonDeliveryApi.getPostingTracking(postingNumber, {
          force: true,
        });
        if (!tracking.success || !tracking.info) {
          stats.failed++;
          logWarn(
            `[Ozon Sync] ${postingNumber}: ${tracking.code || "error"} ${tracking.error || ""}`.trim(),
          );
          continue;
        }

        const freshOrder =
          (await storage.getOrder(candidate.id).catch(() => null)) ?? candidate;
        const addon = readAddon(freshOrder);
        const { addon: updatedAddon, notifyStatus } =
          buildOzonTrackingAddonUpdate(
            addon,
            tracking,
            new Date().toISOString(),
          );

        if (JSON.stringify(updatedAddon) !== JSON.stringify(addon)) {
          await saveAddon(candidate.id, updatedAddon);
        }

        const nextStatus = mapOzonPostingStatusToOrderStatus(tracking.info.status);
        if (
          nextStatus &&
          shouldAdvanceOrderStatus(freshOrder.status, nextStatus)
        ) {
          await storage.updateOrderStatus(candidate.id, nextStatus);
          stats.updated++;
          logInfo(
            `[Ozon Sync] Заказ #${candidate.id}: ${freshOrder.status} -> ${nextStatus} (Ozon: ${tracking.info.status})`,
          );

          const userId = (freshOrder as any).userId;
          if (userId) {
            const payload = orderStatusPushPayload(candidate.id, nextStatus);
            if (payload) {
              sendPushToUser(String(userId), payload).catch(() => {});
            }
          }

          // Партнёрская комиссия подтверждается автоматически при выдаче —
          // ровно так же, как при ручной смене статуса в админке.
          if (nextStatus === "delivered") {
            storage
              .getCommissionByOrderId(candidate.id)
              .then(async (commission) => {
                if (!commission || commission.status !== "pending") return;
                await storage.updateCommissionStatus(commission.id, "confirmed");
                logInfo(
                  `[Ozon Sync] Комиссия ${commission.id} подтверждена (заказ ${candidate.id} выдан)`,
                );
              })
              .catch((err) =>
                logError(
                  `[Ozon Sync] Commission sync failed for order ${candidate.id}:`,
                  err?.message || err,
                ),
              );
          }

          storage
            .getOrderBitrixDealId(candidate.id)
            .then((dealId) => {
              if (!dealId) return;
              return syncOrderStatusToBitrix(
                candidate.id,
                nextStatus,
                dealId,
              ).catch((err) =>
                logError(
                  `[Ozon Sync] Bitrix sync failed for order ${candidate.id}:`,
                  err?.message || err,
                ),
              );
            })
            .catch((err) =>
              logError(
                `[Ozon Sync] getOrderBitrixDealId failed for order ${candidate.id}:`,
                err?.message || err,
              ),
            );
        }

        if (notifyStatus) {
          const email = (freshOrder as any).customerEmail as string | undefined;
          if (email) {
            try {
              const ok = await sendEmail({
                to: email,
                subject: ozonDeliveryStatusEmailSubject(
                  candidate.id,
                  notifyStatus,
                ),
                html: getOzonDeliveryStatusEmailHtml({
                  orderId: candidate.id,
                  customerName:
                    (freshOrder as any).customerName || "Покупатель",
                  status: notifyStatus,
                  postingNumber,
                  pointAddress: tracking.info.fullAddress,
                  deliveryAt: tracking.info.deliveryAt,
                }),
              });
              if (ok) {
                stats.emailed++;
                logInfo(
                  `[Ozon Sync] Письмо «${notifyStatus}» для заказа #${candidate.id} -> ${email}`,
                );
              } else {
                logWarn(
                  `[Ozon Sync] Письмо «${notifyStatus}» для заказа #${candidate.id} не отправлено (SMTP)`,
                );
              }
            } catch (emailErr: any) {
              logError(
                `[Ozon Sync] Ошибка письма для заказа #${candidate.id}:`,
                emailErr?.message || emailErr,
              );
            }
          }
        }
      } catch (err: any) {
        stats.failed++;
        logError(
          `[Ozon Sync] Ошибка по ${postingNumber}:`,
          err?.message || err,
        );
      }
    }

    logInfo(
      `[Ozon Sync] Готово: проверено ${stats.checked}, обновлено ${stats.updated}, писем ${stats.emailed}, ошибок ${stats.failed}`,
    );
    return stats;
  } catch (err: any) {
    logError("[Ozon Sync] Error:", err?.message || err);
    return stats;
  } finally {
    isOzonSyncRunning = false;
  }
}

/** Первый проход через 2 минуты после старта, дальше каждые 15 минут. */
export function startOzonDeliveryStatusSync(): void {
  if (isOzonSyncStarted) return;
  isOzonSyncStarted = true;

  const timer = setTimeout(() => {
    runOzonDeliveryStatusSync();
    const interval = setInterval(
      () => runOzonDeliveryStatusSync(),
      OZON_STATUS_SYNC_INTERVAL_MS,
    );
    interval.unref?.();
  }, OZON_SYNC_FIRST_DELAY_MS);
  timer.unref?.();
}
