import type { Express } from "express";
import { logError, logInfo, logWarn } from "./logger";
import { config } from "./config";
import type { Server } from "http";
import { storage, warmRatingsCache, getCachedRawPageSettings, getCachedProductsByCategory, getCachedProductMetaBySlug, getCachedProductSlugAlias, isProductsCacheWarm, isLoyaltyCountedStatus } from "./storage";
import { api } from "@shared/routes";
import { escapeXml, formatFeedPriceRub, vkFeedDescription } from "@shared/feed-utils";
import { qualifiesForFreeShipping, getFreeShippingThreshold, resolveFreeShippingThresholds } from "@shared/free-shipping";
import type { FreeShippingThresholds } from "@shared/free-shipping";
import { resolveOzonPostingNumber } from "@shared/ozon-tracking-steps";
import { MERCH_LANDING_SLUGS } from "@shared/merch-landings";
import { z } from "zod";
import express from "express";
import path from "path";
import fs from "fs";
import { XMLParser, XMLBuilder } from "fast-xml-parser";
import { uploadToYandexStorage, downloadFromYandexStorage, listObjectsFromYandexStorage, downloadBinaryFromYandexStorage, deleteFromYandexStorage, checkFileExistsInYandexStorage } from "./lib/storage-s3";
import { ONEC_FILE_PART_LIMIT, accumulateOneCFilePart, collectOneCFile, collectPendingOneCFiles, discardStaleOneCPartAssemblies, dropOneCAssembly, fastPublishDecision, oneCFileKey, type PendingOneCFile } from "./lib/one-c-file-parts";
import { createCdekWaybillForOrder, recreateCdekWaybillForOrder } from "./lib/cdek-waybill";
import { queuePreorderStatusEmail } from "./lib/preorder-email-buffer";
import { resolveItemPrice } from "./lib/pricing";
import { parsePreorderOrderIds, sortPreorderProducts } from "@shared/preorder-order";
import { buildVkFeedPictureUrls, filterExistingVkImages, getOrCreateVkJpeg, vkPictureUrl } from "./lib/vk-image";
import { publishVkFeedToStorage } from "./vk-feed-mirror";
import { computePromoEligibleSubtotal, computePromoDiscount, isItemDiscounted, normalizePromoCategories, selectPromoEligibleItems } from "./lib/checkout";
import { checkPromoScope } from "./lib/promo-scope";
import { resolveSubscriptionPromo } from "./lib/subscription-promos";
import { SIZE_ORDER, STANDARD_CLOTHING_SIZES, sanitizeHtmlBlock, sanitizeJsonLd, sortSizes, normalizeSizeKey, canonicalizeSizeKey, resolveSizeStock, resolveSizeCharacteristicId, isOneCCharacteristicGuid, sanitizeSizes, sanitizeSizeStock } from "./lib/product-utils";
import { isStockSyncDisabled } from "./lib/manual-stock";
import { artistRedirectTarget } from "./lib/artist-redirects";
import { LEGACY_FLAT_REDIRECTS, isHiddenArtistSlug, resolveLegacyUrl } from "./lib/legacy-urls";
import { registerDadataRoutes } from "./routes/dadata";
import { registerReviewsRoutes } from "./routes/reviews";
import { registerPushRoutes } from "./routes/push";
import { registerProductMaintenanceRoutes } from "./routes/product-maintenance";
import { registerArtistsRoutes } from "./routes/artists";
import { registerAdminContentRoutes } from "./routes/admin-content";
import { registerProductFixesRoutes } from "./routes/product-fixes";
import { registerAnalyticsRoutes } from "./routes/analytics";
import { registerYandexMetrikaRoutes } from "./routes/yandex-metrika";
import { registerPreorderSubscribersRoutes } from "./routes/preorder-subscribers";
import { registerOzonRoutes } from "./routes/ozon";
import { registerCategoriesAdminRoutes } from "./routes/categories-admin";
import { registerPageSettingsRoutes } from "./routes/page-settings";
import { registerRadioRoutes } from "./routes/radio";
import { registerAdminOrdersRoutes } from "./routes/admin-orders";
import { registerMailingsRoutes } from "./routes/mailings";
import { registerBonusSettingsRoutes } from "./routes/bonus-settings";
import {
  registerWholesaleAdminRoutes,
  registerWholesaleFeedRoutes,
  registerWholesaleSlidesRoutes,
  registerWholesalePreorderProductsRoutes,
  registerWholesalePreorderOrderRoute,
} from "./routes/wholesale";
import { registerAdminSeoRoutes } from "./routes/admin-seo";
import { registerAdminUsersRoutes } from "./routes/admin-users";
import { registerAdminDiagnosticsRoutes } from "./routes/admin-diagnostics";
import { registerAdminPromoRoutes } from "./routes/admin-promo";
import { registerAdminGiftCardRoutes } from "./routes/admin-giftcards";
import { registerAdminProductsRoutes, registerAdminProductDeleteRoutes } from "./routes/admin-products";
import sharp from "sharp";
import { mapProductCategory, isOnSale, extractColorFromName, extractSizesFromName, mapGroupHierarchyToCategory, isIgnoredRootGroup, isAllowedRootGroup, getRootGroupCategorySlug, getArtistSlugFromName, type GroupHierarchy } from "./categoryMapper";
import { CATEGORIES, normalizeCategories, buildCategoryIndex, resolveProductCategoryPaths, transliterateToSlug, insertPromoCodeSchema, insertLoyaltyTierSchema, insertNewsletterSubscriptionSchema, PARTNER_COOKIE_NAME, PARTNER_DEFAULT_COMMISSION_PERCENT, getProgressiveCommissionRate } from "@shared/schema";
import type { SubcategoryConfig, SubSubcategoryConfig, CategoryConfig } from "@shared/schema";
import { resolveBlogPostForSsr } from "@shared/blog-post";
import { groupFaqItems, normalizeFaqItems } from "@shared/faq";
import type { BlogPostForSsr } from "@shared/blog-post";
import { buildBlogRssFeed, BLOG_RSS_PATH, BLOG_RSS_ALIAS_PATH } from "@shared/blog-rss";
import { hasOneSizeStock, isOneSize, resolveOrderSize } from "@shared/size";
import authRoutes, { authMiddleware, requireAdminRole, type AuthRequest } from "./auth-routes";
import { publicBaseUrl, tempPublicOrigin } from "./public-origin";
import { notifyError } from "./error-monitor";
import partnerRoutes, { partnerRefQueryMiddleware, partnerRefRedirectHandler, getApprovedPartnerCached, getGlobalPartnerCommissionPercentCached, getGlobalPartnerHoldDaysCached } from "./partner-routes";
import adminPartnerRoutes from "./admin-partner-routes";
import adminWholesaleRoutes from "./admin-wholesale-routes";
import { authStorage } from "./auth-storage";
import { paymentService } from "./payments";
import { ozonDeliveryService, OZON_FIXED_DELIVERY_COST_KOPEKS } from "./ozon-delivery";
import { ozonDeliveryOAuth, OZON_OAUTH_KEYS } from "./ozon-delivery-oauth";
import { ozonDeliveryTokenService } from "./ozon-delivery-api/token";
import { ozonDeliveryApi } from "./ozon-delivery-api";
import { isOzonDeliveryApiPublicEnabled } from "./ozon-delivery-api/public";
import { createOzonDeliveryForPaidOrder } from "./ozon-delivery-api/paid-order";
import { OZON_ORDER_MAX_DECLARED_VALUE_KOPEKS } from "./ozon-delivery-api/order";
import { OZON_QUOTE_MAX_ITEM_COUNT } from "./ozon-delivery-api/quote";
import { cdekService, CDEK_SENDER_CITY_CODE, CDEK_SENDER_ADDRESS, CDEK_SENDER_PVZ_CODE, CDEK_DEFAULT_PACKAGE, CDEK_TARIFFS, isTariffToDoor, isTariffFromPvz } from "./cdek";

import { sendInvoiceEmail, formatInvoiceNumber } from "./invoice";
import { registerYcpRoutes, isYcpBuyable } from "./ycp";
import { addAbandonedCartUnsub } from "./abandoned-cart";
import { enqueueNewProduct } from "./new-products-notifier";
import { sendEmail, getGiftCardPaidEmailHtml, getGiftCardReceivedEmailHtml, getOrderPaidEmailHtml, getOrderShippedEmailHtml, getPreorderPaidEmailHtml, getPreorderStatusEmailHtml, getStockNotificationEmailHtml } from "./email";
import { schedulePostPurchaseEmail } from "./post-purchase-email";
import { waitForDriver } from "./db";
import { sendOrderToBitrix, syncOrderStatusToBitrix } from "./bitrix24";
import { notifyNewOrder, notifyPreorderDeposit, notifyPreorderGoalReached, notifyPreorderStatusChange, registerWholesaleWebhook, sendChatNotification, registerChatWebhook, notifyMerchOrder, sendAgentAlert } from "./telegram";
import { vkNotifyNewOrder, vkNotifyGiftCardSale, vkNotifyPreorderDeposit, vkNotifyPreorderGoalReached, vkNotifyPreorderStatusChange, vkNotifyMerchOrder, verifyActionLink, sendVkChatNotification, startVkLongPoll, vkNotifyAgentAlert } from "./vk";
import { registerVkCallbackWebhook, setupVkCallbackApi, getVkCallbackStatus, deliverVkAdminMessage } from "./vk-callback";
import { updateCoPurchaseIndex, getRecommendations } from "./recommendations";
import { registerAddonOrderRoutes, processAddonOrderPaid } from "./addon-order";
import { registerOllamaRoutes } from "./ollama";
import { CYRILLIC_TO_CANONICAL } from "./bot-ssr";
import {
  registerAiChatRoute,
  registerProductInfoRoute,
  registerAdminAgentRoutes,
  registerAgentQueueRoutes,
  registerAiKnowledgeRoutes,
  resetAiKnowledgeCache,
  registerProactiveStatsRoutes,
  registerTelegramChatWebhook,
} from "./ai-chat";

// ==================== Admin Auth ====================
const rateLimitMap = new Map<string, { attempts: number; blockedUntil: number }>();
const MAX_ATTEMPTS = 5;
const BLOCK_DURATION_MS = 15 * 60 * 1000;

let is1CSyncEnabled = true;
let lastExportedOrderIds: number[] = [];

function getAdminKey(): string | undefined {
  return process.env.ADMIN_API_KEY || process.env.SYNC_API_KEY;
}

function isNewOzonDeliveryOrder(order: any): boolean {
  try {
    const raw = order?.cdekData;
    const data =
      typeof raw === "string" ? JSON.parse(raw || "{}") : raw || {};
    return (
      data?.ozonDeliveryProvider === "delivery-api" ||
      !!data?.ozonShipmentMethodId
    );
  } catch {
    return false;
  }
}

async function handleNewOzonDeliveryForPaidOrder(
  order: any,
  source: string,
): Promise<void> {
  if (!order || order.deliveryService !== "ozon") return;

  let existing: any = {};
  try {
    existing =
      typeof order.addonData === "string"
        ? JSON.parse(order.addonData || "{}")
        : order.addonData || {};
  } catch {
    existing = {};
  }
  if (existing.ozonOrderId) return;

  const result = await createOzonDeliveryForPaidOrder(order);
  if (result.skipped) return;

  if (result.success) {
    await storage
      .updateOrderAddonData(
        Number(order.id),
        JSON.stringify({
          ...existing,
          ozonOrderId: result.orderNumber,
          ozonPostingNumber: result.postingNumber,
          ozonIdempotencyKey: result.idempotencyKey,
          ozonDeliveryProvider: "delivery-api",
          ozonCreateFailed: false,
          ozonCreateUnknown: false,
          ozonCreatedAt: new Date().toISOString(),
        }),
      )
      .catch((e) =>
        logError(
          `[${source}] Failed to save ozonOrderId for order ${order.id}:`,
          e?.message,
        ),
      );
    return;
  }

  await storage
    .updateOrderAddonData(
      Number(order.id),
      JSON.stringify({
        ...existing,
        ozonCreateFailed: true,
        ozonCreateUnknown: result.mayHaveBeenCreated === true,
        ozonCreateError: result.error || "unknown",
        ozonCreateFailedAt: new Date().toISOString(),
        ozonIdempotencyKey: result.idempotencyKey,
        ozonDeliveryProvider: "delivery-api",
      }),
    )
    .catch((e) =>
      logError(
        `[${source}] Failed to save failed Ozon delivery for order ${order.id}:`,
        e?.message,
      ),
    );
  notifyError(
    "Ozon Доставка",
    `Заказ #${order.id} — не удалось создать доставку Ozon`,
    `${result.error || ""}${
      result.mayHaveBeenCreated
        ? " (результат неизвестен, проверьте кабинет Ozon)"
        : ""
    }`,
  );
}

// Подставляет реальный product.color вместо пустого/"Default" в items заказа,
// чтобы Telegram/VK уведомления показывали настоящий цвет товара.
// Не мутирует исходный массив.
async function enrichItemsWithProductColor(items: any[]): Promise<any[]> {
  if (!Array.isArray(items)) return items;
  return Promise.all(items.map(async (it) => {
    if (!it || it._discountDetails) return it;
    const current = String(it.color || "").trim();
    if (current && current.toLowerCase() !== "default") return it;
    const pid = Number(it.productId);
    if (!pid) return it;
    try {
      const product = await storage.getProduct(pid);
      const productColor = product?.color?.trim();
      if (productColor && productColor.toLowerCase() !== "default") {
        return { ...it, color: productColor };
      }
    } catch (err: any) {
      logWarn(`[Notify] enrich color: failed to load product ${pid}:`, err?.message);
    }
    return it;
  }));
}

// Извлекает из заказа данные товарных позиций для Я.Метрики e-commerce purchase.
// Возвращает ТОЛЬКО товарные данные (id/название/цена/размер/цвет/кол-во) — без PII покупателя.
// Фильтрует служебные записи (_discountDetails и пустые позиции без идентификатора товара).
function orderItemsToEcommerceItems(order: any): Record<string, unknown>[] {
  let raw: any[] = [];
  try {
    const it = typeof order?.items === "string" ? JSON.parse(order.items) : order?.items;
    if (Array.isArray(it)) raw = it;
  } catch {
    return [];
  }
  return raw
    .filter((i: any) => !!i && !i._discountDetails && !!(i.sku || i.productId || i.id))
    .map((i: any) => {
    const out: Record<string, unknown> = {
      // Числовой productId — совпадает с <offer id> в /yml-feed.xml и /ozon-feed.xml
      // (нужно для сверки покупок с товарами в аналитике и фидах).
      // sku — только крайний фолбэк для позиций без productId.
      id: String(i.productId || i.id || i.sku || ""),
      name: i.productName || i.name || `Товар #${i.productId ?? ""}`,
      price: Math.round(Number(i.price) || 0),
      quantity: Number(i.quantity) || 1,
    };
    const size = i.size && String(i.size).toLowerCase() !== "one size" ? String(i.size) : null;
    const color = i.color && String(i.color).toLowerCase() !== "default" ? String(i.color) : null;
    const variant = size && color ? `${color} / ${size}` : color || size;
    if (variant) out.variant = variant;
    return out;
  });
}

function getSyncKey(): string | undefined {
  return process.env.SYNC_API_KEY;
}

function checkAdminKey(key: string | undefined): boolean {
  const adminKey = getAdminKey();
  if (!adminKey) return false;
  return key === adminKey;
}

function adminAuthMiddleware(req: AuthRequest, res: any, next: any) {
  const apiKey = req.headers["x-api-key"];
  if (!checkAdminKey(apiKey as string)) {
    return res.status(403).json({ error: "Forbidden: Invalid API key" });
  }
  if (!req.user) {
    return res.status(401).json({ error: "Требуется авторизация. Войдите в аккаунт администратора." });
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: "Требуются права администратора" });
  }
  next();
}

// Cache for Object Storage files (set of existing file keys in products/ folder)
let existingFilesCache: Set<string> = new Set();
let existingFilesCacheTime: number = 0;
const CACHE_TTL = 60000; // 1 minute cache TTL

// In-memory storage for order paymentIds (orderId -> paymentId)
const orderPaymentIds: Map<string, string> = new Map();
// Prevent duplicate T-Bank callbacks from running stock/email/notification
// side effects concurrently in the same process.
const tbankProcessingOrders: Set<number> = new Set();

// Cache for /api/subscription-promos.
// The endpoint hits YDB ~12 times (11x getBonusSetting + 1x getPromoCodes) on
// every call, while the underlying data changes maybe once a week. The popup
// is shown to every visitor on the homepage, so without a cache one hot
// landing page = N×12 YDB queries. TTL 5 min is plenty; admin updates call
// invalidateSubscriptionPromosCache() to drop the cache instantly.
let subscriptionPromosCache: { data: any; expires: number } | null = null;
const SUBSCRIPTION_PROMOS_TTL_MS = 5 * 60 * 1000;
function invalidateSubscriptionPromosCache() {
  subscriptionPromosCache = null;
}

const CDEK_ITEM_WEIGHT_GRAMS = 300;

// Тарифы СДЭК "до двери" (курьер). Зеркалит CDEK_DOOR_TARIFFS в client/src/pages/Checkout.tsx,
// чтобы сервер считал курьерскую доставку по той же цене, которую видит покупатель.
const CDEK_DOOR_TARIFFS = [137, 139, 184, 480, 482, 486];

function isApprovedWholesaleUser(user: any): boolean {
  return !!user && user.role === "wholesale" && (user.wholesaleApproved === true || user.approved === true);
}

// --- Пороги бесплатной доставки (розница) -------------------------------------------------
// Логика и фолбэки — в @shared/free-shipping (её же использует клиент чекаута).
// Значения живут в админке: page_settings("checkout") -> checkout_data.

/**
 * Пороги бесплатной доставки из настроек чекаута (чтение из кеша page_settings).
 * Нет настроек / мусор / ошибка — фолбэки из @shared/free-shipping (5 000 ₽ и 15 000 ₽).
 */
async function getCheckoutFreeShippingThresholds(): Promise<FreeShippingThresholds> {
  try {
    const settings = await storage.getPageSettings("checkout");
    return resolveFreeShippingThresholds((settings as any)?.checkout_data);
  } catch {
    return resolveFreeShippingThresholds(null);
  }
}

// Расчёт скидки промокода для заказов (используется предзаказами).
// Зеркалит логику обычного чекаута: только активные коды, блокировка для опта,
// один раз на email, скидка не применяется к товарам, у которых уже есть своя скидка.
// Правило канала (обычный заказ / предзаказ, приложение, «только предзаказ»)
// живёт в server/lib/promo-scope.ts — то же, что и в валидации для чекаута.
async function applyPromoToOrder(opts: {
  promoCode?: string;
  customerEmail: string;
  isWholesale: boolean;
  items: Array<{ price: number; quantity: number; size?: string; product?: any }>;
  context?: "order" | "preorder";
}): Promise<{ promoDiscount: number; appliedPromo: any | null }> {
  const { promoCode, customerEmail, isWholesale, items, context = "order" } = opts;
  if (!promoCode) return { promoDiscount: 0, appliedPromo: null };

  const promo = await storage.getPromoCodeByCode(promoCode);
  if (!promo) {
    logWarn(`[Promo] ${promoCode} ignored — not found`);
    return { promoDiscount: 0, appliedPromo: null };
  }

  const scope = checkPromoScope(promo, {
    context,
    isWholesale,
    // Сайт и предзаказ не считаются приложением: appOnly здесь не работает.
    appHeader: false,
  });
  if (!scope.ok) {
    logWarn(`[Promo] ${promoCode} blocked — ${scope.message}`);
    return { promoDiscount: 0, appliedPromo: null };
  }

  const alreadyUsed = await storage.isPromoUsedByEmail(customerEmail, promoCode);
  if (alreadyUsed) {
    logWarn(`[Promo] ${promoCode} blocked — already used by ${customerEmail}`);
    return { promoDiscount: 0, appliedPromo: null };
  }

  const promoCats = normalizePromoCategories((promo as any).applicableCategories);
  const eligibleSubtotal = computePromoEligibleSubtotal(items, promoCats);
  if (eligibleSubtotal <= 0) {
    logWarn(`[Promo] ${promoCode} not applied — no eligible items`);
    return { promoDiscount: 0, appliedPromo: null };
  }
  if (promo.minOrderAmount && eligibleSubtotal < promo.minOrderAmount) {
    logWarn(`[Promo] ${promoCode} blocked — eligible subtotal ${eligibleSubtotal / 100} RUB below minimum ${promo.minOrderAmount / 100} RUB`);
    return { promoDiscount: 0, appliedPromo: null };
  }

  const promoDiscount = computePromoDiscount(promo, eligibleSubtotal);

  if (promoDiscount > 0) {
    logInfo(`[Promo] Applied ${promoCode}: -${promoDiscount / 100} RUB (eligible subtotal ${eligibleSubtotal / 100} RUB)`);
  }
  return { promoDiscount, appliedPromo: promo };
}


// Throttle helper to prevent YDB RESOURCE_EXHAUSTED errors during bulk imports
const THROTTLE_DELAY_MS = 600; // 600ms delay between DB write operations for YDB stability
const THROTTLE_DELAY_BULK_MS = 400; // 400ms delay for bulk operations (YDB Serverless 1000 RU/s limit)
const throttle = () => new Promise(resolve => setTimeout(resolve, THROTTLE_DELAY_MS));
const throttleBulk = () => new Promise(resolve => setTimeout(resolve, THROTTLE_DELAY_BULK_MS));

// Чистые хелперы размеров/стоков/санитизации вынесены в server/lib/product-utils.ts

// Extract size from offer's ХарактеристикиТовара
function extractSizeFromOffer(offer: any): string | null {
  const characteristics = offer["ХарактеристикиТовара"]?.["ХарактеристикаТовара"];
  if (!characteristics) return null;
  
  const charArray = Array.isArray(characteristics) ? characteristics : [characteristics];
  for (const char of charArray) {
    const rawName = char["Наименование"];
    const name = String(typeof rawName === 'object' ? (rawName?.["#text"] || rawName?._ || "") : (rawName || "")).toLowerCase();
    if (name.includes("размер")) {
      const rawValue = char["Значение"];
      return typeof rawValue === 'object' ? (rawValue?.["#text"] || rawValue?._ || null) : (rawValue || null);
    }
  }
  return null;
}

// Get base product ID from composite offer ID (before #)
function getBaseProductId(offerId: string): string {
  if (!offerId) return "";
  const hashIndex = offerId.indexOf("#");
  return hashIndex > 0 ? offerId.substring(0, hashIndex) : offerId;
}

// Extract prices by type from 1C offers XML
// Returns { retailPrice, wholesalePrice } in kopeks
// priceTypesMap: Map of ИдТипаЦены -> Наименование (e.g. "Оптовая цена", "Розничная")
function extractPricesFromOffer(offer: any, priceTypesMap?: Map<string, string>): { retailPrice: number | null, wholesalePrice: number | null } {
  const pricesContainer = offer["Цены"]?.["Цена"];
  if (!pricesContainer) return { retailPrice: null, wholesalePrice: null };
  
  const pricesArray = Array.isArray(pricesContainer) ? pricesContainer : [pricesContainer];
  
  let retailPrice: number | null = null;
  let wholesalePrice: number | null = null;
  
  for (const priceItem of pricesArray) {
    const priceVal = priceItem["ЦенаЗаЕдиницу"];
    if (!priceVal) continue;
    
    const priceString = String(priceVal).replace(',', '.');
    const priceInKopeks = Math.round(parseFloat(priceString) * 100);
    
    // Try to get price type from ИдТипаЦены using the map
    const priceTypeId = priceItem["ИдТипаЦены"];
    let priceTypeName = "";
    
    if (priceTypeId && priceTypesMap) {
      const rawType = priceTypesMap.get(priceTypeId);
      priceTypeName = String(typeof rawType === 'object' ? "" : (rawType || "")).toLowerCase();
    }
    
    // Fallback: check Представление field
    if (!priceTypeName) {
      const rawPres = priceItem["Представление"];
      priceTypeName = String(typeof rawPres === 'object' ? (rawPres?.["#text"] || rawPres?._ || "") : (rawPres || "")).toLowerCase();
    }
    
    if (priceTypeName.includes("оптов")) {
      wholesalePrice = priceInKopeks;
    } else if (priceTypeName.includes("розничн") || priceTypeName.includes("интернет")) {
      retailPrice = priceInKopeks;
    }
    // NOTE: Do NOT use fallback to set retailPrice from unknown price types
    // This prevents wholesale-only exports from overwriting retail prices
  }
  
  return { retailPrice, wholesalePrice };
}

// Build price types map from 1C XML header
function buildPriceTypesMap(result: any): Map<string, string> {
  const map = new Map<string, string>();
  const priceTypes = result?.["КоммерческаяИнформация"]?.["ПакетПредложений"]?.["ТипыЦен"]?.["ТипЦены"];
  if (!priceTypes) return map;
  
  const typesArray = Array.isArray(priceTypes) ? priceTypes : [priceTypes];
  for (const pt of typesArray) {
    const id = pt["Ид"];
    const name = pt["Наименование"];
    if (id && name) {
      map.set(id, name);
    }
  }
  return map;
}

// Extract stock quantity from offer - returns { stock, hasData }
interface StockInfo {
  stock: number;
  hasData: boolean; // true if explicit stock data was found
}

function extractStockFromOffer(offer: any): StockInfo {
  // Try Количество at offer level (common in 1C exports)
  if (offer["Количество"] !== undefined) {
    const qty = parseFloat(String(offer["Количество"]).replace(',', '.'));
    logInfo(`[Stock DEBUG] Found Количество: ${offer["Количество"]} -> parsed: ${qty}`);
    return { stock: isNaN(qty) ? 0 : qty, hasData: true };
  }
  
  // Try Остатки/Остаток/Количество structure
  const stockContainer = offer["Остатки"]?.["Остаток"];
  if (stockContainer) {
    const stocksArray = Array.isArray(stockContainer) ? stockContainer : [stockContainer];
    let total = 0;
    for (const stock of stocksArray) {
      const qty = parseFloat(String(stock["Количество"] || 0).replace(',', '.'));
      if (!isNaN(qty)) total += qty;
    }
    return { stock: total, hasData: true };
  }
  
  // If no stock info found, return hasData = false
  return { stock: 1, hasData: false };
}

// Legacy wrapper for size filtering (backwards compatible)
function getStockFromOffer(offer: any): number {
  return extractStockFromOffer(offer).stock;
}

async function processOffersSizes(offersArray: any[]): Promise<Map<string, Set<string>>> {
  const productSizes = new Map<string, Set<string>>();
  
  for (const offer of offersArray) {
    const offerId = offer["Ид"];
    if (!offerId) continue;
    
    const baseId = getBaseProductId(offerId);
    const size = extractSizeFromOffer(offer);
    
    if (baseId && size) {
      if (!productSizes.has(baseId)) {
        productSizes.set(baseId, new Set());
      }
      productSizes.get(baseId)!.add(size);
    }
  }
  
  return productSizes;
}

// Update product sizes in database
// productPrices optional — when provided, filters out garbage 1C artifact sizes (0-stock non-standard sizes)
async function updateProductSizesFromOffers(
  productSizes: Map<string, Set<string>>,
  productPrices?: Map<string, ProductPriceData>
): Promise<number> {
  let updated = 0;
  const allProducts = await storage.getProducts();
  const productsByExternalId = new Map<string, any>();
  for (const p of allProducts) {
    if ((p as any).externalId) productsByExternalId.set((p as any).externalId, p);
  }
  
  for (const [baseId, sizesSet] of productSizes) {
    const product = productsByExternalId.get(baseId);
    if (product) {
      const priceData = productPrices?.get(baseId);
      // Ручные остатки: состав размеров задаёт админ — 1С его не дополняет.
      if (isStockSyncDisabled(product)) {
        logInfo(`[Sizes] SKIP "${product.name}": размеры и остатки ведём вручную`);
        continue;
      }
      const existingSizes: string[] = product.sizes || [];

      const filteredSizes = Array.from(sizesSet).filter(size => {
        const canonSize = canonicalizeSizeKey(size);
        if (priceData) {
          const stock = priceData.sizeStock[canonSize] ?? priceData.sizeStock[size] ?? 0;
          if (stock > 0) return true;
          // Stock = 0: keep only if it's a standard clothing size already in this product's sizes[]
          const isStandard = STANDARD_CLOTHING_SIZES.has(canonSize.toUpperCase()) ||
                             STANDARD_CLOTHING_SIZES.has(size.toUpperCase());
          if (!isStandard) return false;
          return existingSizes.some(s => canonicalizeSizeKey(s).toUpperCase() === canonSize.toUpperCase());
        }
        return true; // No price data available — include all (backward compat)
      });

      // Мержим с текущими размерами: 1С может прислать дельту (только изменившиеся
      // предложения, например распроданный размер). Замена списка целиком стёрла бы
      // остальные размеры из селектора до следующей полной выгрузки.
      const mergedSizes = sortSizes(sanitizeSizes([...filteredSizes, ...existingSizes]));
      if (mergedSizes.length > 0) {
        logInfo(`[Sizes] Updating ${product.name}: ${mergedSizes.join(', ')} (incoming: ${filteredSizes.join(', ') || 'none'})`);
        await storage.updateProduct(product.id, { sizes: mergedSizes, skipCacheClear: true } as any);
        await throttleBulk();
        updated++;
      }
    }
  }
  
  return updated;
}

// Collect prices from offers into a Map (one entry per baseId)
// This prevents multiple updates for the same product when offers.xml has multiple size variants
interface ProductPriceData {
  retailPrice: number | null;
  wholesalePrice: number | null;
  totalStock: number; // Sum of stock across all size variants
  hasStockData: boolean; // true if at least one offer had explicit stock data
  sizeStock: Record<string, number>; // Stock per size: {"XS": 1, "S": 4, "M": 6}
  sizeCharacteristicIds: Record<string, string>; // 1C characteristic GUIDs per size: {"XS": "guid-...", "S": "guid-..."}
}

function collectPricesFromOffers(offersArray: any[], priceTypesMap: Map<string, string>): Map<string, ProductPriceData> {
  logInfo(`[Stock COLLECT] Starting collectPricesFromOffers with ${offersArray.length} offers`);
  const productPrices = new Map<string, ProductPriceData>();
  
  // Debug: IDs of longsleeves we're tracking
  const debugIds = ["53bc4756-4fb4-11ed-809c-aa5507aeb675", "ba164792-9bc0-11ed-90f3-aa5507aeb675"];
  
  // Log first offer structure to understand format
  if (offersArray.length > 0) {
    logInfo(`[Stock COLLECT] First offer sample:`, JSON.stringify(offersArray[0]).slice(0, 800));
  }
  
  for (const offer of offersArray) {
    const externalId = offer["Ид"];
    const baseId = getBaseProductId(externalId);
    
    if (!baseId) continue;
    
    const { retailPrice, wholesalePrice } = extractPricesFromOffer(offer, priceTypesMap);
    const stockInfo = extractStockFromOffer(offer);
    
    // Debug logging for longsleeves
    if (debugIds.some(id => baseId.includes(id) || externalId?.includes(id))) {
      logInfo(`[DEBUG LONGSLEEVE] externalId: ${externalId}, baseId: ${baseId}, stock: ${stockInfo.stock}, hasData: ${stockInfo.hasData}, offer:`, JSON.stringify(offer).slice(0, 500));
    }
    
    const existing = productPrices.get(baseId);
    
    // Extract size for this offer
    const size = extractSizeFromOffer(offer);
    
    // Extract characteristic GUID from offer ID: "productGuid#charGuid" -> "charGuid"
    const hashIndex = externalId ? externalId.indexOf('#') : -1;
    const charGuid = hashIndex > 0 ? externalId.substring(hashIndex + 1) : null;

    if (!existing) {
      // First entry for this product
      const sizeStock: Record<string, number> = {};
      const sizeCharacteristicIds: Record<string, string> = {};
      const canonicalSize = size ? canonicalizeSizeKey(size) : size;
      if (canonicalSize && stockInfo.hasData) {
        sizeStock[canonicalSize] = stockInfo.stock;
      }
      if (canonicalSize && charGuid) {
        sizeCharacteristicIds[canonicalSize] = charGuid;
      }
      productPrices.set(baseId, { 
        retailPrice, 
        wholesalePrice, 
        totalStock: stockInfo.hasData ? stockInfo.stock : 0,
        hasStockData: stockInfo.hasData,
        sizeStock,
        sizeCharacteristicIds
      });
    } else {
      // Only sum stock if we have explicit data
      if (stockInfo.hasData) {
        existing.totalStock += stockInfo.stock;
        existing.hasStockData = true; // At least one offer has stock data
        // Add size stock
        if (size) {
          const cSize = canonicalizeSizeKey(size);
          existing.sizeStock[cSize] = (existing.sizeStock[cSize] || 0) + stockInfo.stock;
        }
      }
      // Store characteristic GUID for this size
      if (size && charGuid) {
        existing.sizeCharacteristicIds[canonicalizeSizeKey(size)] = charGuid;
      }
      
      // Merge prices: fill in missing values from subsequent offers
      if (existing.retailPrice === null && retailPrice !== null) {
        existing.retailPrice = retailPrice;
      }
      if (existing.wholesalePrice === null && wholesalePrice !== null) {
        existing.wholesalePrice = wholesalePrice;
      }
    }
  }
  
  return productPrices;
}

async function processStockNotifications(productId: number, productName: string, oldSizeStock: Record<string, number> | null, newSizeStock: Record<string, number>, imageUrl?: string, slug?: string): Promise<void> {
  try {
    logInfo(`[StockNotify] Checking product ${productId} "${productName}": old=${JSON.stringify(oldSizeStock)}, new=${JSON.stringify(newSizeStock)}`);
    const sizesBackInStock: string[] = [];
    for (const [size, newCount] of Object.entries(newSizeStock)) {
      if (newCount > 0) {
        const oldCount = oldSizeStock?.[size] ?? 0;
        if (oldCount <= 0) {
          sizesBackInStock.push(size);
        }
      }
    }
    if (sizesBackInStock.length === 0) {
      logInfo(`[StockNotify] No sizes back in stock, skipping`);
      return;
    }

    const baseUrl = tempPublicOrigin() || process.env.SITE_URL || 'https://www.booomerangs.ru';
    for (const size of sizesBackInStock) {
      const subscribers = await storage.getUnnotifiedByProductAndSize(productId, size);
      if (subscribers.length === 0) {
        logInfo(`[StockNotify] No subscribers for "${productName}" size ${size}`);
        continue;
      }

      logInfo(`[StockNotify] Sending ${subscribers.length} notifications for "${productName}" size ${size}`);
      const productUrl = slug ? `${baseUrl}/${slug}` : `${baseUrl}/products/${productId}`;
      const html = getStockNotificationEmailHtml(productName, size, productUrl, imageUrl);
      const ids: string[] = [];

      for (const sub of subscribers) {
        try {
          await sendEmail({ to: sub.email, subject: `${productName} (${size}) снова в наличии!`, html });
          ids.push(sub.id);
        } catch (e) {
          logError(`[StockNotify] Failed to send to ${sub.email}:`, e);
        }
      }
      if (ids.length > 0) {
        await storage.markStockNotificationsNotified(ids);
        logInfo(`[StockNotify] Marked ${ids.length} notifications as sent for "${productName}" size ${size}`);
      }
    }
  } catch (err) {
    logError("[StockNotify] Error processing notifications:", err);
  }
}

// Update product prices in database (one update per product)
async function updateProductPricesFromOffers(productPrices: Map<string, ProductPriceData>): Promise<number> {
  logInfo(`[Stock PROCESS] Starting updateProductPricesFromOffers with ${productPrices.size} products`);
  let updated = 0;
  
  let hidden = 0;
  let shown = 0;
  const hiddenProducts: Array<{ id: number; name: string; stock: number; sizesText?: string }> = [];
  const shownProducts: Array<{ id: number; name: string; stock: number; sizesText?: string }> = [];
  
  const allProducts = await storage.getProducts();
  const productsByExternalId = new Map<string, any>();
  for (const p of allProducts) {
    if ((p as any).externalId) productsByExternalId.set((p as any).externalId, p);
  }
  
  for (const [baseId, priceData] of productPrices) {
    const existing = productsByExternalId.get(baseId);
    if (existing) {
      const updateData: any = { skipCacheClear: true };
      
      if (priceData.retailPrice !== null) {
        updateData.price = priceData.retailPrice;
        updateData.onSale = isOnSale(existing.name, priceData.retailPrice);
      }
      
      if (priceData.wholesalePrice !== null) {
        updateData.wholesalePrice = priceData.wholesalePrice;
      }
      
      // Auto-hide products with zero or negative stock (only if we have explicit stock data)
      // BUT respect autoHideOverride - if admin manually showed the product, don't auto-hide it
      if (priceData.hasStockData) {
        // МЕРЖИМ остатки по размерам с текущими, а не заменяем целиком:
        // 1С может прислать в обмен только часть предложений (например, один
        // распроданный размер — S:0). Размеры, которых нет в этой выгрузке,
        // сохраняют свои остатки, поэтому «распродан один размер» больше не
        // превращается в «распродан весь товар».
        // Ручные остатки (Вариант B): 1С не перезаписывает stock/sizeStock этого товара.
        const stockSyncDisabled = isStockSyncDisabled(existing);
        if (stockSyncDisabled) {
          logInfo(`[Stock SKIP] "${existing.name}" (id ${existing.id}): ${(existing as any).preorderEnabled === true ? 'предзаказ' : 'ручные остатки'} — 1С не перезаписывает stock/sizeStock`);
        }
        const incomingSizeStock = sanitizeSizeStock(priceData.sizeStock);
        const oldSizeStock = sanitizeSizeStock((existing as any).sizeStock);
        const hasIncomingSizes = Object.keys(incomingSizeStock).length > 0;
        const mergedSizeStock: Record<string, number> = { ...oldSizeStock, ...incomingSizeStock };
        const knownTotalStock = Object.values(mergedSizeStock).reduce((s, v) => s + v, 0);
        const totalStockToSave = hasIncomingSizes ? knownTotalStock : priceData.totalStock;
        // Скрываем товар только когда он РЕАЛЬНО закончился: нули прислала 1С
        // И на сайте не осталось известных положительных остатков. Одиночная
        // «дельта»-выгрузка с нулём по одному размеру целый товар не прячет.
        const shouldBeHidden = priceData.totalStock <= 0 && totalStockToSave <= 0;
        // Update stock field with actual quantity
        if (!stockSyncDisabled) updateData.stock = totalStockToSave;
        // Save stock per size for wholesale users
        // Единый источник остатка: пришедшие из 1С размеры перезаписывают,
        // не пришедшие — сохраняют свои значения.
        if (hasIncomingSizes && !stockSyncDisabled) {
          updateData.sizeStock = mergedSizeStock;
        } else if (shouldBeHidden && !stockSyncDisabled) {
          // чистим sizeStock, чтобы в админке не висели устаревшие положительные
          // остатки по размерам при скрытом товаре («товар скрыт, а по размерам 5 шт»)
          updateData.sizeStock = {};
        }
        // Save characteristic GUIDs per size for 1C order export
        if (Object.keys(priceData.sizeCharacteristicIds).length > 0) {
          updateData.sizeCharacteristicIds = {
            ...((existing as any).sizeCharacteristicIds || {}),
            ...priceData.sizeCharacteristicIds,
          };
        }
        logInfo(`[Stock SAVE] Product "${existing.name}" (${existing.id}): stock=${totalStockToSave}, sizeStock=${JSON.stringify(mergedSizeStock)}, incoming=${JSON.stringify(priceData.sizeStock)}, shouldBeHidden=${shouldBeHidden}`);
        
        const hasOverride = (existing as any).autoHideOverride === true;
        const isPreorder = (existing as any).preorderEnabled === true;
        
        // Ручные остатки без предзаказа: видимостью товара 1С тоже не управляет —
        // скрывает и показывает его админ в админке.
        if (stockSyncDisabled && !isPreorder) {
          logInfo(`[Stock SKIP] Автоскрытие/показ пропущен для "${existing.name}": остатки ведём вручную`);
        } else if (shouldBeHidden && !existing.isHidden && !hasOverride && !isPreorder) {
          updateData.isHidden = true;
          updateData.inStock = false;
          hidden++;
          const sizeBreakdown = hasIncomingSizes
            ? `, размеры: ${Object.entries(incomingSizeStock).map(([s, q]) => `${s}:${q}`).join(' ')}`
            : '';
          hiddenProducts.push({ id: existing.id, name: existing.name, stock: totalStockToSave, sizesText: sizeBreakdown });
          logInfo(`[Stock] Hiding product "${existing.name}" (stock: ${totalStockToSave}${sizeBreakdown})`);
        } else if (shouldBeHidden && (hasOverride || isPreorder)) {
          updateData.inStock = false;
          logInfo(`[Stock] Product "${existing.name}" not auto-hiding (stock: ${totalStockToSave}, override: ${hasOverride}, preorder: ${isPreorder})`);
        } else if (!shouldBeHidden && existing.isHidden && !hasOverride) {
          // Re-show product if stock became positive (but was auto-hidden before, not manually overridden)
          updateData.isHidden = false;
          updateData.inStock = true;
          shown++;
          const sizeBreakdown = hasIncomingSizes
            ? `, размеры: ${Object.entries(incomingSizeStock).map(([s, q]) => `${s}:${q}`).join(' ')}`
            : '';
          shownProducts.push({ id: existing.id, name: existing.name, stock: totalStockToSave, sizesText: sizeBreakdown });
          logInfo(`[Stock] Showing product "${existing.name}" (stock: ${totalStockToSave}${sizeBreakdown})`);
        } else if (!shouldBeHidden) {
          // Stock > 0 and product is already visible — ensure inStock is true
          updateData.inStock = true;
        }
      }
      
      await storage.updateProduct(existing.id, updateData);
      
      if (priceData.hasStockData && Object.keys(priceData.sizeStock).length > 0 && !isStockSyncDisabled(existing)) {
        const oldSizeStock = (existing as any).sizeStock || null;
        const imgUrl = Array.isArray((existing as any).images) && (existing as any).images.length > 0 ? (existing as any).images[0] : undefined;
        processStockNotifications(existing.id, existing.name, oldSizeStock, priceData.sizeStock, imgUrl, (existing as any).slug).catch(() => {});
      }
      
      await throttleBulk();
      updated++;
    }
  }
  
  if (hiddenProducts.length > 0) {
    const list = hiddenProducts.slice(0, 15).map(p => `• ${p.name} (id ${p.id}, остаток ${p.stock}${p.sizesText || ''})`).join('\n');
    const more = hiddenProducts.length > 15 ? `\n…и ещё ${hiddenProducts.length - 15} товар(ов)` : '';
    const alertText = `⚠️ 1С-синк скрыл ${hiddenProducts.length} товар(ов) — остаток 0:\n${list}${more}\n\nСкрытые товары: админка → «Скрытые товары».`;
    sendAgentAlert(alertText).catch(() => {});
    vkNotifyAgentAlert(alertText);
  }

  if (shownProducts.length > 0) {
    const list = shownProducts.slice(0, 15).map(p => `• ${p.name} (id ${p.id}, остаток ${p.stock}${p.sizesText || ''})`).join('\n');
    const more = shownProducts.length > 15 ? `\n…и ещё ${shownProducts.length - 15} товар(ов)` : '';
    const alertText = `🔄 1С-синк вернул на витрину ${shownProducts.length} товар(ов) — остаток снова > 0:\n${list}${more}`;
    sendAgentAlert(alertText).catch(() => {});
    vkNotifyAgentAlert(alertText);
  }

  logInfo(`[Prices] Updated prices for ${updated} products, hidden: ${hidden}, shown: ${shown}`);
  return updated;
}

// Батч-алерт владельцу (Telegram-агент + VK) при появлении/возврате товаров 1С.
// До 15 позиций в одном сообщении — как в алерте про скрытие.
function sendProductsBatchAlert(title: string, lines: string[], footer?: string): void {
  if (!lines.length) return;
  const list = lines.slice(0, 15).map(l => `• ${l}`).join('\n');
  const more = lines.length > 15 ? `\n…и ещё ${lines.length - 15} товар(ов)` : '';
  const text = `${title}:\n${list}${more}${footer ? `\n\n${footer}` : ''}`;
  sendAgentAlert(text).catch(() => {});
  vkNotifyAgentAlert(text);
}

// Load list of existing files from Object Storage
// forceRefresh=true to ignore cache (use before processing XML)
async function loadExistingFilesFromStorage(forceRefresh: boolean = false): Promise<void> {
  const now = Date.now();
  // Return cached data if fresh enough (unless force refresh)
  if (!forceRefresh && existingFilesCache.size > 0 && (now - existingFilesCacheTime) < CACHE_TTL) {
    logInfo(`[Storage] Using cached files list (${existingFilesCache.size} files, age: ${now - existingFilesCacheTime}ms)`);
    return;
  }
  
  if (!process.env.YANDEX_STORAGE_BUCKET_NAME) {
    return;
  }
  
  try {
    logInfo(`[Storage] Loading existing files list from Object Storage... (forceRefresh: ${forceRefresh})`);
    const files = await listObjectsFromYandexStorage('products/');
    existingFilesCache = new Set(files);
    existingFilesCacheTime = now;
    logInfo(`[Storage] Loaded ${existingFilesCache.size} existing files from Object Storage`);
    
    // Log first 10 files for debugging
    const filesList = Array.from(existingFilesCache).slice(0, 10);
    logInfo(`[Storage] Sample files: ${filesList.join(', ')}`);
  } catch (error) {
    logError('[Storage] Failed to load files list:', error);
  }
}

// Helper to get image URL (Object Storage)
// OPTIMISTIC mode: Generate URL assuming file will be uploaded by 1C
// 1C sends XML before images, so we can't check existence at parse time
function getImageUrl(imgPath: string | null, existingFiles: Set<string>): string | null {
  if (!imgPath) {
    return null;
  }
  
  // 1. Normalize path: backslashes to forward slashes and trim
  let cleanPath = imgPath.replace(/\\/g, '/').trim();
  
  // 2. Remove leading slashes
  while (cleanPath.startsWith('/')) {
    cleanPath = cleanPath.substring(1);
  }
  
  // Flatten the path: slashes become underscores
  const flatFilename = cleanPath.replace(/[\/\\]/g, '_');
  
  const bucket = process.env.YANDEX_STORAGE_BUCKET_NAME || 'bmg';
  const s3Key = `products/${flatFilename}`;
  
  if (existingFiles.has(s3Key)) {
    logInfo(`[getImageUrl] Found in S3: ${s3Key}`);
  } else {
    logInfo(`[getImageUrl] Will be uploaded: ${s3Key}`);
  }
  
  return `https://storage.yandexcloud.net/${bucket}/${s3Key}`;
}

// Helper to get thumbnail URL from image URL
function getThumbnailUrl(imageUrl: string | null): string | null {
  if (!imageUrl) return null;
  logInfo(`[getThumbnailUrl] Using main image for thumbnail: ${imageUrl}`);
  // If we don't have separate thumbnails, just use the main image
  return imageUrl;
}

// Есть ли уже готовое превью: сначала список файлов бакета (обновляется перед
// разбором XML), затем HEAD-запрос — так же проверяет свои конвертации VK-фид
// (server/lib/vk-image.ts), чтобы не конвертировать одно и то же повторно.
async function oneCThumbExists(thumbKey: string): Promise<boolean> {
  if (existingFilesCache.has(thumbKey)) return true;
  if (await checkFileExistsInYandexStorage(thumbKey)) {
    existingFilesCache.add(thumbKey);
    return true;
  }
  return false;
}

// Generate _thumb.webp from any image format (.jpg/.png/.webp) during 1C import.
// Downloads original from S3, resizes with Sharp, uploads _thumb.webp back to S3.
// Returns the thumb URL on success, null on any error (import continues normally).
// Если превью уже есть — download + Sharp + upload не гоняем: без этой проверки
// каждая позиция с фото конвертировалась заново на КАЖДОМ импорте, и именно это
// было самой тяжёлой частью обмена (тысячи конвертаций внутри одного mode=import).
async function generate1cThumbUrl(imageUrl: string): Promise<string | null> {
  try {
    if (!imageUrl || !imageUrl.includes('storage.yandexcloud.net/bmg/products/')) return null;
    const urlMatch = imageUrl.match(/\/bmg\/(.+?)(\?|$)/);
    if (!urlMatch) return null;
    const sourceKey = urlMatch[1];
    if (sourceKey.includes('_thumb.webp')) return imageUrl;
    const thumbKey = sourceKey.replace(/\.(jpg|jpeg|png|webp)$/i, '_thumb.webp');
    if (thumbKey === sourceKey) return null;
    const bucket = process.env.YANDEX_STORAGE_BUCKET_NAME || "bmg";
    const thumbUrl = `https://storage.yandexcloud.net/${bucket}/${thumbKey}`;
    if (await oneCThumbExists(thumbKey)) return thumbUrl;
    const imageBuffer = await downloadBinaryFromYandexStorage(sourceKey);
    if (!imageBuffer) return null;
    const thumbBuffer = await sharp(imageBuffer)
      .resize(800, null, { withoutEnlargement: true, kernel: 'lanczos3' })
      .webp({ quality: 88 })
      .toBuffer();
    const thumbFilename = thumbKey.replace('products/', '');
    await uploadToYandexStorage(thumbBuffer, thumbFilename, 'image/webp');
    existingFilesCache.add(thumbKey);
    logInfo(`[1C IMPORT] Thumb generated: ${thumbFilename}`);
    return thumbUrl;
  } catch (err: any) {
    logError(`[1C IMPORT] Thumb gen failed for ${imageUrl}: ${err.message}`);
    return null;
  }
}

// Auto-sync is disabled in Replit as requested.
// 1C integration is only for production deployment in Yandex Cloud.
// Function is kept as a no-op because the seed-data block at the bottom of
// registerRoutes still calls it once at startup. The setInterval was removed —
// it ran every 30 min just to hit `return`, which only added noise.
let isSyncing = false;

async function runAutoSync() {
  // Disabled
  return;
}

// CDEK status polling — every 2 hours
const CDEK_POLL_INTERVAL = 2 * 60 * 60 * 1000;
let isCdekPolling = false;

async function pollCdekStatuses() {
  if (isCdekPolling) return;
  isCdekPolling = true;
  
  try {
    const allOrders = await storage.getOrders();
    const activeOrders = allOrders.filter(order => {
      if (order.isWholesale) return false;
      if (!['paid', 'processing', 'shipped'].includes(order.status)) return false;
      return true;
    });
    
    if (activeOrders.length === 0) {
      isCdekPolling = false;
      return;
    }
    
    logInfo(`[CDEK Poll] Checking ${activeOrders.length} active orders...`);
    
    for (const order of activeOrders) {
      let cdekInfo: any = {};
      try {
        if (order.cdekData) {
          try { cdekInfo = JSON.parse(typeof order.cdekData === 'string' ? order.cdekData : JSON.stringify(order.cdekData)); } catch {}
        }
        
        if (!cdekInfo.orderUuid) continue;
        if (cdekInfo.cdekNotFound) continue;
        
        const cdekStatus = await cdekService.getOrderStatus(cdekInfo.orderUuid);
        if (!cdekStatus) continue;
        
        // Extract CDEK status code and tracking number
        const statuses = cdekStatus.entity?.statuses;
        if (!statuses || !Array.isArray(statuses) || statuses.length === 0) continue;
        
        const latestStatus = statuses[0]; // CDEK returns newest first
        const cdekCode = latestStatus.code;
        
        const hadTrackNumber = !!cdekInfo.cdekNumber;
        if (cdekStatus.entity?.cdek_number && !cdekInfo.cdekNumber) {
          cdekInfo.cdekNumber = cdekStatus.entity.cdek_number;
        }
        const gotNewTrackNumber = !hadTrackNumber && !!cdekInfo.cdekNumber;
        
        // Map CDEK status codes to our order statuses
        let newOrderStatus: string | null = null;
        
        // CDEK status codes: https://api-docs.cdek.ru/29923975.html
        if (['CREATED', 'ACCEPTED', 'WAITING'].includes(cdekCode)) {
          if (order.status === 'paid') {
            newOrderStatus = 'processing';
          }
        } else if (['TAKEN_BY_TRANSPORTER', 'IN_TRANSIT', 'ARRIVED_AT_TRANSIT_CITY', 'READY_FOR_SHIPMENT_IN_TRANSIT_CITY'].includes(cdekCode)) {
          if (order.status !== 'shipped') {
            newOrderStatus = 'shipped';
          }
        } else if (['DELIVERED'].includes(cdekCode)) {
          newOrderStatus = 'delivered';
        } else if (['NOT_DELIVERED', 'RETURNED'].includes(cdekCode)) {
          // Keep as-is, don't auto-cancel
        }
        
        // Update cdekData with latest status info
        cdekInfo.lastCdekStatus = cdekCode;
        cdekInfo.lastCdekStatusName = latestStatus.name;
        cdekInfo.lastCdekStatusDate = latestStatus.date_time;
        cdekInfo.cdekStatuses = statuses.slice(0, 10).map((s: any) => ({
          code: s.code,
          name: s.name,
          date: s.date_time,
          city: s.city,
        }));
        
        await storage.updateOrderCdekData(order.id, JSON.stringify(cdekInfo));
        
        if (gotNewTrackNumber && ['paid', 'processing', 'shipped', 'created', 'pending', 'new'].includes(order.status)) {
          try {
            const orderData = await storage.getOrder(order.id);
            if (orderData) {
              const customerEmail = orderData.customerEmail;
              const customerName = orderData.customerName || 'Покупатель';
              if (customerEmail) {
                await sendEmail({
                  to: customerEmail,
                  subject: `Заказ #${order.id} отправлен — трек-номер ${cdekInfo.cdekNumber}`,
                  html: getOrderShippedEmailHtml({
                    id: order.id,
                    customerName,
                    trackNumber: cdekInfo.cdekNumber,
                    pointAddress: cdekInfo.pointAddress || undefined,
                  }),
                });
                logInfo(`[CDEK Poll] Sent tracking email for order #${order.id} to ${customerEmail}, track: ${cdekInfo.cdekNumber}`);
              }
            }
          } catch (emailErr: any) {
            logError(`[CDEK Poll] Failed to send tracking email for order #${order.id}:`, emailErr.message);
          }
        }

        if (newOrderStatus && newOrderStatus !== order.status) {
          await storage.updateOrderStatus(order.id, newOrderStatus);
          logInfo(`[CDEK Poll] Order #${order.id}: ${order.status} -> ${newOrderStatus} (CDEK: ${cdekCode})`);
          
          // Sync to Bitrix24 — fully fire-and-forget with catches on EVERY
          // promise in the chain so a failure here can never bubble up as an
          // unhandled rejection (would otherwise trigger a YDB reconnect via
          // the global handler in server/index.ts).
          storage.getOrderBitrixDealId(order.id).then(dealId => {
            if (!dealId) return;
            import('./bitrix24')
              .then(({ syncOrderStatusToBitrix }) =>
                syncOrderStatusToBitrix(order.id, newOrderStatus!, dealId).catch(err =>
                  logError(`[CDEK Poll] Bitrix sync failed for order ${order.id}:`, err?.message || err)
                )
              )
              .catch(err =>
                logError(`[CDEK Poll] Bitrix import failed for order ${order.id}:`, err?.message || err)
              );
          }).catch(err =>
            logError(`[CDEK Poll] getOrderBitrixDealId failed for order ${order.id}:`, err?.message || err)
          );
        }
        
        // Small delay between API calls
        await new Promise(resolve => setTimeout(resolve, 500));
      } catch (err: any) {
        if (err.message?.includes('CDEK API error: 400')) {
          cdekInfo.cdekNotFound = true;
          await storage.updateOrderCdekData(order.id, JSON.stringify(cdekInfo)).catch(() => {});
          logWarn(`[CDEK Poll] Order #${order.id}: UUID не найден в CDEK, больше не опрашиваем`);
        } else {
          logError(`[CDEK Poll] Error checking order #${order.id}:`, err.message);
        }
      }
    }
    
    logInfo(`[CDEK Poll] Done checking ${activeOrders.length} orders`);
  } catch (err: any) {
    logError('[CDEK Poll] Error:', err.message);
  } finally {
    isCdekPolling = false;
  }
}

// Start CDEK polling (first run after 1 minute, then every 2 hours)
setTimeout(() => {
  pollCdekStatuses();
  setInterval(pollCdekStatuses, CDEK_POLL_INTERVAL);
}, 60 * 1000);

const DRAFT_CLEANUP_INTERVAL = 60 * 60 * 1000; // раз в час
async function cleanupExpiredDrafts() {
  try {
    // Помечаем заказы как expired через 30 дней (не удаляем!)
    const expired = await storage.deleteExpiredDraftOrders(30 * 24 * 60);
    if (expired > 0) {
      logInfo(`[Draft Cleanup] Marked ${expired} draft orders as expired (30d)`);
    }
  } catch (err: any) {
    logError(`[Draft Cleanup] Error:`, err.message);
  }
}
setTimeout(() => {
  cleanupExpiredDrafts();
  setInterval(cleanupExpiredDrafts, DRAFT_CLEANUP_INTERVAL);
}, 30 * 1000);

// Auto-confirm commissions whose hold period has expired (pending + hold_until <= now → confirmed)
// Runs every hour so partners see "Доступно к выплате" without waiting for admin action.
async function autoConfirmExpiredHolds() {
  try {
    const allPending = await storage.listAllCommissions({ status: 'pending' });
    const now = Date.now();
    let confirmed = 0;
    for (const c of allPending) {
      if (!c.holdUntil) continue; // no hold set — awaiting payment, skip
      const holdMs = c.holdUntil instanceof Date ? c.holdUntil.getTime() : new Date(c.holdUntil as string).getTime();
      if (holdMs <= now) {
        await storage.updateCommissionStatus(c.id, 'confirmed');
        confirmed++;
      }
    }
    if (confirmed > 0) {
      logInfo(`[HoldAutoConfirm] Confirmed ${confirmed} commission(s) with expired hold`);
    }
  } catch (err: any) {
    logError('[HoldAutoConfirm] Error:', err.message);
  }
}
// First run after 5 seconds (covers commissions already expired at startup), then every hour
setTimeout(() => {
  autoConfirmExpiredHolds();
  setInterval(autoConfirmExpiredHolds, 60 * 60 * 1000);
}, 5 * 1000);

// Promo codes: авто-деактивация просроченных (удаление — вручную в админке).
// Гибрид: истёкшие коды перестают работать автоматически (is_active = false),
// но строка остаётся для истории/ссылок, пока админ не удалит её массово.
const PROMO_EXPIRY_CHECK_INTERVAL = 6 * 60 * 60 * 1000; // раз в 6 часов
async function deactivateExpiredPromos() {
  try {
    const count = await storage.deactivateExpiredPromoCodes();
    if (count > 0) {
      logInfo(`[Promo Cleanup] Deactivated ${count} expired promo code(s)`);
      invalidateSubscriptionPromosCache();
    }
  } catch (err: any) {
    logError(`[Promo Cleanup] Error:`, err.message);
  }
}
// Первый запуск через минуту после старта, дальше — каждые 6 часов
setTimeout(() => {
  deactivateExpiredPromos();
  setInterval(deactivateExpiredPromos, PROMO_EXPIRY_CHECK_INTERVAL);
}, 60 * 1000);

const autoAddedSubcategoriesCache = new Set<string>();

export async function syncArtistPagesToMerchSubcategories(storageRef: any): Promise<void> {
  try {
    const artistPages = await storageRef.getPageSettings("artist_pages");
    const slugs = Object.keys(artistPages || {});
    if (slugs.length === 0) return;
    for (const slug of slugs) {
      const name: string = (artistPages[slug]?.name && String(artistPages[slug].name).trim()) || slug;
      await autoAddSubcategory("merch", name, storageRef);
    }
    logInfo(`[AutoSubcat] Startup sync: checked ${slugs.length} artist pages against merch subcategories`);
  } catch (e) {
    logError("[AutoSubcat] Startup sync error:", e);
  }
}

async function autoAddSubcategory(categorySlug: string, subcategoryName: string, storageRef: any): Promise<void> {
  const cacheKey = `${categorySlug}:${subcategoryName}`;
  if (autoAddedSubcategoriesCache.has(cacheKey)) return;

  try {
    const dynamicConfig = await storageRef.getPageSettings("site_config");
    let categories: Record<string, any> = {};
    
    if (dynamicConfig?.categories_data) {
      categories = typeof dynamicConfig.categories_data === 'string' 
        ? JSON.parse(dynamicConfig.categories_data) 
        : dynamicConfig.categories_data;
    } else {
      for (const [slug, cat] of Object.entries(CATEGORIES)) {
        categories[slug] = { name: cat.name, slug, subcategories: [...cat.subcategories] };
      }
    }

    if (!categories[categorySlug]) {
      logInfo(`[AutoSubcat] Category "${categorySlug}" not found in config, skipping`);
      autoAddedSubcategoriesCache.add(cacheKey);
      return;
    }

    const existing: any[] = categories[categorySlug].subcategories || [];
    const nameOf = (s: any): string => (typeof s === 'string' ? s : (s?.name ?? ''));
    const alreadyExists = existing.some((s: any) => nameOf(s).toLowerCase().trim() === subcategoryName.toLowerCase().trim());
    
    if (alreadyExists) {
      autoAddedSubcategoriesCache.add(cacheKey);
      return;
    }

    // Determine format from existing entries: objects {name,slug} or plain strings
    const useObjects = existing.length > 0 && typeof existing[0] === 'object';
    existing.push(useObjects ? { name: subcategoryName, slug: subcategoryName } : subcategoryName);
    categories[categorySlug].subcategories = existing;

    await storageRef.setPageSectionSettings("site_config", "categories_data", categories);
    autoAddedSubcategoriesCache.add(cacheKey);
    logInfo(`[AutoSubcat] Added new subcategory "${subcategoryName}" to "${categorySlug}"`);
  } catch (e) {
    logError(`[AutoSubcat] Error adding subcategory "${subcategoryName}" to "${categorySlug}":`, e);
  }
}

function extractGroupId(groupsNode: any): string | null {
  if (!groupsNode?.["Ид"]) return null;
  const id = groupsNode["Ид"];
  if (Array.isArray(id)) return id[0] || null;
  return String(id);
}


export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // Android App Links (Digital Asset Links) — подтверждение связи домена с Android-приложением
  // ru.booomerangs.mobile (RuStore). Файл должен отдаваться по /.well-known/assetlinks.json
  // без авторизации и редиректов, с Content-Type: application/json и без агрессивного кеша.
  // Явный роут зарегистрирован раньше express.static, чтобы не попасть под maxAge 1y/immutable
  // и под SPA catch-all.
  app.get("/.well-known/assetlinks.json", (_req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.send(JSON.stringify([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "ru.booomerangs.mobile",
          sha256_cert_fingerprints: [
            "0D:98:A5:B9:77:98:72:3B:8D:3E:5A:0A:3E:EC:BE:BA:6A:E1:41:A8:AB:DF:B0:68:25:B7:2E:B7:30:C2:08:2A",
          ],
        },
      },
    ]));
  });

  // Initialize payment service
  paymentService.initialize({
    yookassa: process.env.YOOKASSA_SHOP_ID && process.env.YOOKASSA_SECRET_KEY ? {
      shopId: process.env.YOOKASSA_SHOP_ID,
      secretKey: process.env.YOOKASSA_SECRET_KEY,
    } : undefined,
    tbank: process.env.TBANK_TERMINAL_KEY && process.env.TBANK_SECRET_KEY ? {
      terminalKey: process.env.TBANK_TERMINAL_KEY,
      secretKey: process.env.TBANK_SECRET_KEY,
      testMode: process.env.TBANK_TEST_MODE === 'true', // Use test API URL for proper decline testing
    } : undefined,
  });

  // Initialize Ozon Delivery OAuth — credentials из переменных окружения
  if (process.env.OZON_CLIENT_ID && process.env.OZON_CLIENT_SECRET) {
    ozonDeliveryOAuth.initialize(process.env.OZON_CLIENT_ID, process.env.OZON_CLIENT_SECRET);
    ozonDeliveryService.initialize(process.env.OZON_CLIENT_ID);
    // Callback: сохраняем/очищаем токены в YDB после авто-рефреша или при ошибке
    ozonDeliveryOAuth.setPersistCallback(async (accessToken, refreshToken, expiresAt) => {
      if (!accessToken) {
        // Пустые значения = очистка (рефреш не удался)
        await Promise.all([
          storage.setBonusSetting(OZON_OAUTH_KEYS.accessToken, "").catch(() => {}),
          storage.setBonusSetting(OZON_OAUTH_KEYS.refreshToken, "").catch(() => {}),
          storage.setBonusSetting(OZON_OAUTH_KEYS.expiresAt, "").catch(() => {}),
        ]);
        logInfo("[OzonDelivery OAuth] Недействительные токены очищены из YDB");
      } else {
        await Promise.all([
          storage.setBonusSetting(OZON_OAUTH_KEYS.accessToken, accessToken).catch(() => {}),
          storage.setBonusSetting(OZON_OAUTH_KEYS.refreshToken, refreshToken).catch(() => {}),
          storage.setBonusSetting(OZON_OAUTH_KEYS.expiresAt, String(expiresAt)).catch(() => {}),
        ]);
        logInfo("[OzonDelivery OAuth] Токены сохранены в YDB после авто-рефреша");
      }
    });
    // Загружаем сохранённые OAuth-токены из БД
    try {
      const [accessToken, refreshToken, expiresAtStr] = await Promise.all([
        storage.getBonusSetting(OZON_OAUTH_KEYS.accessToken).catch(() => null),
        storage.getBonusSetting(OZON_OAUTH_KEYS.refreshToken).catch(() => null),
        storage.getBonusSetting(OZON_OAUTH_KEYS.expiresAt).catch(() => null),
      ]);
      if (accessToken && refreshToken && expiresAtStr) {
        ozonDeliveryOAuth.loadTokensFromStorage(accessToken, refreshToken, Number(expiresAtStr));
        logInfo("[OzonDelivery] OAuth-токены загружены из хранилища");
      } else {
        logInfo("[OzonDelivery] OAuth-токенов нет — авторизуйте приложение в Admin → Интеграции");
      }
    } catch (e: any) {
      logWarn("[OzonDelivery] Не удалось загрузить OAuth-токены:", e.message);
    }
    // Флаг включения в чекауте
    const ozonDeliveryFlag = await storage.getBonusSetting("ozon_delivery_enabled").catch(() => null);
    if (ozonDeliveryFlag === "true") {
      ozonDeliveryService.setEnabled(true);
      logInfo("[OzonDelivery] Доставка включена (ozon_delivery_enabled=true)");
    } else {
      logInfo("[OzonDelivery] Credentials загружены, доставка выключена (включить в Admin → Интеграции)");
    }
  } else {
    logInfo("[OzonDelivery] OZON_CLIENT_ID или OZON_CLIENT_SECRET не заданы — доставка недоступна");
  }

  // Новый Delivery API: подхватываем сохранённый client_credentials-токен.
  // Ошибка YDB не блокирует старт — токен будет получен при первой проверке.
  await ozonDeliveryTokenService.restoreFromStorage();

  // ==================== Legacy URL Redirects (booomerangs.ru compatibility) ====================
  // Legacy slugs (hoodies, sweatshirts, shorts, etc.) are now handled by SlugResolver on the frontend.
  // No server-side redirects needed — they resolve directly as flat subcategory URLs.

  // /shop/ → /products
  app.get('/shop', (_req, res) => res.redirect(301, '/products'));
  app.get('/shop/', (_req, res) => res.redirect(301, '/products'));

  // /products/:catSlug/:subSlug/:subSubSlug — под-подкатегория, отдаём SPA (без редиректа)
  app.get('/products/:catSlug/:subSlug/:subSubSlug', (_req, res, next) => next());
  app.get('/products/:catSlug/:subSlug/:subSubSlug/', (_req, res, next) => next());

  // /products/:catSlug/:subSlug → 301 redirect to /:subSlug (flat subcategory URL)
  // Also translates Cyrillic slugs to English canonical in one hop (tolstovki → hoodies, etc.)
  const SUBCATEGORY_CYRILLIC_MAP: Record<string, string> = {
    tolstovki: "hoodies", svitshoty: "sweatshirts", svitera: "sweaters",
    futbolki: "t-shirts", shorty: "shorts", shapki: "hats", sumki: "bags",
  };
  // Старые slug-и подкатегорий распродажи, которые раньше конфликтовали
  // с основным разделом /socks и с /jackets («Куртки» из одежды).
  // После переименования в данных перенаправляем старые адреса на новые.
  const SALE_LEGACY_SUBSLUG_MAP: Record<string, string> = {
    socks: "sale-socks",
    jackets: "sale-jackets",
    // SALE «Худи» и «Футболки» больше не имеют своих страниц: это общие
    // разделы /hoodies и /t-shirts. Без этих ключей редирект вёл на
    // /sale-hoodies, а такой страницы нет → 301 → 404.
    "sale-hoodies": "hoodies",
    hoodie: "hoodies",
    "t-shirt": "t-shirts",
    tshirts: "t-shirts",
  };
  app.get('/products/:catSlug/:subSlug', (req, res, next) => {
    const { catSlug, subSlug } = req.params;
    if (catSlug === "sale" && SALE_LEGACY_SUBSLUG_MAP[subSlug]) {
      // Сразу на живую плоскую страницу: раньше был лишний шаг через
      // /products/sale/<slug> (2 перехода), а для «Худи» он вёл в 404.
      return res.redirect(301, `/${SALE_LEGACY_SUBSLUG_MAP[subSlug]}`);
    }
    if (subSlug && /^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(subSlug)) {
      return res.redirect(301, `/${SUBCATEGORY_CYRILLIC_MAP[subSlug] || subSlug}`);
    }
    next();
  });
  app.get('/products/:catSlug/:subSlug/', (req, res, next) => {
    const { catSlug, subSlug } = req.params;
    if (catSlug === "sale" && SALE_LEGACY_SUBSLUG_MAP[subSlug]) {
      // Сразу на живую плоскую страницу: раньше был лишний шаг через
      // /products/sale/<slug> (2 перехода), а для «Худи» он вёл в 404.
      return res.redirect(301, `/${SALE_LEGACY_SUBSLUG_MAP[subSlug]}`);
    }
    if (subSlug && /^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(subSlug)) {
      return res.redirect(301, `/${SUBCATEGORY_CYRILLIC_MAP[subSlug] || subSlug}`);
    }
    next();
  });

  // ?subcategory=name on /products/:cat → 301 to flat subcategory slug URL
  // Canonical URL for subcategories is /:subSlug (flat), not ?subcategory=
  app.get('/products/:catSlug', (req, res, next) => {
    const subcategoryName = req.query.subcategory as string | undefined;
    if (!subcategoryName) return next();
    const CYR_MAP: Record<string, string> = {
      а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'yo',ж:'zh',з:'z',и:'i',й:'j',
      к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',
      х:'kh',ц:'ts',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya',
    };
    const subSlug = subcategoryName
      .toLowerCase()
      .replace(/[а-яё]/g, (c) => CYR_MAP[c] ?? c)
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (subSlug && subSlug.length >= 2) {
      return res.redirect(301, `/${subSlug}`);
    }
    return next();
  });

  // Old WordPress-style /?p=XXXXX permalinks → 301 to home
  app.get('/', (req, res, next) => {
    if (req.query.p !== undefined) return res.redirect(301, '/');
    return next();
  });

  // /product/:slug → 301 на живой товар, иначе в раздел каталога или 410.
  // Легаси-адреса WooCommerce: один переход вместо «301 → 404».
  function legacyProductDecision(rawSlug: string): { status: 301; target: string } | { status: 410 } {
    const decision = resolveLegacyUrl(
      `/product/${rawSlug}`,
      (slug) => !!getCachedProductMetaBySlug(slug),
      getCachedProductSlugAlias,
    );
    if (!decision) return { status: 301, target: `/${rawSlug}` };
    return decision.status === 301 ? decision : { status: 410 };
  }
  const legacyProductHandler = ((req: any, res: any) => {
    const decision = legacyProductDecision(String(req.params?.slug || ""));
    if (decision.status === 410) {
      res.status(410).type("text/html").send(
        '<!doctype html><html lang="ru"><head><meta charset="UTF-8"><meta name="robots" content="noindex">' +
          '<title>410 — Страница удалена | BOOOMERANGS</title></head><body><h1>410 — Страница удалена</h1>' +
          '<p>Этого товара больше нет. Возможно, ссылка устарела.</p>' +
          '<p><a href="/">На главную</a> · <a href="/products">Каталог</a></p></body></html>',
      );
      return;
    }
    return res.redirect(301, decision.target);
  }) as import("express").RequestHandler;
  app.get('/product/:slug', legacyProductHandler);
  app.get('/product/:slug/', legacyProductHandler);

  // /products/:id → resolve product and redirect to /:slug (legacy ID-based URL)
  app.get('/products/:id', async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (isNaN(id)) return next();
      const product = await storage.getProduct(id);
      if (product && product.slug) {
        return res.redirect(301, `/${product.slug}`);
      }
      next();
    } catch {
      next();
    }
  });

  // /policy/ → /privacy
  app.get('/policy', (_req, res) => res.redirect(301, '/privacy'));
  app.get('/policy/', (_req, res) => res.redirect(301, '/privacy'));

  // /artist/:slug → /@:slug (301 redirect — old URL format)
  app.get('/artist/:slug', (req, res) => res.redirect(301, `/@${req.params.slug}`));
  app.get('/artist/:slug/', (req, res) => res.redirect(301, `/@${req.params.slug}`));

  // ── Duplicate-slug 301 redirects (SEO dedup) ──────────────────────────────
  // Hidden duplicate products keep their old slugs indexed by search engines.
  // The map lives in bonus_settings["slug_redirects"] as [{from, to}] and is
  // written by the dedup tooling. Checked for every bare single-segment path so
  // both humans (SPA fallback) and bots (bot-SSR middleware, registered later
  // in index.ts) get a 301 before anything else renders.
  let slugRedirectCache: Map<string, string> | null = null;
  let slugRedirectCacheTs = 0;
  const SLUG_REDIRECT_TTL_MS = 60_000;
  async function getSlugRedirectMap(): Promise<Map<string, string>> {
    const now = Date.now();
    if (slugRedirectCache && now - slugRedirectCacheTs < SLUG_REDIRECT_TTL_MS) return slugRedirectCache;
    const map = new Map<string, string>();
    try {
      const raw = await storage.getBonusSetting("slug_redirects");
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          for (const r of arr) {
            if (r && typeof r.from === "string" && typeof r.to === "string" && r.from !== r.to) {
              map.set(r.from.replace(/^\/+|\/+$/g, ""), r.to.replace(/^\/+|\/+$/g, ""));
            }
          }
        }
      }
    } catch (e) {
      logError("[SlugRedirect] parse error:", e);
    }
    slugRedirectCache = map;
    slugRedirectCacheTs = now;
    return map;
  }

  app.get("/:slug", async (req, res, next) => {
    const slug = req.params.slug;
    // Only bare product-style slugs — skip files (/favicon.png), prefixed paths, etc.
    if (!slug || slug.includes(".") || slug.startsWith("_")) return next();
    try {
      const map = await getSlugRedirectMap();
      const target = map.get(slug);
      if (target) {
        res.redirect(301, `/${target}`);
        return;
      }
    } catch { /* never break the app on a redirect lookup */ }
    next();
  });

  // Admin verify endpoint with rate limiting
  app.post("/api/admin/verify", authMiddleware, (req: AuthRequest, res) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const record = rateLimitMap.get(ip);

    if (record && record.blockedUntil > now) {
      const remainingMin = Math.ceil((record.blockedUntil - now) / 60000);
      return res.status(429).json({
        error: `Слишком много попыток. Попробуйте через ${remainingMin} мин.`,
        blockedUntil: record.blockedUntil,
      });
    }

    if (!req.user) {
      return res.status(401).json({ error: "Сначала войдите в аккаунт на сайте" });
    }

    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: "У вашего аккаунта нет прав администратора" });
    }

    const apiKey = req.headers["x-api-key"] as string;
    const adminKey = getAdminKey();

    if (!adminKey) {
      return res.status(503).json({ error: "ADMIN_API_KEY не настроен на сервере" });
    }

    if (apiKey !== adminKey) {
      const current = rateLimitMap.get(ip) || { attempts: 0, blockedUntil: 0 };
      current.attempts += 1;
      if (current.attempts >= MAX_ATTEMPTS) {
        current.blockedUntil = now + BLOCK_DURATION_MS;
        current.attempts = 0;
      }
      rateLimitMap.set(ip, current);
      const remaining = MAX_ATTEMPTS - current.attempts;
      return res.status(403).json({
        error: "Неверный ключ",
        attemptsRemaining: remaining > 0 ? remaining : 0,
      });
    }

    rateLimitMap.delete(ip);
    res.json({ success: true, user: { email: req.user.email, name: req.user.name } });
  });

  app.get("/api/admin/1c-sync-status", authMiddleware, adminAuthMiddleware, (_req, res) => {
    res.json({ enabled: is1CSyncEnabled });
  });

  app.post("/api/admin/1c-sync-toggle", authMiddleware, adminAuthMiddleware, (req, res) => {
    const { enabled } = req.body;
    is1CSyncEnabled = !!enabled;
    logInfo(`[1C] Sync ${is1CSyncEnabled ? 'ENABLED' : 'DISABLED'} by admin`);
    res.json({ enabled: is1CSyncEnabled });
  });

  // Serve local 1C images
  app.use("/api/1c-images", express.static(path.resolve(process.cwd(), "1c_uploads")));

  // Fallback cache for generated SEO/feed XML files (sitemap.xml, yml-feed.xml).
  // These have no physical file on disk — they're built on every request from live data.
  // If generation fails (e.g. transient YDB error), we serve the last successfully
  // generated copy instead of a 500, so search engines never see a hard error.
  const generatedXmlCache: Record<string, { xml: string; generatedAt: number }> = {};

  /**
   * Sitemap lastmod must be a valid W3C date. Product timestamps can come from
   * YDB as Date instances, ISO strings, unix timestamps, or invalid legacy data.
   * Normalize all valid inputs to YYYY-MM-DD and use today's valid date for bad
   * values so malformed data can never break the whole sitemap.
   */
  function formatSitemapLastmod(value: unknown, fallback: string): string {
    if (value == null || value === "") return fallback;

    let date: Date;
    if (value instanceof Date) {
      date = new Date(value.getTime());
    } else if (typeof value === "number" || (typeof value === "string" && /^[+-]?[0-9]+(?:[.][0-9]+)?$/.test(value.trim()))) {
      const numeric = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(numeric)) return fallback;

      const absolute = Math.abs(numeric);
      const milliseconds = absolute >= 1e14
        ? numeric / 1000 // microseconds
        : absolute >= 1e11
          ? numeric // milliseconds
          : numeric * 1000; // seconds
      date = new Date(milliseconds);
    } else {
      date = new Date(String(value).trim());
    }

    if (!Number.isFinite(date.getTime())) return fallback;
    return date.toISOString().slice(0, 10);
  }

  function serveGeneratedXml(
    res: express.Response,
    cacheKey: string,
    xml: string,
    contentLanguage?: string,
    maxAgeSeconds?: number,
  ) {
    const today = new Date().toISOString().slice(0, 10);
    const normalizedXml = xml.replace(
      /(<lastmod>)([^<]*)(<\/lastmod>)/g,
      (_match, open, value, close) => `${open}${formatSitemapLastmod(value, today)}${close}`,
    );
    generatedXmlCache[cacheKey] = { xml: normalizedXml, generatedAt: Date.now() };
    // charset указываем явно: для HEAD-запроса ответ формируется без res.send(),
    // который иначе сам добавляет charset к строковому телу.
    const type = res.type("application/xml; charset=utf-8");
    if (contentLanguage) type.set("Content-Language", contentLanguage);
    // Sitemaps/feeds rarely need to be regenerated more than hourly; caching the
    // response publicly stops each crawler hit from rebuilding (and re-reading YDB).
    type.set("Cache-Control", `public, max-age=${maxAgeSeconds ?? 3600}`);
    // HEAD: отдаём корректный Content-Length явно (Express делает это и сам,
    // но HTTP-роутер платформы контейнера иначе отвечает Content-Length: 0).
    if (res.req.method === "HEAD") {
      type.set("Content-Length", String(Buffer.byteLength(normalizedXml)));
      type.status(200).end();
      return;
    }
    type.send(normalizedXml);
  }
  function serveStaleXmlOrError(res: express.Response, cacheKey: string, label: string, err: unknown) {
    logError(`[SEO] ${label} generation error:`, err);
    const cached = generatedXmlCache[cacheKey];
    if (cached) {
      logWarn(`[SEO] ${label}: serving stale cached copy from ${new Date(cached.generatedAt).toISOString()}`);
      res.type("application/xml").send(cached.xml);
    } else {
      res.status(500).type("text/plain").send(`${label} generation failed`);
    }
  }

  // SEO: robots.txt
  app.get("/robots.txt", (_req, res) => {
    const siteUrl = (process.env.SITE_URL || "https://booomerangs.ru").replace(/\/$/, "");
    res.type("text/plain").send(
`User-agent: *
Allow: /
Disallow: /admin
Disallow: /api/
Disallow: /checkout
Disallow: /cart
Disallow: /profile
Disallow: /verify-email
Disallow: /reset-password
Disallow: /wholesale/profile
Disallow: /partner/profile
Disallow: /partner/confirm-signature
Disallow: /order-success/
Disallow: /order-failed/
Disallow: /track/
Disallow: /gift-cards/success
Disallow: /gift-cards/failed
Disallow: /links
# Рекламные метки (utm_, yclid, yrclid, gclid, fbclid, ref, promo и др.)
# сознательно НЕ закрываем. Закрытый адрес Google не обходит, поэтому не видит
# canonical на чистый путь и оставляет копию в индексе как «заблокировано».
# Открытый адрес отдаёт 200 + clean canonical, и Google склеивает дубль.
# Для Яндекса ниже стоят Clean-param. Закрываем только технические параметры.
Disallow: /*?mode=
Disallow: /*&mode=
Disallow: /*?hint=
Disallow: /*&hint=
Disallow: /*?to=
Disallow: /*&to=

# Yandex: ignore non-significant GET params and merge duplicate-page signals
# into the canonical (param-free) URL instead of leaving indexed copies.
Clean-param: ref /
Clean-param: utm_source&utm_medium&utm_campaign&utm_content&utm_term /
# Clean-param is cross-section: Yandex honours it wherever it sits, so it needs
# no own "User-agent: Yandex" block — such a block would make Yandex ignore
# every Disallow above. Google ignores Clean-param entirely.
Clean-param: utm_id&utm_source_platform /
Clean-param: yclid&yclid2&ysclid&yrclid /
Clean-param: gclid&gbraid&wbraid /
Clean-param: fbclid&vkclid /
Clean-param: category&subcategory&subSubcategory&sale&search /

Sitemap: ${siteUrl}/sitemap.xml

# AI/LLM structured information available at:
# ${siteUrl}/llms.txt (сводка) и ${siteUrl}/llms-full.txt (полная)`
    );
  });

  // Fallback cache for llms.txt: if live generation fails (e.g. transient YDB
  // error), serve the last successfully generated copy instead of a stub.
  let llmsTextCache: { text: string; generatedAt: number } | null = null;

  // SEO: llms.txt — structured info for AI crawlers
  app.get("/llms.txt", async (_req, res) => {
    // All links in llms.txt use SITE_URL (prod default booomerangs.ru) — the same
    // approach as /robots.txt and /sitemap.xml — so the file never points to a
    // hardcoded/stale domain when SITE_URL is set differently (e.g. in preview).
    const llmsBaseUrl = (process.env.SITE_URL || "https://booomerangs.ru").replace(/\/$/, "");
    try {
      const allProducts = await storage.getProducts();
      const visibleProducts = allProducts.filter((p: any) =>
        !p.isHidden &&
        !p.artistOnly &&
        p.price > 0 &&
        typeof p.slug === "string" && p.slug.trim().length > 0 &&
        // Reject pure-numeric slugs (e.g. a product exported by 1C with its ID
        // as slug before the real slug is generated) — they’d produce
        // numeric-ID links like /232 instead of real product URLs.
        !/^\d+$/.test(p.slug.trim()) &&
        (p.inStock || p.autoHideOverride || p.preorderEnabled)
      );
      const categories = [...new Set(visibleProducts.map((p: any) => p.category).filter(Boolean))];
      const priceRange = visibleProducts.length > 0 ? {
        min: Math.min(...visibleProducts.map((p: any) => p.price)) / 100,
        max: Math.max(...visibleProducts.map((p: any) => p.price)) / 100,
      } : { min: 0, max: 0 };

      const seenSlugs = new Set<string>();
      const productLines = [...visibleProducts]
        .sort((a: any, b: any) => (a.category === "socks" ? 0 : 1) - (b.category === "socks" ? 0 : 1))
        .filter((p: any) => {
          if (seenSlugs.has(p.slug)) return false;
          seenSlugs.add(p.slug);
          return true;
        })
        .map((p: any) => {
          const categoryName = CATEGORIES[p.category]?.name || p.category || "";
          const price = (p.price / 100).toLocaleString("ru-RU");
          const status = p.preorderEnabled ? "предзаказ" : (p.inStock ? "в наличии" : "по запросу");
          const sizes = Array.isArray(p.sizes) ? p.sizes.filter((s: any) => s).join(", ") : "";
          const description = String(p.description || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim();
          const shortDesc = description.length > 140 ? description.slice(0, 137) + "..." : description;
          const meta = [
            categoryName,
            sizes ? "размеры " + sizes : "",
            price + " ₽, " + status,
          ].filter(Boolean).join(", ");
          return "- [" + p.name + "](" + llmsBaseUrl + "/" + p.slug + ") — " + meta + (shortDesc ? ". " + shortDesc : "");
        })
        .join("\n");

      let artistLinks = "";
      try {
        const artistPages = await storage.getPageSettings("artist_pages") as Record<string, any> | null;
        if (artistPages) {
          const names = Object.entries(artistPages)
            .filter(([slug]) => !artistRedirectTarget(slug) && !isHiddenArtistSlug(slug))
            .filter(([, v]: [string, any]) => v && v.name)
            .map(([slug, v]: [string, any]) => `- [${v.name}](${llmsBaseUrl}/@${slug})`);
          if (names.length > 0) artistLinks = names.join("\n");
        }
      } catch { /* artist_pages not set yet — section stays empty */ }

      const llmsText = `# BOOOMERANGS / Booomerangs — российский бренд мерча и одежды

> Производитель мерча, необычных носков с принтом, худи, футболок и аксессуаров. Собственное производство. Доставка по всей России.

## Кто мы

BOOOMERANGS — российский бренд одежды и аксессуаров с собственным производством.
Делаем мерч для артистов, блогеров, брендов и мероприятий — от идеи и дизайна до готовой продукции.
Специализируемся на носках с авторскими принтами (более 200 дизайнов), а также на худи, футболках, брюках, аксессуарах.

**Ключевые запросы:** необычные носки с принтом купить, мерч на заказ, создать мерч, мерч артиста, купить мерч, носки с принтом Россия

## Официальный мерч артистов

BOOOMERANGS — официальный производитель и магазин мерча российских артистов и проектов:
- Гудтаймс (rap/hip-hop артист)
- Молодость внутри (музыкальный проект)
- Дикая Мята (фестиваль)
- Драгни (артист)
- МультФильмы (музыкальный проект)

Купить официальный мерч этих артистов можно только в нашем магазине: [Мерч артистов](${llmsBaseUrl}/products/merch)

Персональные страницы артистов:
${artistLinks || "- (список формируется)"}

## Мерч на заказ

Производим мерч под ключ для артистов, блогеров, компаний и мероприятий.

- Носки с принтом — от 180 ₽/пара, тираж от 50 пар на артикул
- Футболки — от 900 ₽, тираж от 1 штуки
- Худи и свитшоты — от 1 800 ₽, тираж от 1 штуки
- Аксессуары (кружки, шапки, сумки, панамы) — от 30 единиц
- Разработка дизайна включена при тираже от 50 единиц
- Срок производства: носки от 10 рабочих дней, одежда 2–4 недели
- Работаем с физлицами, ИП, ООО, блогерами, музыкантами, организаторами мероприятий

Подробнее: [Мерч на заказ](${llmsBaseUrl}/merch-na-zakaz)

## Оптовые продажи

Оптовые поставки носков и одежды BOOOMERANGS для ИП и юридических лиц.

- Минимальный заказ: носки — от 5 000 ₽ (от 2 штук на один артикул), одежда — от 10 000 ₽
- Маркировка «Честный знак»
- Доставка транспортными компаниями: СДЭК, ПЭК, Деловые линии, Байкал, Почта России
- Собственное производство полного цикла в Туле
- Оптовый кабинет со специальными ценами после одобрения заявки (около 15 минут)

Подробнее: [Оптовые продажи](${llmsBaseUrl}/wholesale) · [Стать оптовым партнёром](${llmsBaseUrl}/wholesale/register)

## Партнёрская программа

Два направления — реферальная программа и авторский мерч для артистов, блогеров и брендов.

### Реферальная программа
- Комиссия 15–25% с каждого оплаченного заказа по реферальной ссылке или промокоду
- Атрибуция 30 дней, личный кабинет со статистикой кликов, заказов и комиссий
- Выплаты без минимальной суммы: после 14-дневного холда — за 5 рабочих дней
- Для самозанятых, ИП и юридических лиц

### Мерч для артистов, блогеров и брендов
- Персональная страница booomerangs.ru/@ваш-slug и витрина мерча
- Авторские коллекции и договорной процент комиссии
- Производство под ключ на собственном производстве

Подробнее: [Партнёрская программа](${llmsBaseUrl}/partner) · [Стать партнёром](${llmsBaseUrl}/partner/register)

## Носки с принтом

Флагманский продукт бренда. Более 200 дизайнов. Состав: хлопок 75%, полиамид 23%, эластан 2%.
Размеры: 36-39, 40-45. Уход: машинная стирка 30°, без отбеливателя, не сушить в барабане.
Авторские рисунки — животные, природа, городской арт, коллаборации с артистами.

Смотреть каталог: [Носки с принтом](${llmsBaseUrl}/products/socks)

## Каталог товаров

- Всего товаров в наличии: ${visibleProducts.length}
- Категории: ${categories.join(", ") || "Носки, Одежда, Мерч, Аксессуары"}
- Цены: от ${priceRange.min.toLocaleString("ru-RU")} ₽ до ${priceRange.max.toLocaleString("ru-RU")} ₽
- Валюта: RUB (российский рубль)
- Каталог целиком: [Все товары](${llmsBaseUrl}/products)
- По категориям: [Одежда](${llmsBaseUrl}/products/clothing) · [Носки](${llmsBaseUrl}/products/socks) · [Аксессуары](${llmsBaseUrl}/products/accessories) · [Мерч артистов](${llmsBaseUrl}/products/merch) · [Распродажа](${llmsBaseUrl}/products/sale)

## Товарные дизайны

${productLines || "- (список формируется)"}

## Подарочные карты

Электронная подарочная карта — номиналы 500 / 1 000 / 2 000 / 5 000 / 10 000 ₽. Доставка на e-mail, действует 1 год, можно использовать частями на весь каталог.
Подробнее: [Подарочные карты](${llmsBaseUrl}/gift-cards)

## Доставка и оплата

- Доставка по всей России: СДЭК (курьер, ПВЗ, постаматы)
- Производство и отгрузка: Тула / Новомосковск
- Оплата: банковские карты МИР/Visa/MasterCard, Т-Банк (Тинькофф), ЮKassa, подарочные карты BOOOMERANGS

## Дополнительно

- Программа лояльности: скидки по уровням от 3% до 15%
- Подарочные карты: от 500 до 10 000 ₽
- Оптовые продажи: [Оптовые продажи](${llmsBaseUrl}/wholesale) — носки от 5 000 ₽, одежда от 10 000 ₽
- Интеграция с 1С для управления остатками
- Telegram-уведомления о заказах
- Блог о бренде: [Блог](${llmsBaseUrl}/blog)
- Открытые вакансии: [Вакансии](${llmsBaseUrl}/vacancies)

## Ссылки

- [Главная](${llmsBaseUrl}/)
- [Каталог товаров](${llmsBaseUrl}/products)
- [Носки с принтом](${llmsBaseUrl}/products/socks)
- [Одежда](${llmsBaseUrl}/products/clothing)
- [Аксессуары](${llmsBaseUrl}/products/accessories)
- [Мерч артистов](${llmsBaseUrl}/products/merch)
- [Распродажа](${llmsBaseUrl}/products/sale)
- [Мерч на заказ](${llmsBaseUrl}/merch-na-zakaz)
- [Подарочные карты](${llmsBaseUrl}/gift-cards)
- [О бренде](${llmsBaseUrl}/about)
- [FAQ](${llmsBaseUrl}/faq)
- [Блог](${llmsBaseUrl}/blog)
- [Вакансии](${llmsBaseUrl}/vacancies)
- [Оптовые продажи](${llmsBaseUrl}/wholesale)
- [Партнёрская программа](${llmsBaseUrl}/partner)
- [YML-фид (Яндекс Маркет, полный каталог)](${llmsBaseUrl}/yml-feed.xml)
- [YML-фид для Кнопки «Купить» Яндекса](${llmsBaseUrl}/ycp-feed.xml)
- [VK-фид (ВКонтакте, JPEG + целые цены)](${llmsBaseUrl}/vk-feed.xml)
- [RSS-канал блога (статьи; для Яндекс.Вебмастера «Свежий контент»)](${llmsBaseUrl}/rss.xml)

## О бренде

- Название: BOOOMERANGS / Booomerangs
- Страна производства: Россия
- Город производства: Тула
- Язык сайта: Русский
- Основан: 2020
`;
      llmsTextCache = { text: llmsText, generatedAt: Date.now() };
      res.type("text/plain").send(llmsText);
    } catch (err) {
      logError("[SEO] llms.txt generation error:", err);
      if (llmsTextCache) {
        logWarn(`[SEO] llms.txt: serving stale cached copy from ${new Date(llmsTextCache.generatedAt).toISOString()}`);
        res.type("text/plain").send(llmsTextCache.text);
      } else {
        res.type("text/plain").send("# BOOOMERANGS\n\n> Российский бренд одежды с авторскими принтами. Доставка по всей России.");
      }
    }
  });

  // SEO: llms-full.txt — полная версия для AI-краулеров: каталог + FAQ + артисты + бренд.
  // llms.txt даёт краткую сводку, llms-full.txt — развёрнутый контент (стандарт llmstxt.org).
  let llmsFullTextCache: { text: string; generatedAt: number } | null = null;

  app.get("/llms-full.txt", async (_req, res) => {
    const llmsBaseUrl = (process.env.SITE_URL || "https://booomerangs.ru").replace(/\/$/, "");
    try {
      const allProducts = await storage.getProducts();
      const visibleProducts = allProducts.filter((p: any) =>
        !p.isHidden &&
        !p.artistOnly &&
        p.price > 0 &&
        typeof p.slug === "string" && p.slug.trim().length > 0 &&
        !/^\d+$/.test(p.slug.trim()) &&
        (p.inStock || p.autoHideOverride || p.preorderEnabled)
      );
      const categories = [...new Set(visibleProducts.map((p: any) => p.category).filter(Boolean))];
      const priceRange = visibleProducts.length > 0 ? {
        min: Math.min(...visibleProducts.map((p: any) => p.price)) / 100,
        max: Math.max(...visibleProducts.map((p: any) => p.price)) / 100,
      } : { min: 0, max: 0 };

      const seenSlugs = new Set<string>();
      const productLines = [...visibleProducts]
        .sort((a: any, b: any) => (a.category === "socks" ? 0 : 1) - (b.category === "socks" ? 0 : 1))
        .filter((p: any) => {
          if (seenSlugs.has(p.slug)) return false;
          seenSlugs.add(p.slug);
          return true;
        })
        .map((p: any) => {
          const categoryName = CATEGORIES[p.category]?.name || p.category || "";
          const price = (p.price / 100).toLocaleString("ru-RU");
          const status = p.preorderEnabled ? "предзаказ" : (p.inStock ? "в наличии" : "по запросу");
          const sizes = Array.isArray(p.sizes) ? p.sizes.filter((s: any) => s).join(", ") : "";
          const description = String(p.description || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim();
          const shortDesc = description.length > 140 ? description.slice(0, 137) + "..." : description;
          const meta = [categoryName, sizes ? "размеры " + sizes : "", price + " ₽, " + status].filter(Boolean).join(", ");
          return "- [" + p.name + "](" + llmsBaseUrl + "/" + p.slug + ") — " + meta + (shortDesc ? ". " + shortDesc : "");
        })
        .join("\n");

      let artistLinks = "";
      try {
        const artistPages = await storage.getPageSettings("artist_pages") as Record<string, any> | null;
        if (artistPages) {
          const names = Object.entries(artistPages)
            .filter(([slug]) => !artistRedirectTarget(slug) && !isHiddenArtistSlug(slug))
            .filter(([, v]: [string, any]) => v && v.name)
            .map(([slug, v]: [string, any]) => `- [${v.name}](${llmsBaseUrl}/@${slug})`);
          if (names.length > 0) artistLinks = names.join("\n");
        }
      } catch { /* artist_pages not set yet — section stays empty */ }

      // FAQ — приоритет админским данным, иначе базовый набор
      const FALLBACK_FAQ: Array<{ question: string; answer: string }> = [
        { question: "Как оформить заказ?", answer: "Добавьте товары в корзину, перейдите к оформлению и заполните данные доставки. Подтверждение придёт на e-mail, статус заказа можно отслеживать в личном кабинете." },
        { question: "Какие способы оплаты доступны?", answer: "Банковские карты (Visa, MasterCard, МИР), СБП и T-Pay через ЮKassa и Т-Банк." },
        { question: "Сколько стоит и как долго идёт доставка?", answer: "Доставка по России через СДЭК, стоимость рассчитывается при оформлении. Обычно 1–10 рабочих дней в зависимости от региона." },
        { question: "Можно ли вернуть или обменять товар?", answer: "Да, в течение 14 дней с момента получения, если товар сохранил товарный вид, бирки и упаковку." },
      ];
      let faqItems: Array<{ question: string; answer: string }> = FALLBACK_FAQ;
      try {
        const sp = await storage.getPageSettings("static_pages") as Record<string, any> | null;
        const raw = sp?.faq_data;
        const parsed = raw ? (typeof raw === "string" ? JSON.parse(raw) : raw) : null;
        if (parsed?.items && Array.isArray(parsed.items) && parsed.items.length > 0) faqItems = parsed.items;
      } catch { /* keep fallback */ }

      const faqSection = groupFaqItems(normalizeFaqItems({ items: faqItems }))
        .map((group) => {
          const heading = group.title ? `## ${group.title}\n\n` : "";
          const questions = group.items
            .map((it) => {
              const answer = String(it.answer || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
              return `### ${String(it.question || "").trim()}\n${answer}`;
            })
            .join("\n\n");
          return heading + questions;
        })
        .join("\n\n");

      const llmsFullText = `# BOOOMERANGS / Booomerangs — полная информация (llms-full)

> Производитель мерча, необычных носков с принтом, худи, футболок и аксессуаров. Собственное производство. Доставка по всей России.

## Кто мы

BOOOMERANGS — российский бренд одежды и аксессуаров с собственным производством в Туле.
Делаем мерч для артистов, блогеров, брендов и мероприятий — от идеи и дизайна до готовой продукции.
Специализируемся на носках с авторскими принтами (более 200 дизайнов), а также на худи, футболках, брюках и аксессуарах.

**Ключевые запросы:** необычные носки с принтом купить, мерч на заказ, создать мерч, мерч артиста, купить мерч, носки с принтом Россия

## Официальный мерч артистов

BOOOMERANGS — официальный производитель и магазин мерча российских артистов и проектов: Гудтаймс, Молодость внутри, Дикая Мята, Драгни, МультФильмы.

Купить официальный мерч: [Мерч артистов](${llmsBaseUrl}/products/merch)

Персональные страницы артистов:
${artistLinks || "- (список формируется)"}

## Мерч на заказ

- Носки с принтом — от 180 ₽/пара, тираж от 50 пар на артикул
- Футболки — от 900 ₽, тираж от 1 штуки
- Худи и свитшоты — от 1 800 ₽, тираж от 1 штуки
- Аксессуары (кружки, шапки, сумки, панамы) — от 30 единиц
- Разработка дизайна включена при тираже от 50 единиц
- Срок производства: носки от 10 рабочих дней, одежда 2–4 недели

Подробнее: [Мерч на заказ](${llmsBaseUrl}/merch-na-zakaz)

## Оптовые продажи

Оптовые поставки носков и одежды BOOOMERANGS для ИП и юридических лиц.

- Минимальный заказ: носки — от 5 000 ₽ (от 2 штук на один артикул), одежда — от 10 000 ₽
- Маркировка «Честный знак»
- Доставка транспортными компаниями: СДЭК, ПЭК, Деловые линии, Байкал, Почта России
- Собственное производство полного цикла в Туле
- Оптовый кабинет со специальными ценами после одобрения заявки (около 15 минут)

Подробнее: [Оптовые продажи](${llmsBaseUrl}/wholesale) · [Стать оптовым партнёром](${llmsBaseUrl}/wholesale/register)

## Партнёрская программа

Два направления — реферальная программа и авторский мерч для артистов, блогеров и брендов.

### Реферальная программа
- Комиссия 15–25% с каждого оплаченного заказа по реферальной ссылке или промокоду
- Атрибуция 30 дней, личный кабинет со статистикой кликов, заказов и комиссий
- Выплаты без минимальной суммы: после 14-дневного холда — за 5 рабочих дней
- Для самозанятых, ИП и юридических лиц

### Мерч для артистов, блогеров и брендов
- Персональная страница booomerangs.ru/@ваш-slug и витрина мерча
- Авторские коллекции и договорной процент комиссии
- Производство под ключ на собственном производстве

Подробнее: [Партнёрская программа](${llmsBaseUrl}/partner) · [Стать партнёром](${llmsBaseUrl}/partner/register)

## Носки с принтом

Флагманский продукт. Более 200 дизайнов. Состав: хлопок 75%, полиамид 23%, эластан 2%.
Размеры: 36-39, 40-45. Уход: машинная стирка 30°, без отбеливателя, не сушить в барабане.

Смотреть каталог: [Носки с принтом](${llmsBaseUrl}/products/socks)

## Каталог товаров

- Всего товаров: ${visibleProducts.length}
- Категории: ${categories.join(", ") || "Носки, Одежда, Мерч, Аксессуары"}
- Цены: от ${priceRange.min.toLocaleString("ru-RU")} ₽ до ${priceRange.max.toLocaleString("ru-RU")} ₽
- Валюта: RUB (российский рубль)
- [Все товары](${llmsBaseUrl}/products)

## Товарные дизайны

${productLines || "- (список формируется)"}

## Вопросы и ответы (FAQ)

${faqSection}

## Подарочные карты

Электронная подарочная карта — номиналы 500 / 1 000 / 2 000 / 5 000 / 10 000 ₽. Доставка на e-mail, действует 1 год.
Подробнее: [Подарочные карты](${llmsBaseUrl}/gift-cards)

## Доставка и оплата

- Доставка по всей России: СДЭК (курьер, ПВЗ, постаматы)
- Производство и отгрузка: Тула / Новомосковск
- Оплата: банковские карты МИР/Visa/MasterCard, Т-Банк (Тинькофф), ЮKassa, подарочные карты BOOOMERANGS

## Уход за вещами

- Носки: стирка при 30°, без отбеливателя, не сушить в барабане
- Одежда с принтом: стирка наизнанку при 30–40°, без машинной сушки, гладить с изнанки

## Ссылки

- [Главная](${llmsBaseUrl}/)
- [Каталог товаров](${llmsBaseUrl}/products)
- [Носки с принтом](${llmsBaseUrl}/products/socks)
- [Одежда](${llmsBaseUrl}/products/clothing)
- [Аксессуары](${llmsBaseUrl}/products/accessories)
- [Мерч артистов](${llmsBaseUrl}/products/merch)
- [Распродажа](${llmsBaseUrl}/products/sale)
- [Мерч на заказ](${llmsBaseUrl}/merch-na-zakaz)
- [Подарочные карты](${llmsBaseUrl}/gift-cards)
- [О бренде](${llmsBaseUrl}/about)
- [FAQ](${llmsBaseUrl}/faq)
- [Блог](${llmsBaseUrl}/blog)
- [Вакансии](${llmsBaseUrl}/vacancies)
- [Оптовые продажи](${llmsBaseUrl}/wholesale)
- [Партнёрская программа](${llmsBaseUrl}/partner)

## О бренде

- Название: BOOOMERANGS / Booomerangs
- Страна производства: Россия
- Город производства: Тула
- Язык сайта: Русский
- Основан: 2020
`;
      llmsFullTextCache = { text: llmsFullText, generatedAt: Date.now() };
      res.type("text/plain").send(llmsFullText);
    } catch (err) {
      logError("[SEO] llms-full.txt generation error:", err);
      if (llmsFullTextCache) {
        logWarn(`[SEO] llms-full.txt: serving stale cached copy from ${new Date(llmsFullTextCache.generatedAt).toISOString()}`);
        res.type("text/plain").send(llmsFullTextCache.text);
      } else {
        res.type("text/plain").send("# BOOOMERANGS / Booomerangs\n\n> Российский бренд одежды с авторскими принтами. Доставка по всей России.");
      }
    }
  });

  // SEO: sitemap index — master entry point for Yandex Webmaster
  // Register /sitemap_index.xml in Webmaster; it points only to sitemap.xml.
  // yml-feed.xml is a product feed (not a sitemap) and should be submitted
  // separately via Yandex Webmaster → Товары, not as a sitemap.
  app.get("/sitemap_index.xml", (_req, res) => {
    const baseUrl = (process.env.SITE_URL || "https://booomerangs.ru").replace(/\/$/, "");
    const today = new Date().toISOString().split("T")[0];
    const xml =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      `  <sitemap>\n` +
      `    <loc>${baseUrl}/sitemap.xml</loc>\n` +
      `    <lastmod>${today}</lastmod>\n` +
      `  </sitemap>\n` +
      `</sitemapindex>`;
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.send(xml);
  });

  // SEO: dynamic sitemap.xml
  app.get("/sitemap.xml", async (_req, res) => {
    const baseUrl = (process.env.SITE_URL || "https://booomerangs.ru").replace(/\/$/, "");
    const today = new Date().toISOString().split("T")[0];

    const staticPages = [
      { loc: "/", changefreq: "daily", priority: "1.0" },
      { loc: "/products", changefreq: "daily", priority: "0.9" },
      { loc: "/about", changefreq: "monthly", priority: "0.7" },
      { loc: "/faq", changefreq: "monthly", priority: "0.5" },
      { loc: "/vacancies", changefreq: "monthly", priority: "0.4" },
      { loc: "/gift-cards", changefreq: "monthly", priority: "0.6" },
      { loc: "/wholesale", changefreq: "monthly", priority: "0.8" },
      { loc: "/partner", changefreq: "monthly", priority: "0.8" },
      { loc: "/merch-na-zakaz", changefreq: "weekly", priority: "0.9" },
      ...MERCH_LANDING_SLUGS.map((slug) => ({ loc: `/${slug}`, changefreq: "monthly", priority: "0.8" })),
      { loc: "/care", changefreq: "yearly", priority: "0.4" },
      { loc: "/blog", changefreq: "weekly", priority: "0.7" },
    ];

    try {
      const allProducts = await storage.getProducts();
      // Same visibility rule as bot-ssr's isPublicProduct(): a product must be
      // unhidden, not artist-only (those only appear on their artist page), and priced.
      // Otherwise the sitemap would submit URLs that bots can't actually render/index.
      const visibleProducts = allProducts.filter((p: any) =>
        !p.isHidden && !p.artistOnly && p.price > 0 &&
        // Only products with a real non-numeric slug: the old `slug || id`
        // fallback put numeric-ID links (/123) and /undefined into the sitemap.
        typeof p.slug === "string" && p.slug.trim().length > 0 && !/^\d+$/.test(p.slug.trim())
      );

      let artistPages: Record<string, any> = {};
      try { artistPages = await storage.getPageSettings("artist_pages"); } catch {}

      let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
      xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n`;

      for (const page of staticPages) {
        // No lastmod for static pages: they don't change daily, and stamping
        // "today" on every request makes search engines distrust ALL lastmod
        // values (including the real per-product ones).
        xml += `  <url>\n`;
        xml += `    <loc>${baseUrl}${page.loc}</loc>\n`;
        xml += `    <changefreq>${page.changefreq}</changefreq>\n`;
        xml += `    <priority>${page.priority}</priority>\n`;
        xml += `  </url>\n`;
      }

      const KNOWN_CATEGORIES = ["socks", "clothing", "merch", "accessories", "sale"];
      for (const catSlug of KNOWN_CATEGORIES) {
        xml += `  <url>\n`;
        xml += `    <loc>${baseUrl}/products/${catSlug}</loc>\n`;
        xml += `    <changefreq>weekly</changefreq>\n`;
        xml += `    <priority>0.8</priority>\n`;
        xml += `  </url>\n`;
      }

      let dynamicCategories: any = {};
      try {
        // Читаем живые категории из site_config так же, как /api/categories.
        // (Раньше тут был несуществующий storage.getCategories(), из-за чего
        // подкатегории и под-подкатегории вообще не попадали в sitemap.)
        const siteConfig = await storage.getPageSettings("site_config");
        if (siteConfig?.categories_data) {
          const cats = typeof siteConfig.categories_data === "string"
            ? JSON.parse(siteConfig.categories_data)
            : siteConfig.categories_data;
          if (cats && Object.keys(cats).length > 0) {
            dynamicCategories = normalizeCategories(cats);
          }
        }
      } catch {}
      const seenSubUrls = new Set<string>();
      // Единый резолвер (shared/schema.ts): считаем, к каким подкатегориям и
      // под-подкатегориям реально привязаны видимые товары — по каноническим
      // slug'ам, а не по строкам названий. Один источник правды для sitemap,
      // bot-SSR и /api/products.
      const catIndex = buildCategoryIndex(dynamicCategories);
      const productSubPaths = new Set<string>();
      const productSubSubPaths = new Set<string>();
      for (const p of visibleProducts) {
        for (const path of resolveProductCategoryPaths(p as any, catIndex)) {
          if (path.subcategorySlug) {
            productSubPaths.add(`${path.categorySlug}/${path.subcategorySlug}`);
          }
          if (path.subSubcategorySlug) {
            productSubSubPaths.add(`${path.categorySlug}/${path.subcategorySlug}/${path.subSubcategorySlug}`);
          }
        }
      }
      // Тот же slug-формат, что разрешает админка при сохранении категорий.
      const URL_SAFE_SLUG = /^[a-z0-9_-]+$/;
      for (const [, cat] of Object.entries<any>(dynamicCategories)) {
        const catCanonicalSlug = typeof cat.slug === "string" ? cat.slug : null;
        if (!catCanonicalSlug) continue;
        for (const sub of (cat.subcategories || [])) {
          const subSlug = typeof sub === 'object' ? sub.slug : null;
          if (!subSlug || typeof subSlug !== 'string' || !URL_SAFE_SLUG.test(subSlug)) continue;
          // Подкатегория попадает в sitemap только если в ней есть видимые товары
          if (!productSubPaths.has(`${catCanonicalSlug}/${subSlug}`)) continue;
          const subCanonical = CYRILLIC_TO_CANONICAL[subSlug] || subSlug;
          // Легаси-дубль подкатегории (например /t-shirt) отдаёт 301 — в sitemap нельзя.
          if (LEGACY_FLAT_REDIRECTS[subCanonical]) continue;
          const subUrl = `${baseUrl}/${subCanonical}`;
          if (!seenSubUrls.has(subUrl)) {
            seenSubUrls.add(subUrl);
            xml += `  <url>\n`;
            xml += `    <loc>${subUrl}</loc>\n`;
            xml += `    <changefreq>weekly</changefreq>\n`;
            xml += `    <priority>0.7</priority>\n`;
            xml += `  </url>\n`;
          }
          // Sub-subcategories: /products/:catSlug/:subSlug/:subSubSlug
          for (const subSub of (sub.subSubcategories || [])) {
            const ssSlug = typeof subSub === 'object' ? subSub.slug : null;
            if (!ssSlug || typeof ssSlug !== 'string' || !URL_SAFE_SLUG.test(ssSlug)) continue;
            if (!productSubSubPaths.has(`${catCanonicalSlug}/${subSlug}/${ssSlug}`)) continue;
            const ssUrl = `${baseUrl}/products/${catCanonicalSlug}/${subSlug}/${ssSlug}`;
            if (!seenSubUrls.has(ssUrl)) {
              seenSubUrls.add(ssUrl);
              xml += `  <url>\n`;
              xml += `    <loc>${ssUrl}</loc>\n`;
              xml += `    <changefreq>weekly</changefreq>\n`;
              xml += `    <priority>0.75</priority>\n`;
              xml += `  </url>\n`;
            }
          }
        }
      }

      for (const artistSlug of Object.keys(artistPages)) {
        // Служебные дубли (artist-<timestamp>) отдают 301 — в sitemap им нельзя.
        if (artistRedirectTarget(artistSlug)) continue;
        // Технические/пустые страницы (artist-N, vashana) бот отдаёт как 410 —
        // в sitemap их быть не должно.
        if (isHiddenArtistSlug(artistSlug)) continue;
        // Включаем только реальных артистов с заполненным именем — тестовые страницы пропускаем
        const artistData = artistPages[artistSlug];
        const hasRealName = artistData?.name && typeof artistData.name === "string" && artistData.name.trim().length > 0;
        const isTestSlug = /test/i.test(artistSlug);
        if (artistSlug && typeof artistSlug === "string" && hasRealName && !isTestSlug) {
          xml += `  <url>\n`;
          xml += `    <loc>${baseUrl}/@${artistSlug}</loc>\n`;
          xml += `    <changefreq>monthly</changefreq>\n`;
          xml += `    <priority>0.7</priority>\n`;
          xml += `  </url>\n`;
        }
      }

      // Статьи блога: /blog/{id} — резолвер тот же, что в SSR, поэтому в sitemap
      // попадают только существующие и видимые статьи (без пустышек).
      try {
        const blogPagesSm = await storage.getPageSettings("blog_pages") as Record<string, any> | null;
        const homeSm = await storage.getPageSettings("home") as Record<string, any> | null;
        const homeBlogItems = homeSm?.blog?.items;
        const blogMaxIndex = Math.max(
          Object.keys(blogPagesSm || {}).length,
          Array.isArray(homeBlogItems) ? homeBlogItems.length : 0,
        );
        for (let bi = 0; bi < blogMaxIndex; bi++) {
          const blogPost = resolveBlogPostForSsr(blogPagesSm, homeBlogItems, bi);
          if (!blogPost) continue;
          xml += `  <url>\n`;
          xml += `    <loc>${baseUrl}/blog/${blogPost.id}</loc>\n`;
          if (/^\d{4}-\d{2}-\d{2}$/.test(blogPost.dateIso)) {
            xml += `    <lastmod>${blogPost.dateIso}</lastmod>\n`;
          }
          xml += `    <changefreq>monthly</changefreq>\n`;
          xml += `    <priority>0.7</priority>\n`;
          xml += `  </url>\n`;
        }
      } catch { /* блог недоступен — sitemap без статей */ }

      for (const product of visibleProducts) {
        const productPath = product.slug;
        // Per-product lastmod: prefer real update date over today's date
        const productLastmod = (product as any).updatedAt
          ? String((product as any).updatedAt).split("T")[0]
          : (product as any).createdAt
            ? String((product as any).createdAt).split("T")[0]
            : today;
        xml += `  <url>\n`;
        xml += `    <loc>${baseUrl}/${productPath}</loc>\n`;
        xml += `    <lastmod>${productLastmod}</lastmod>\n`;
        xml += `    <changefreq>weekly</changefreq>\n`;
        xml += `    <priority>0.8</priority>\n`;
        // image:image — helps Google/Yandex index product photos directly
        const imgUrl = (product as any).imageUrl || (product as any).thumbnailUrl;
        if (imgUrl && typeof imgUrl === "string" && imgUrl.startsWith("http")) {
          const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
          const safeImg = imgUrl.replace(/&/g, "&amp;");
          const safeTitle = escAttr((product as any).name || "");
          // image:caption — used by Yandex.Images and Google Images to describe
          // the photo in search results. Prefer product description (≤200 chars),
          // fall back to "name — официальный мерч BOOOMERANGS".
          const rawDesc = ((product as any).description || "").replace(/<[^>]*>/g, "").trim();
          const captionText = rawDesc
            ? `${rawDesc.slice(0, 180)}${rawDesc.length > 180 ? "…" : ""}`
            : `${(product as any).name || ""} — официальный мерч BOOOMERANGS`;
          const safeCaption = escAttr(captionText);
          xml += `    <image:image>\n`;
          xml += `      <image:loc>${safeImg}</image:loc>\n`;
          if (safeTitle) xml += `      <image:title>${safeTitle}</image:title>\n`;
          if (safeCaption) xml += `      <image:caption>${safeCaption}</image:caption>\n`;
          xml += `    </image:image>\n`;
        }
        xml += `  </url>\n`;
      }

      // Concept campaign pages (/concept/:slug)
      try {
        const conceptCampaignsList = await storage.getPageSettings("concept_campaigns");
        // Реальная форма настроек: { list: { slugs: string[] } }. Старый fallback
        // брал ключи объекта, из-за чего в sitemap попадал /concept/list → 404.
        const rawConceptSlugs: unknown[] = Array.isArray(conceptCampaignsList?.campaigns)
          ? conceptCampaignsList.campaigns.map((c: any) => c?.slug)
          : Array.isArray(conceptCampaignsList?.list?.slugs)
            ? conceptCampaignsList.list.slugs
            : [];
        const conceptSlugs: string[] = rawConceptSlugs.filter(
          (s): s is string => typeof s === "string" && /^[a-z0-9][a-z0-9-]*$/.test(s),
        );

        // /concept index
        if (conceptSlugs.length > 0) {
          xml += `  <url>\n`;
          xml += `    <loc>${baseUrl}/concept</loc>\n`;
          xml += `    <changefreq>weekly</changefreq>\n`;
          xml += `    <priority>0.7</priority>\n`;
          xml += `  </url>\n`;
        }
        // Отдельные кампании /concept/<slug> в sitemap не публикуем: на бою они
        // отдают 404 (bot-ssr не прогревает concept_campaign_<slug>, а static.ts
        // не знает префикса /concept/). Пока страницы не починены, честнее держать
        // в sitemap только живой индекс /concept.
      } catch { /* skip if concept settings not available */ }

      // Блог убран из sitemap (29.07.2026) — страница не наполнена реальным контентом,
      // индексация пустого блога — сигнал thin content для Google/Яндекса.

      xml += `</urlset>`;
      // 10 минут вместо часа: новый товар попадает в sitemap быстрее,
      // а удалённый/переименованный не висит лишний час в копии ответа.
      serveGeneratedXml(res, "sitemap.xml", xml, undefined, 600);
    } catch (err) {
      serveStaleXmlOrError(res, "sitemap.xml", "Sitemap", err);
    }
  });

  // SEO: RSS-канал блога для Яндекс.Вебмастера («Свежий контент» → добавить канал).
  // Тот же генератор обслуживает алиас /blog/rss.xml. Статьи берём тем же
  // резолвером, что SSR и sitemap, поэтому в канал попадают только существующие
  // видимые статьи с текстом. Формат — RSS 2.0 + yandex:full-text (требования
  // Яндекса: yandex.ru/support/webmaster/ru/search-appearance/fresh-content).
  app.get([BLOG_RSS_PATH, BLOG_RSS_ALIAS_PATH], async (_req, res) => {
    const rssSiteUrl = (process.env.SITE_URL || "https://booomerangs.ru").replace(/\/$/, "");
    try {
      const rssBlogPages = await storage.getPageSettings("blog_pages") as Record<string, any> | null;
      const rssHomeSettings = await storage.getPageSettings("home") as Record<string, any> | null;
      const rssHomeItems = rssHomeSettings?.blog?.items;
      const rssMaxIndex = Math.max(
        Object.keys(rssBlogPages || {}).length,
        Array.isArray(rssHomeItems) ? rssHomeItems.length : 0,
      );
      const rssPosts: BlogPostForSsr[] = [];
      for (let rssIndex = 0; rssIndex < rssMaxIndex; rssIndex++) {
        const rssPost = resolveBlogPostForSsr(rssBlogPages, rssHomeItems, rssIndex);
        if (rssPost) rssPosts.push(rssPost);
      }
      const rssXml = buildBlogRssFeed(rssPosts, {
        siteUrl: rssSiteUrl,
        title: "BOOOMERANGS: Блог",
        description:
          "Статьи BOOOMERANGS об одежде и мерче: материалы и посадка, коллекции, коллаборации с артистами, производство и мерч на заказ.",
        language: "ru",
      });
      serveGeneratedXml(res, "rss.xml", rssXml, "ru", 1800);
    } catch (err) {
      serveStaleXmlOrError(res, "rss.xml", "RSS-канал блога", err);
    }
  });

  // YML feed for Yandex.Products (Яндекс.Товары) — ПОЛНЫЙ каталог.
  // Тот же генератор обслуживает /ycp-feed.xml (фид Кнопки «Купить»: вырезаны
  // товары с выбором размера — YCP размер не передаёт) и /vk-feed.xml
  // (ВКонтакте: целые цены и картинки только JPEG/PNG — VK не принимает WebP).
  // `/vk-feed.yml` — алиас того же фида: ВК в справке требует, чтобы ссылка
  // вела на файл с расширением .yml («https://site.ru/file.yml»), поэтому
  // отдаём один и тот же XML и по .xml, и по .yml.
  app.get(["/yml-feed.xml", "/ycp-feed.xml", "/vk-feed.xml", "/vk-feed.yml"], async (_req, res) => {
    const isYcpFeed = _req.path.includes("ycp-feed.xml");
    const isVkFeed = _req.path.includes("vk-feed");
    const host = _req.headers.host || "booomerangs.ru";
    const baseUrl = `https://${host}`;
    const now = new Date().toISOString().replace("T", " ").slice(0, 16);

    const CATEGORY_MAP: Record<string, { id: number; name: string }> = {
      "clothing":    { id: 1, name: "Одежда" },
      "merch":       { id: 2, name: "Мерч" },
      "socks":       { id: 3, name: "Носки" },
      "accessories": { id: 4, name: "Аксессуары" },
      "sale":        { id: 5, name: "SALE" },
    };

    try {
      const allProducts = await storage.getProducts();
      const visibleProducts = allProducts.filter((p: any) =>
        !p.isHidden &&
        p.imageUrl && p.imageUrl.startsWith("https://") &&
        p.price && p.price > 0 &&
        // Real non-numeric slug only — `p.slug || p.id` would emit numeric-ID
        // URLs (/123) that don't resolve to product pages.
        typeof p.slug === "string" && p.slug.trim().length > 0 && !/^\d+$/.test(p.slug.trim()) &&
        // Полные фиды (/yml-feed.xml, /vk-feed.xml) отдают весь каталог. Фид
        // Кнопки «Купить» (/ycp-feed.xml) урезан до товаров без выбора размера:
        // носки, noSize и вещи без буквенных размеров (S/M/L/XL...) — YCP
        // размер не передаёт.
        (!isYcpFeed || isYcpBuyable(p))
      );

      // Собираем все ссылки на фото из того же набора, что идёт в фид.
      const collectImages = (prod: any): string[] => {
        const imgs: string[] = [];
        if (prod.imageUrl?.startsWith("https://")) imgs.push(prod.imageUrl);
        if (Array.isArray(prod.images)) {
          for (const img of prod.images) {
            if (typeof img === "string" && img.startsWith("https://") && !imgs.includes(img)) imgs.push(img);
          }
        }
        return imgs;
      };

      // ВК принимает только товары с доступными фото: битую ссылку в <picture> убираем,
      // товар, где не осталось ни одной живой картинки, из фида не отдаём (справка ВК:
      // «товары без изображений при импорте будут пропущены»). Проверку делаем ОДНИМ
      // пакетом на весь фид (2300+ ссылок, параллельно) и дальше в цикле только
      // сверяемся по карте — иначе 2300 последовательных проверок на каждый запрос.
      let vkPictureOk: Map<string, boolean> | null = null;
      let vkPictureUrlMap: Map<string, string> | null = null;
      if (isVkFeed) {
        const allUrls = new Set<string>();
        for (const product of visibleProducts) {
          for (const u of collectImages(product as any)) allUrls.add(u);
        }
        const alive = await filterExistingVkImages([...allUrls]);
        const aliveSet = new Set(alive);
        const dead = [...allUrls].filter((u) => !aliveSet.has(u));
        if (dead.length > 0) {
          logWarn(`[VK feed] Убрано недоступных картинок: ${dead.length} из ${allUrls.size}`);
        }
        vkPictureOk = new Map([...allUrls].map((u) => [u, aliveSet.has(u)]));
        // Прямые ссылки в хранилище: наш прокси /vk-img/ отдаёт HEAD с
        // Content-Length: 0 и без Range — загрузчик картинок ВК на этом
        // спотыкается («Произошла проблема с загрузкой изображения»).
        vkPictureUrlMap = await buildVkFeedPictureUrls([...aliveSet]);
      }

      // Экранирование — общий тестируемый хелпер (@shared/feed-utils).
      const escXml = escapeXml;

      let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
      xml += `<yml_catalog date="${now}">\n`;
      xml += `  <shop>\n`;
      xml += `    <name>BOOOMERANGS</name>\n`;
      xml += `    <company>BOOOMERANGS</company>\n`;
      xml += `    <url>${baseUrl}</url>\n`;
      xml += `    <currencies>\n`;
      xml += `      <currency id="RUB" rate="1"/>\n`;
      xml += `    </currencies>\n`;
      xml += `    <categories>\n`;
      for (const cat of Object.values(CATEGORY_MAP)) {
        xml += `      <category id="${cat.id}">${escXml(cat.name)}</category>\n`;
      }
      xml += `    </categories>\n`;
      xml += `    <delivery-options>\n`;
      xml += `      <option cost="290" days="3-7" order-before="18"/>\n`;
      xml += `    </delivery-options>\n`;
      xml += `    <offers>\n`;

      for (const product of visibleProducts) {
        const p = product as any;
        const productUrl = `${baseUrl}/${p.slug || p.id}`;
        const priceRub = formatFeedPriceRub(p.price, isVkFeed);
        const catEntry = CATEGORY_MAP[p.category] || CATEGORY_MAP["clothing"];
        const available = (p.stock == null || p.stock > 0) ? "true" : "false";

        const allImages = collectImages(p);
        // Для VK-фида оставляем только те ссылки, что подтвердились выше, а товар
        // без единой живой картинки не отдаём ВК вовсе.
        let pictures = allImages;
        if (isVkFeed && vkPictureOk) {
          pictures = allImages.filter((u) => vkPictureOk!.get(u));
          if (pictures.length === 0) {
            logWarn(`[VK feed] Товар ${p.id} не отдан ВК: нет ни одной доступной фото (${allImages.length} шт. в БД)`);
            continue;
          }
          if (pictures.length !== allImages.length) {
            logWarn(`[VK feed] Товар ${p.id}: убрано битых фото ${allImages.length - pictures.length} из ${allImages.length}`);
          }
        }

        const sizes: string[] = Array.isArray(p.sizes) ? p.sizes : [];
        const colors: string[] = Array.isArray(p.colors) ? p.colors : [];
        const isMerch = p.category === "merch";
        const namePrefix = isMerch ? "Мерч " : "";
        const descFallback = `${namePrefix}${p.name} — купить в BOOOMERANGS. Доставка по всей России.`;
        const descRaw = p.description
          ? p.description.slice(0, 3000)
          : descFallback;
        // ВК отклоняет описания короче 10 символов («должно быть длиннее 9 символов»),
        // а весь файл должен умещаться примерно в 345 КБ — больше ВК не берёт
        // (проверено: 345 КБ приняли, 400+ КБ — нет). Поэтому для VK описание урезается.
        const desc = isVkFeed
          ? vkFeedDescription(descRaw.slice(0, 30), descFallback)
          : descRaw;

        xml += `      <offer id="${escXml(String(p.id))}" available="${available}">\n`;
        xml += `        <url>${escXml(productUrl)}</url>\n`;
        xml += `        <name>${escXml(`${namePrefix}${p.name}`)}</name>\n`;
        xml += `        <price>${priceRub}</price>\n`;
        if (p.discountPercent && p.discountPercent > 0 && p.discountPercent < 100) {
          const oldPriceRub = formatFeedPriceRub(p.price / (1 - p.discountPercent / 100), isVkFeed);
          xml += `        <oldprice>${oldPriceRub}</oldprice>\n`;
        }
        xml += `        <currencyId>RUB</currencyId>\n`;
        xml += `        <categoryId>${catEntry.id}</categoryId>\n`;
        // Для ВК — одна картинка на товар: ВК скачивает их все, а 2300 файлов
        // замедляют импорт и повышают шанс таймаута загрузки изображений.
        for (const img of pictures.slice(0, isVkFeed ? 1 : 10)) {
          const pictureSrc = isVkFeed
            ? (vkPictureUrlMap?.get(img) || vkPictureUrl(baseUrl, img))
            : img;
          xml += `        <picture>${escXml(pictureSrc)}</picture>\n`;
        }
        xml += `        <description>${escXml(desc)}</description>\n`;
        // Служебные теги и param — только для Яндекса/YCP: в принятом ВК файле
        // их не было, а в сумме они дают ~70 КБ, из-за которых ВК отвергает фид.
        if (!isVkFeed) {
          xml += `        <vendor>BOOOMERANGS</vendor>\n`;
          xml += `        <vendorCode>${escXml(p.article || p.sku || String(p.id))}</vendorCode>\n`;
          xml += `        <country_of_origin>Россия</country_of_origin>\n`;
          if (sizes.length > 0) {
            xml += `        <param name="Размер">${escXml(sizes.join(", "))}</param>\n`;
          }
          if (colors.length > 0) {
            xml += `        <param name="Цвет">${escXml(colors.join(", "))}</param>\n`;
          }
        }
        xml += `      </offer>\n`;
      }

      xml += `    </offers>\n`;
      xml += `  </shop>\n`;
      xml += `</yml_catalog>`;

      const feedName = isVkFeed ? "vk-feed.xml" : isYcpFeed ? "ycp-feed.xml" : "yml-feed.xml";
      // Для VK кэш короче (10 минут): фид должен быстрее отражать изменения.
      serveGeneratedXml(res, feedName, xml, "ru", isVkFeed ? 600 : undefined);
      logInfo(`[YML] ${feedName} generated: ${visibleProducts.length} products`);

      if (isVkFeed) {
        // Дублируем фид в Object Storage: ВК забирает его оттуда, потому что наш
        // контейнер на HEAD отдаёт Content-Length: 0 (подробности в vk-feed-mirror.ts).
        publishVkFeedToStorage(xml).catch((err: any) =>
          logError("[VK feed] Публикация зеркала не удалась:", err?.message),
        );
      }
    } catch (err) {
      serveStaleXmlOrError(
        res,
        isVkFeed ? "vk-feed.xml" : isYcpFeed ? "ycp-feed.xml" : "yml-feed.xml",
        isVkFeed ? "VK feed" : isYcpFeed ? "YCP feed" : "YML feed",
        err,
      );
    }
  });

  // ==================== VK image proxy (webp → JPEG) ====================
  // VK принимает только JPG/PNG/GIF, а каталог хранит WebP. Эндпоинт отдаёт
  // JPEG (конвертируя при первом обращении) и сохраняет его в Object Storage
  // как `<имя>_vk.jpg`, чтобы повторные обращения не тратили CPU.
  app.get(/^\/vk-img\/(.+)$/, async (req, res) => {
    try {
      const result = await getOrCreateVkJpeg(req.params[0]);
      if (!result) {
        res.status(404).type("text/plain").send("Image not found");
        return;
      }
      res.type("image/jpeg");
      res.set("Cache-Control", "public, max-age=31536000, immutable");
      res.send(result.buffer);
    } catch (err) {
      logError("[VK IMG] conversion failed:", err);
      res.status(500).type("text/plain").send("Image conversion failed");
    }
  });

  // ==================== Ozon Product Feed ====================
  // Отдельный фид для загрузки товаров на Ozon Marketplace (YML-совместимый формат)
  // URL: /ozon-feed.xml
  // Яндексовые фиды (/yml-feed.xml, /ycp-feed.xml) не затронуты.
  app.get("/ozon-feed.xml", async (_req, res) => {
    const now = new Date().toISOString().replace("T", " ").slice(0, 16);

    // Маппинг наших подкатегорий → категории Ozon (путь для импорта)
    // ID подбираются по дереву категорий в ЛК Ozon (Seller Cabinet → Товары → Категории)
    const SUBCATEGORY_TO_OZON: Record<string, { id: number; name: string }> = {
      "hoodies":      { id: 101, name: "Толстовки и худи" },
      "sweatshirts":  { id: 102, name: "Свитшоты" },
      "sweaters":     { id: 103, name: "Свитеры" },
      "shorts":       { id: 104, name: "Шорты" },
      "pants":        { id: 105, name: "Брюки и джоггеры" },
      "joggers":      { id: 105, name: "Брюки и джоггеры" },
      "t-shirts":     { id: 106, name: "Футболки и поло" },
      "jackets":      { id: 107, name: "Куртки и ветровки" },
    };
    const CATEGORY_FALLBACK: Record<string, { id: number; name: string }> = {
      "clothing":    { id: 100, name: "Мужская одежда" },
      "merch":       { id: 100, name: "Мужская одежда" },
      "socks":       { id: 200, name: "Носки" },
      "accessories": { id: 300, name: "Аксессуары" },
      "sale":        { id: 100, name: "Мужская одежда" },
    };

    // Все уникальные категории для секции <categories>
    const usedCats = new Map<number, string>();

    const escXml = (s: string) => String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");

    // Определяем пол по подкатегории/названию товара
    const detectGender = (product: any): string => {
      const name = (product.name || "").toLowerCase();
      if (name.includes("женск") || name.includes("женщ")) return "Женский";
      if (name.includes("детск") || name.includes("ребён")) return "Детский";
      return "Унисекс";
    };

    // Определяем сезон по описанию/категории
    const detectSeason = (product: any): string => {
      const desc = (product.description || product.name || "").toLowerCase();
      if (desc.includes("зим") || desc.includes("утеплён") || desc.includes("флис")) return "Зима";
      if (desc.includes("лет") || desc.includes("летн")) return "Лето";
      return "Всесезонный";
    };

    // Вес и габариты по типу товара (примерные, для расчёта доставки)
    const getWeightAndDims = (product: any): { weight: string; dims: string } => {
      const sub = (product.subcategory || "").toLowerCase();
      const cat = (product.category || "").toLowerCase();
      if (cat === "socks") return { weight: "0.1", dims: "15/10/3" };
      if (["hoodies", "sweatshirts", "sweaters", "jackets"].includes(sub))
        return { weight: "0.6", dims: "40/30/5" };
      if (["shorts", "t-shirts"].includes(sub))
        return { weight: "0.3", dims: "30/25/3" };
      if (["pants", "joggers"].includes(sub))
        return { weight: "0.5", dims: "40/30/4" };
      return { weight: "0.4", dims: "35/25/4" };
    };

    try {
      const allProducts = await storage.getProducts();
      const visibleProducts = allProducts.filter((p: any) =>
        !p.isHidden &&
        p.imageUrl && p.imageUrl.startsWith("https://") &&
        p.price && p.price > 0 &&
        // Real non-numeric slug only — `p.slug || String(p.id)` would emit
        // numeric-ID URLs (/123) that don't resolve to product pages.
        typeof p.slug === "string" && p.slug.trim().length > 0 && !/^\d+$/.test(p.slug.trim())
      );

      // Собираем используемые категории
      for (const product of visibleProducts) {
        const p = product as any;
        const sub = (p.subcategory || "").toLowerCase();
        const cat = SUBCATEGORY_TO_OZON[sub] || CATEGORY_FALLBACK[p.category] || CATEGORY_FALLBACK["clothing"];
        usedCats.set(cat.id, cat.name);
      }

      let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
      xml += `<!-- Ozon Marketplace Feed — BOOOMERANGS -->\n`;
      xml += `<!-- Сгенерирован: ${now} | Товаров: ${visibleProducts.length} -->\n`;
      xml += `<!-- ВАЖНО: перед загрузкой в Ozon проверьте ID категорий в ЛК продавца -->\n`;
      xml += `<yml_catalog date="${now}">\n`;
      xml += `  <shop>\n`;
      xml += `    <name>BOOOMERANGS</name>\n`;
      xml += `    <company>BOOOMERANGS</company>\n`;
      xml += `    <url>https://booomerangs.ru</url>\n`;
      xml += `    <currencies>\n`;
      xml += `      <currency id="RUB" rate="1"/>\n`;
      xml += `    </currencies>\n`;
      xml += `    <categories>\n`;
      for (const [id, name] of usedCats) {
        xml += `      <category id="${id}">${escXml(name)}</category>\n`;
      }
      xml += `    </categories>\n`;
      xml += `    <offers>\n`;

      for (const product of visibleProducts) {
        const p = product as any;
        const sub = (p.subcategory || "").toLowerCase();
        const catEntry = SUBCATEGORY_TO_OZON[sub] || CATEGORY_FALLBACK[p.category] || CATEGORY_FALLBACK["clothing"];
        const priceRub = (p.price / 100).toFixed(2);
        const available = (p.stock == null || p.stock > 0) ? "true" : "false";
        const { weight, dims } = getWeightAndDims(p);
        const gender = detectGender(p);
        const season = detectSeason(p);

        // Изображения
        const allImages: string[] = [];
        if (p.imageUrl?.startsWith("https://")) allImages.push(p.imageUrl);
        if (Array.isArray(p.images)) {
          for (const img of p.images) {
            if (typeof img === "string" && img.startsWith("https://") && !allImages.includes(img)) {
              allImages.push(img);
            }
          }
        }

        const sizes: string[] = Array.isArray(p.sizes) ? p.sizes : [];
        const colors: string[] = Array.isArray(p.colors)
          ? p.colors.filter((c: string) => c && c !== "Default")
          : [];

        const desc = p.description
          ? p.description.slice(0, 2000)
          : `${p.name} — купить в BOOOMERANGS. Доставка по всей России.`;

        // vendorCode = артикул из 1С или внутренний ID
        const vendorCode = p.article || p.sku || String(p.id);

        xml += `      <offer id="${escXml(String(p.id))}" available="${available}">\n`;
        xml += `        <url>https://booomerangs.ru/${escXml(p.slug || String(p.id))}</url>\n`;
        xml += `        <name>${escXml(p.name)}</name>\n`;
        xml += `        <price>${priceRub}</price>\n`;
        if (p.discountPercent && p.discountPercent > 0 && p.discountPercent < 100) {
          const oldPriceRub = (p.price / (1 - p.discountPercent / 100) / 100).toFixed(2);
          xml += `        <oldprice>${oldPriceRub}</oldprice>\n`;
        }
        xml += `        <currencyId>RUB</currencyId>\n`;
        xml += `        <categoryId>${catEntry.id}</categoryId>\n`;
        for (const img of allImages.slice(0, 15)) {
          xml += `        <picture>${escXml(img)}</picture>\n`;
        }
        xml += `        <description>${escXml(desc)}</description>\n`;
        xml += `        <vendor>BOOOMERANGS</vendor>\n`;
        xml += `        <vendorCode>${escXml(vendorCode)}</vendorCode>\n`;
        xml += `        <country_of_origin>Россия</country_of_origin>\n`;
        xml += `        <weight>${weight}</weight>\n`;
        xml += `        <dimensions>${dims}</dimensions>\n`;
        // Обязательные атрибуты Ozon для одежды
        xml += `        <param name="Пол">${escXml(gender)}</param>\n`;
        xml += `        <param name="Сезон">${escXml(season)}</param>\n`;
        // Состав ткани — заполните реальными данными или обновите через ЛК Ozon
        xml += `        <param name="Состав">Хлопок 80%, Полиэстер 20%</param>\n`;
        if (sizes.length > 0) {
          // Каждый размер — отдельный param для Ozon
          for (const size of sizes) {
            xml += `        <param name="Размер">${escXml(size)}</param>\n`;
          }
        }
        if (colors.length > 0) {
          for (const color of colors) {
            xml += `        <param name="Цвет">${escXml(color)}</param>\n`;
          }
        }
        xml += `        <param name="Бренд">BOOOMERANGS</param>\n`;
        xml += `        <param name="Вид одежды">${escXml(catEntry.name)}</param>\n`;
        xml += `      </offer>\n`;
      }

      xml += `    </offers>\n`;
      xml += `  </shop>\n`;
      xml += `</yml_catalog>`;

      res.type("application/xml").set("Content-Language", "ru").send(xml);
      logInfo(`[OzonFeed] Generated: ${visibleProducts.length} products`);
    } catch (err) {
      logError("[OzonFeed] Generation error:", err);
      res.status(500).type("text/plain").send("Ozon feed generation failed");
    }
  });

  // Stock notifications - public
  app.post("/api/stock-notify", async (req, res) => {
    try {
      const { productId, productName, size, email } = req.body;
      if (!productId || !size || !email) {
        return res.status(400).json({ error: "productId, size, and email are required" });
      }
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return res.status(400).json({ error: "Invalid email" });
      }
      await storage.createStockNotification(Number(productId), productName || '', size, email);
      res.json({ success: true });
    } catch (err: any) {
      logError("[StockNotify] Error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/stock-notify/count/:productId", async (req, res) => {
    try {
      const productId = parseInt(req.params.productId);
      if (isNaN(productId)) return res.status(400).json({ error: "Invalid product ID" });
      const size = req.query.size as string | undefined;
      const count = await storage.getStockNotificationCount(productId, size);
      res.json({ count });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Price drop subscriptions - public
  app.post("/api/price-drop-notify", async (req, res) => {
    try {
      const { productId, productName, email } = req.body;
      if (!productId || !email) return res.status(400).json({ error: "productId and email are required" });
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) return res.status(400).json({ error: "Invalid email" });
      const product = await storage.getProduct(Number(productId));
      if (!product) return res.status(404).json({ error: "Product not found" });
      const alreadySubscribed = await storage.checkPriceDropSubscription(Number(productId), email);
      if (alreadySubscribed) return res.json({ success: true, alreadySubscribed: true });
      const baseP = product.price || 0;
      const discP = (product as any).discountPercent || 0;
      const effectiveP = discP > 0 ? Math.round(baseP * (1 - discP / 100)) : baseP;
      await storage.createPriceDropSubscription(Number(productId), productName || product.name || '', email, effectiveP);
      res.json({ success: true, alreadySubscribed: false });
    } catch (err: any) {
      logError("[PriceDrop] Error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/price-drop-notify/check", async (req, res) => {
    try {
      const productId = Number(req.query.productId);
      const email = String(req.query.email || '');
      if (!productId || !email) return res.status(400).json({ error: "productId and email are required" });
      const subscribed = await storage.checkPriceDropSubscription(productId, email);
      res.json({ subscribed });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/price-drop-notify/my", async (req, res) => {
    try {
      const email = String(req.query.email || '');
      if (!email) return res.json({ productIds: [], subscriptions: [] });
      const [productIds, subscriptions] = await Promise.all([
        storage.getSubscribedProductIdsByEmail(email),
        storage.getPriceDropSubscriptionsByEmail(email),
      ]);
      res.json({ productIds, subscriptions });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/price-drop-notify", async (req, res) => {
    try {
      const { productId, email } = req.body;
      if (!productId || !email) return res.status(400).json({ error: "productId and email are required" });
      await storage.deletePriceDropSubscription(Number(productId), String(email));
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/stock-notify/my", async (req, res) => {
    try {
      const email = String(req.query.email || '');
      if (!email) return res.json({ subscriptions: [] });
      const subscriptions = await storage.getStockNotificationsByEmail(email);
      res.json({ subscriptions });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/stock-notify", async (req, res) => {
    try {
      const { productId, size, email } = req.body;
      if (!productId || !size || !email) return res.status(400).json({ error: "productId, size and email are required" });
      await storage.deleteStockNotification(Number(productId), String(size), String(email));
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/admin/price-drop-notify", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) return res.status(401).json({ error: "Unauthorized" });
    try {
      const subscriptions = await storage.getAllPriceDropSubscriptions();
      res.json(subscriptions);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Test email (admin only)
  app.post("/api/admin/test-email", async (req, res) => {
    const reqUser = (req as any).user;
    if (!reqUser || reqUser.role !== 'admin') return res.status(403).json({ error: "Forbidden" });
    const { to } = req.body;
    if (!to) return res.status(400).json({ error: "to is required" });
    try {
      const { sendEmail } = await import('./email');
      const ok = await sendEmail({
        to,
        subject: `[TEST] Тест email от BOOOMERANGS`,
        html: `<p>Это тестовое письмо от BOOOMERANGS. Если вы его видите — SMTP работает корректно.</p><p>Время: ${new Date().toISOString()}</p>`,
      });
      res.json({ success: ok });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Test post-purchase email — creates a real promo code and sends the real template
  app.post("/api/admin/test-ppemail", async (req, res) => {
    const reqUser = (req as any).user;
    const apiKey = req.headers["x-api-key"];
    const isAdmin = (reqUser && reqUser.role === 'admin') || apiKey === getAdminKey();
    if (!isAdmin) return res.status(403).json({ error: "Forbidden" });
    const { to, name } = req.body;
    if (!to) return res.status(400).json({ error: "to is required" });
    try {
      const { sendEmail, getPostPurchaseEmailHtml } = await import('./email');
      const { getRecommendations } = await import('./recommendations');

      const suffix = Math.random().toString(36).substring(2, 7).toUpperCase();
      const promoCode = `THANKS-${suffix}`;
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

      await storage.createPromoCode({
        code: promoCode,
        discountPercent: 10,
        maxUses: 1,
        expiresAt,
        isActive: true,
      });

      const allProducts = await storage.getProducts();
      const visibleProducts = allProducts.filter((p: any) =>
        !p.isHidden && p.price > 0 && typeof p.imageUrl === 'string' && p.imageUrl.startsWith('http')
      );
      const recs = visibleProducts.slice(0, 3) as Array<{ name: string; slug?: string; price: number; imageUrl?: string; thumbnailUrl?: string }>;

      const html = getPostPurchaseEmailHtml({
        customerName: name || 'Дмитрий',
        aiText: '',
        recommendations: recs,
        promoCode,
        discountPercent: 10,
        validityHours: 24,
      });

      const ok = await sendEmail({
        to,
        subject: `[TEST] Подарок за покупку — скидка 10% на следующий заказ`,
        html,
      });

      res.json({ success: ok, promoCode, expiresAt });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Temporary: create a test order in "paid" status for artist stats testing
  app.post("/api/admin/test-order", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      const { items, customerName = "Тест Покупатель", customerEmail = "test-buyer@bmgtest.ru", refSlug } = req.body;
      if (!items || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: "items array required" });
      }
      const total = items.reduce((s: number, i: any) => s + (i.price || 0) * (i.quantity || 1), 0);
      const order = await storage.createOrder({
        sessionId: `test_${Date.now()}`,
        customerName,
        customerEmail,
        customerPhone: "+70000000000",
        address: "Тестовый адрес, г. Москва",
        items,
        total,
        isWholesale: false,
        transportCompany: "cdek",
      });
      await storage.updateOrderStatus(order.id, "paid");

      const commissionsCreated: string[] = [];

      // Ref-commission (if refSlug provided — simulates buyer coming via ref link)
      if (refSlug) {
        try {
          const refPartner = await getApprovedPartnerCached(String(refSlug).toLowerCase());
          if (refPartner) {
            const now = new Date();
            const monthlyYear = now.getUTCFullYear();
            const monthlyMonth = now.getUTCMonth() + 1;

            if (refPartner.isArtist) {
              // Артист как реферер: собственные товары — по artistRate, чужие — по commissionOverride ?? artistRate.
              const globalPercent = await getGlobalPartnerCommissionPercentCached();

              // Считаем сумму собственных товаров артиста в тест-корзине
              let ownRaw = 0;
              for (const item of items) {
                const itemArtistSlug = item.artistSlug as string | null | undefined;
                if (itemArtistSlug === refPartner.partnerSlug) {
                  ownRaw += (item.price || 0) * (item.quantity || 1);
                }
              }
              // В тест-заказе total = сумма позиций, скидки уже учтены в total
              const ownBase = Math.min(ownRaw, total);
              const nonOwnBase = Math.max(0, total - ownBase);

              // Собственные товары артиста через его реф-ссылку — реф-комиссия НЕ создаётся.
              // Продажа учитывается только в дашборде артиста (getArtistStatsBySlug).

              // Комиссия за чужие товары (commissionOverride ?? artistRate ?? global)
              if (nonOwnBase > 0) {
                const refRate = refPartner.commissionOverride ?? refPartner.artistRate ?? globalPercent ?? PARTNER_DEFAULT_COMMISSION_PERCENT;
                const refRateSource = refPartner.commissionOverride != null ? 'override' : refPartner.artistRate != null ? 'artistRate' : 'global';
                const nonOwnAmount = Math.round(nonOwnBase * refRate / 100);
                await storage.createPartnerCommission({
                  partnerId: refPartner.id,
                  orderId: order.id,
                  orderItemsTotal: nonOwnBase,
                  commissionPercent: refRate,
                  commissionAmount: nonOwnAmount,
                  commissionType: 'referral',
                });
                commissionsCreated.push(`ref-nonown:${refSlug} ${refRate}% (${refRateSource}) = ${nonOwnAmount / 100}₽`);
                logInfo(`[TestOrder] Artist non-own ref commission: order=${order.id} partner=${refSlug} base=${nonOwnBase / 100} percent=${refRate} (${refRateSource}) amount=${nonOwnAmount / 100}`);
              }

            } else if (refPartner.commissionOverride != null) {
              // Обычный партнёр с индивидуальной ставкой
              const commissionAmount = Math.round(total * refPartner.commissionOverride / 100);
              await storage.createPartnerCommission({
                partnerId: refPartner.id,
                orderId: order.id,
                orderItemsTotal: total,
                commissionPercent: refPartner.commissionOverride,
                commissionAmount,
                commissionType: 'referral',
              });
              commissionsCreated.push(`ref:${refSlug} ${refPartner.commissionOverride}% (override) = ${commissionAmount / 100}₽`);
              logInfo(`[TestOrder] Ref commission: order=${order.id} partner=${refSlug} percent=${refPartner.commissionOverride} (override) amount=${commissionAmount / 100}`);

            } else {
              // Прогрессивная шкала
              const monthlyCommissions = await storage.getMonthlyRefCommissions(refPartner.id, monthlyYear, monthlyMonth);
              const monthlyTotal = monthlyCommissions.reduce((s, c) => s + c.orderItemsTotal, 0) + total;
              const effectivePercent = getProgressiveCommissionRate(monthlyTotal);
              const percentSource = `progressive(${(monthlyTotal / 100).toFixed(0)}₽)`;
              const commissionAmount = Math.round(total * effectivePercent / 100);
              await storage.createPartnerCommission({
                partnerId: refPartner.id,
                orderId: order.id,
                orderItemsTotal: total,
                commissionPercent: effectivePercent,
                commissionAmount,
                commissionType: 'referral',
              });
              await storage.recalcMonthlyCommissions(refPartner.id, monthlyYear, monthlyMonth, effectivePercent);
              commissionsCreated.push(`ref:${refSlug} ${effectivePercent}% (${percentSource}) = ${commissionAmount / 100}₽`);
              logInfo(`[TestOrder] Ref commission: order=${order.id} partner=${refSlug} percent=${effectivePercent} (${percentSource}) amount=${commissionAmount / 100}`);
            }
          } else {
            logWarn(`[TestOrder] refSlug '${refSlug}' not found or not approved`);
          }
        } catch (e: any) {
          logError('[TestOrder] Ref commission error:', e?.message);
        }
      }

      // Artist-commissions: per item artistSlug field
      try {
        const artistItemsMap = new Map<string, { totalAmount: number }>();
        for (const item of items) {
          const artistSlug = item.artistSlug as string | null | undefined;
          if (!artistSlug) continue;
          const itemAmount = (item.price || 0) * (item.quantity || 1);
          const entry = artistItemsMap.get(artistSlug);
          if (entry) { entry.totalAmount += itemAmount; }
          else { artistItemsMap.set(artistSlug, { totalAmount: itemAmount }); }
        }
        for (const [artistSlug, { totalAmount }] of artistItemsMap) {
          if (totalAmount <= 0) continue;
          const artist = await getApprovedPartnerCached(artistSlug);
          if (!artist || !artist.isArtist || artist.artistRate == null) continue;
          const commissionAmount = Math.round(totalAmount * artist.artistRate / 100);
          await storage.createPartnerCommission({
            partnerId: artist.id,
            orderId: order.id,
            orderItemsTotal: totalAmount,
            commissionPercent: artist.artistRate,
            commissionAmount,
            commissionType: 'artist',
          });
          commissionsCreated.push(`artist:${artistSlug} ${artist.artistRate}% = ${commissionAmount / 100}₽`);
          logInfo(`[TestOrder] Artist commission: order=${order.id} artist=${artistSlug} base=${totalAmount / 100} percent=${artist.artistRate} amount=${commissionAmount / 100} type=artist`);
        }
      } catch (e: any) {
        logError('[TestOrder] Artist commission error:', e?.message);
      }

      res.json({ success: true, orderId: order.id, total, commissionsCreated });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Temporary: delete a test commission by id
  app.delete("/api/admin/test-commission/:id", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      const ydbMod = await import("ydb-sdk");
      const ydbDriver = await waitForDriver();
      if (!ydbDriver) return res.status(503).json({ error: "YDB not available" });
      await ydbDriver.tableClient.withSession(async (session: any) => {
        await session.executeQuery(
          `DECLARE $id AS Uint64; DELETE FROM partner_commissions WHERE id = $id`,
          { $id: ydbMod.TypedValues.uint64(Number(req.params.id)) }
        );
      });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Migrate commission_type for legacy NULL records
  // Checks each commission's order items against partner's artist products
  app.post("/api/admin/migrate-commission-types", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      const ydbMod = await import("ydb-sdk");
      const ydbDriver = await waitForDriver();
      if (!ydbDriver) return res.status(503).json({ error: "YDB not available" });

      // 1. Fetch all commissions with NULL commission_type
      const nullRows: any[] = await ydbDriver.tableClient.withSession(async (session: any) => {
        const r = await session.executeQuery(
          `SELECT id, partner_id, order_id FROM partner_commissions WHERE commission_type IS NULL LIMIT 500;`
        );
        const rs = r.resultSets[0];
        if (!rs?.rows || !rs.columns) return [];
        return rs.rows.map((row: any) => {
          const cols = row.items || [];
          const getValue = (i: number) => {
            const c = cols[i];
            if (!c) return null;
            const k = Object.keys(c).find(k => k !== 'null_flag_value');
            return k ? (c as any)[k] : null;
          };
          return {
            id: Number(getValue(0)),
            partnerId: Number(getValue(1)),
            orderId: Number(getValue(2)),
          };
        });
      });

      if (nullRows.length === 0) return res.json({ updated: 0, message: "Нет записей с NULL commission_type" });

      // 2. Build map: partnerId → Set of artist product names (lowercase)
      const allProducts = (await storage.getProducts()) as any[];
      const partnerProductNames = new Map<number, Set<string>>();

      // 3. For each commission, determine type
      let updatedArtist = 0;
      let updatedReferral = 0;

      for (const row of nullRows) {
        // Get this partner's artist product names (cached per partner)
        if (!partnerProductNames.has(row.partnerId)) {
          const partner = await storage.getPartnerById(row.partnerId);
          if (partner?.partnerSlug) {
            const names = new Set<string>(
              allProducts
                .filter((p: any) => p.artistSlug === partner.partnerSlug)
                .map((p: any) => (p.name || '').toLowerCase())
            );
            partnerProductNames.set(row.partnerId, names);
          } else {
            partnerProductNames.set(row.partnerId, new Set());
          }
        }

        const artistNames = partnerProductNames.get(row.partnerId) || new Set();
        let commType = 'referral';

        if (artistNames.size > 0) {
          // Check order items
          const order = await storage.getOrder(row.orderId);
          if (order?.items && Array.isArray(order.items)) {
            const hasArtistItem = order.items.some((item: any) => {
              const name = (item.productName || item.name || '').toLowerCase();
              return artistNames.has(name);
            });
            if (hasArtistItem) commType = 'artist';
          }
        }

        // Update the record
        await ydbDriver.tableClient.withSession(async (session: any) => {
          await session.executeQuery(
            `DECLARE $id AS Uint64; DECLARE $type AS Utf8;
             UPDATE partner_commissions SET commission_type = $type WHERE id = $id;`,
            {
              $id: ydbMod.TypedValues.uint64(row.id),
              $type: ydbMod.TypedValues.utf8(commType),
            }
          );
        });

        if (commType === 'artist') updatedArtist++;
        else updatedReferral++;
      }

      res.json({ updated: nullRows.length, artist: updatedArtist, referral: updatedReferral });
    } catch (err: any) {
      logError('[Migrate commission types]', err);
      res.status(500).json({ error: err.message });
    }
  });

  // Temporary: delete a test order by id
  app.delete("/api/admin/test-order/:id", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      const ydbMod = await import("ydb-sdk");
      const ydbDriver = await waitForDriver();
      if (!ydbDriver) return res.status(503).json({ error: "YDB not available" });
      await ydbDriver.tableClient.withSession(async (session: any) => {
        await session.executeQuery(
          `DECLARE $id AS Uint64; DELETE FROM orders WHERE id = $id`,
          { $id: ydbMod.TypedValues.uint64(Number(req.params.id)) }
        );
      });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  registerReviewsRoutes(app);

  // YCP — «Кнопка „Купить“» Яндекса: ping/cart/checkout/status (см. server/ycp.ts)
  registerYcpRoutes(app);

  // Merch order form
  app.post("/api/merch-order", async (req, res) => {
    try {
      const { name, contact, socials, format, message, wantPartner, consent } = req.body;
      if (!name || !contact) {
        return res.status(400).json({ error: "Заполните обязательные поля" });
      }
      if (consent !== true) {
        return res.status(400).json({ error: "Нужно согласие на обработку персональных данных" });
      }
      const payload = {
        name: String(name),
        contact: String(contact),
        socials: socials ? String(socials) : undefined,
        format: format ? String(format) : undefined,
        message: message ? String(message) : undefined,
        wantPartner: !!wantPartner,
      };
      notifyMerchOrder(payload);
      vkNotifyMerchOrder(payload);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Привязка промокодов попапа и главной к bonus_settings.
  // ВАЖНО: здесь НИЧЕГО не создаётся. Раньше инициализатор при пустом или
  // сбойном ответе YDB создавал новый WELCOME10 со скидкой 10 % — после каждого
  // деплоя попап «возвращался» к 10 %, а в promo_codes копились дубли кода.
  // Теперь только ищем существующий код (по ID, затем по коду) и чиним привязку.
  (async () => {
    try {
      await new Promise(resolve => setTimeout(resolve, 5000));
      const popupPromoId = await storage.getBonusSetting("popup_promo_id");
      await new Promise(resolve => setTimeout(resolve, 500));
      const homepagePromoId = await storage.getBonusSetting("homepage_promo_id");
      await new Promise(resolve => setTimeout(resolve, 500));
      const allPromos = await storage.getPromoCodes();

      const popupPromo = resolveSubscriptionPromo(allPromos, popupPromoId, "WELCOME10");
      if (popupPromo) {
        if (String(popupPromo.id) !== String(popupPromoId || "")) {
          await storage.setBonusSetting("popup_promo_id", String(popupPromo.id));
        }
        logInfo(`[Init] Popup promo: ${popupPromo.code} (${popupPromo.discountPercent}%), ID ${popupPromo.id}`);
      } else {
        logWarn("[Init] Popup promo not found (WELCOME10) — попап скрыт, пока код не создан в админке");
      }

      const homepagePromo = resolveSubscriptionPromo(allPromos, homepagePromoId, "WELCOME7");
      if (homepagePromo) {
        if (String(homepagePromo.id) !== String(homepagePromoId || "")) {
          await storage.setBonusSetting("homepage_promo_id", String(homepagePromo.id));
        }
        logInfo(`[Init] Homepage promo: ${homepagePromo.code} (${homepagePromo.discountPercent}%), ID ${homepagePromo.id}`);
      } else {
        logWarn("[Init] Homepage promo not found (WELCOME7) — баннер скрыт, пока код не создан в админке");
      }
    } catch (err) {
      logError("[Init] Failed to bind subscription promo codes:", err);
    }
  })();

  // Auth routes
  app.use("/api/auth", authRoutes);

  // Partner platform routes
  app.use("/api/partner", partnerRoutes);
  app.use("/api/admin", adminPartnerRoutes);
  app.use("/api/admin", adminWholesaleRoutes);
  // Redirect /r/:slug — sets ref cookie + counts click + redirects (target via ?to=/path)
  app.get("/r/:slug", partnerRefRedirectHandler);
  // Apply ?ref=slug query middleware globally so any landing URL with ?ref= sets the cookie
  app.use(partnerRefQueryMiddleware);

  // Register Telegram wholesale bot webhook
  // Strip www. prefix — Telegram does not follow 301 redirects, www→non-www redirect breaks webhooks
  const tgWebhookBase = (tempPublicOrigin() || process.env.APP_DOMAIN || process.env.SITE_URL || 'https://booomerangs.ru')
    .replace('https://www.', 'https://')
    .replace('http://www.', 'http://');
  registerWholesaleWebhook(`${tgWebhookBase}/api/auth/telegram/webhook`).catch(err => {
    logError('[Init] Failed to register Telegram webhook:', err);
  });

  // Register chat webhook for retail bot (replies from admin)
  setTimeout(() => {
    registerChatWebhook(`${tgWebhookBase}/api/telegram/chat-webhook`).catch(err => {
      logError('[Init] Failed to register chat webhook:', err);
    });
  }, 2000);

  // Ответы менеджера из ВК → в чат сайта.
  // Основной путь — Callback API (вебхук ниже): в serverless-контейнере он надёжнее,
  // потому что VK сам присылает POST, а не мы держим висящий Long Poll.
  // Long Poll оставлен резервом (с ключом сообщества он доступен не всегда — код 29).
  setTimeout(() => {
    startVkLongPoll(async (vkMessageId, replyText, adminName, incomingMessageId) => {
      await deliverVkAdminMessage({
        vkMessageId,
        incomingMessageId,
        text: replyText,
        author: adminName,
        invalidate: chatCacheInvalidate,
      });
    });
  }, 3000);

  registerVkCallbackWebhook(app, chatCacheInvalidate);

  // Диагностика и настройка Callback API сообщества (админ-ключ).
  app.get("/api/admin/vk/callback-status", async (req, res) => {
    if (req.headers["x-api-key"] !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      res.json(await getVkCallbackStatus());
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/admin/vk/callback-setup", async (req, res) => {
    if (req.headers["x-api-key"] !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      // body.recreate=true → удалить старый сервер и переподтвердить адрес заново
      const result = await setupVkCallbackApi({
        recreate: req.body?.recreate === true,
        events: req.body?.events,
      });
      res.status(result.ok ? 200 : 502).json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ============================================
  // CHAT API
  // ============================================

  // In-memory cache for GET /api/chat/messages — reduces YDB reads by ~90%
  // Key: `${sessionId}:${since ?? 0}`, TTL: 5 seconds
  // Invalidated immediately when any message is saved for that session
  const chatCache = new Map<string, { data: any[]; expiresAt: number }>();
  const CHAT_CACHE_TTL_MS = 5_000;

  function chatCacheGet(sessionId: string, since: number | undefined): any[] | null {
    const key = `${sessionId}:${since ?? 0}`;
    const entry = chatCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) { chatCache.delete(key); return null; }
    return entry.data;
  }

  function chatCacheSet(sessionId: string, since: number | undefined, data: any[]): void {
    chatCache.set(`${sessionId}:${since ?? 0}`, { data, expiresAt: Date.now() + CHAT_CACHE_TTL_MS });
  }

  function chatCacheInvalidate(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const key of chatCache.keys()) {
      if (key.startsWith(prefix)) chatCache.delete(key);
    }
  }

  // Cleanup expired entries every 60 seconds to prevent memory leak
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of chatCache.entries()) {
      if (now > entry.expiresAt) chatCache.delete(key);
    }
  }, 60_000).unref();

  app.post("/api/chat/upload-image", authMiddleware, async (req: any, res) => {
    try {
      const { imageData, sessionId } = req.body;
      logInfo(`[Chat] Upload image request: sessionId=${sessionId?.slice(0, 8)}, hasImageData=${!!imageData}, dataLength=${imageData?.length || 0}`);
      if (!imageData || !sessionId) {
        return res.status(400).json({ error: "imageData and sessionId are required" });
      }
      const match = imageData.match(/^data:(image\/[a-zA-Z+]+);base64,/);
      if (!match) {
        logError("[Chat] Invalid image data format");
        return res.status(400).json({ error: "Invalid image data" });
      }
      const mimeType = match[1];
      const ext = mimeType.includes("png") ? "png" : mimeType.includes("webp") ? "webp" : "jpg";
      const base64Data = imageData.replace(/^data:image\/[a-zA-Z+]+;base64,/, "");
      const buffer = Buffer.from(base64Data, "base64");
      logInfo(`[Chat] Image buffer size: ${buffer.length} bytes, type: ${mimeType}`);
      if (buffer.length > 5 * 1024 * 1024) {
        return res.status(400).json({ error: "Image too large (max 5MB)" });
      }
      const filename = `chat_images/chat_${sessionId.slice(0, 8)}_${Date.now()}.${ext}`;
      const url = await uploadToYandexStorage(buffer, filename, mimeType);
      logInfo(`[Chat] S3 upload result: ${url ? url : 'NULL (failed)'}`);
      if (!url) {
        return res.status(500).json({ error: "Failed to upload image" });
      }
      res.json({ url });
    } catch (err: any) {
      logError("[Chat] Image upload error:", err.message);
      res.status(500).json({ error: "Upload failed" });
    }
  });

  app.post("/api/chat/message", authMiddleware, async (req: any, res) => {
    try {
      const { sessionId, text, userName, userId, imageUrl } = req.body;
      if (!sessionId || (!text?.trim() && !imageUrl)) {
        return res.status(400).json({ error: "sessionId and text or imageUrl are required" });
      }
      const isWholesale = (req as any).user?.role === 'wholesale';
      const effectiveUserName = userName || (req as any).user?.name || undefined;
      const effectiveUserId = userId || ((req as any).user?.id ? String((req as any).user.id) : undefined);
      const { randomUUID } = await import("crypto");
      const messageId = randomUUID();
      const timestamp = Date.now();
      const msgText = text?.trim() || (imageUrl ? '📷 Фото' : '');
      const tgMessageId = await sendChatNotification(sessionId, msgText, effectiveUserName, isWholesale, imageUrl || undefined);
      const vkMessageId = await sendVkChatNotification(sessionId, text?.trim() || '', effectiveUserName, imageUrl || undefined, isWholesale);
      await storage.saveChatMessage({
        messageId,
        sessionId,
        sender: 'client',
        text: msgText,
        timestamp,
        userId: effectiveUserId,
        userName: effectiveUserName,
        tgMessageId: tgMessageId || undefined,
        vkMessageId: vkMessageId || undefined,
        imageUrl: imageUrl || undefined,
      });
      chatCacheInvalidate(sessionId);
      res.json({ success: true, messageId, timestamp });
    } catch (err: any) {
      logError("[Chat] Error saving message:", err.message);
      res.status(500).json({ error: "Failed to send message" });
    }
  });

  app.get("/api/chat/messages/:sessionId", async (req, res) => {
    try {
      const { sessionId } = req.params;
      const since = req.query.since ? Number(req.query.since) : undefined;
      const cached = chatCacheGet(sessionId, since);
      if (cached !== null) {
        return res.json({ messages: cached });
      }
      const messages = await storage.getChatMessages(sessionId, since);
      chatCacheSet(sessionId, since, messages);
      res.json({ messages });
    } catch (err: any) {
      logError("[Chat] Error fetching messages:", err.message);
      res.status(500).json({ error: "Failed to fetch messages" });
    }
  });

  registerAiChatRoute(app, requireAdminRole);
  registerProductInfoRoute(app);
  registerOllamaRoutes(app, authMiddleware, requireAdminRole);

  // ─── Proactive chat stats ────────────────────────────────────────────────────
  registerProactiveStatsRoutes(app, checkAdminKey);
  // ─── End Proactive chat stats ────────────────────────────────────────────────

  // ─── Admin AI Agent ──────────────────────────────────────────────────────────
  registerAdminAgentRoutes(app, checkAdminKey);
  // ─── End Admin AI Agent ──────────────────────────────────────────────────────

  // ─── Autonomous Agent Queue ───────────────────────────────────────────────────
  registerAgentQueueRoutes(app, checkAdminKey, resetAiKnowledgeCache);
  // ─── End Autonomous Agent Queue ───────────────────────────────────────────────

  // AI Knowledge management (admin)
  registerAiKnowledgeRoutes(app, checkAdminKey);

  // ─── Addon Order (дозаказ к оплаченному заказу) ───────────────────────────────
  registerAddonOrderRoutes(app);
  // ─── End Addon Order ──────────────────────────────────────────────────────────

  // ─── Telegram Chat Webhook ────────────────────────────────────────────────────
  registerTelegramChatWebhook(app, chatCacheInvalidate);
  // ─── End Telegram Chat Webhook ────────────────────────────────────────────────

  // ============================================
  // VK ACTION ENDPOINT (one-click approve/reject)
  // ============================================

  app.get("/api/vk-action", async (req: any, res) => {
    const { act, id, exp, sig } = req.query as Record<string, string>;

    const htmlPage = (ok: boolean, message: string) => `
<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${ok ? "Готово" : "Ошибка"}</title>
  <style>
    body { font-family: -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f5f5f5; }
    .card { background: white; border-radius: 16px; padding: 40px 32px; text-align: center; max-width: 360px; box-shadow: 0 4px 24px rgba(0,0,0,0.1); }
    .icon { font-size: 56px; margin-bottom: 16px; }
    h2 { margin: 0 0 8px; font-size: 22px; color: #111; }
    p { margin: 0; color: #666; font-size: 15px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${ok ? "✅" : "❌"}</div>
    <h2>${ok ? "Готово!" : "Ошибка"}</h2>
    <p>${message}</p>
  </div>
</body>
</html>`;

    if (!act || !id || !exp || !sig) {
      return res.status(400).send(htmlPage(false, "Неверная ссылка — отсутствуют параметры."));
    }

    let valid = false;
    try {
      valid = verifyActionLink(act, id, exp, sig);
    } catch {
      return res.status(400).send(htmlPage(false, "Ошибка проверки подписи."));
    }

    if (!valid) {
      return res.status(403).send(htmlPage(false, "Ссылка недействительна или срок её действия истёк (7 дней)."));
    }

    const numId = parseInt(id);
    if (isNaN(numId)) {
      return res.status(400).send(htmlPage(false, "Неверный ID."));
    }

    try {
      if (act === "wh_approve") {
        // Скидка по умолчанию при приёме оптовика — 0, назначается вручную
        const success = await authStorage.approveWholesale(numId, true, 0);
        if (!success) return res.send(htmlPage(false, "Не удалось найти пользователя или он уже обработан."));
        await authStorage.verifyEmailAdmin(numId);
        logInfo(`[VK Action] Wholesale user ${numId} approved`);
        return res.send(htmlPage(true, "Клиент принят без скидки, письмо отправлено. Скидку при желании назначьте вручную."));

      } else if (act === "wh_reject") {
        const success = await authStorage.approveWholesale(numId, false, 0);
        if (!success) return res.send(htmlPage(false, "Не удалось найти пользователя или он уже обработан."));
        logInfo(`[VK Action] Wholesale user ${numId} rejected`);
        return res.send(htmlPage(true, "Заявка отклонена."));

      } else if (act === "review_approve" || act === "review_reject") {
        // Модерация отзывов перенесена в админку — старые ссылки больше не выполняют действий.
        logInfo(`[VK Action] Review moderation via VK disabled (act=${act}, id=${numId})`);
        return res.status(403).send(htmlPage(false, "Модерация отзывов перенесена в админку сайта."));

      } else {
        return res.status(400).send(htmlPage(false, "Неизвестное действие."));
      }
    } catch (err: any) {
      logError("[VK Action] Error:", err.message);
      return res.status(500).send(htmlPage(false, "Внутренняя ошибка сервера. Попробуйте позже."));
    }
  });

  // ============================================
  // CDEK DELIVERY API (PUBLIC - before auth)
  // ============================================

  // Search cities by name or postal code (local cache for instant autocomplete)
  cdekService.loadCitiesCache().catch(() => {});

  app.get("/api/cdek/cities", async (req, res) => {
    try {
      const { city, postal_code } = req.query;
      
      if (!city && !postal_code) {
        return res.status(400).json({ error: "Укажите city или postal_code" });
      }

      if (typeof postal_code === 'string') {
        const cities = await cdekService.getCities({
          country_codes: "RU",
          postal_code,
          size: 50,
        });
        return res.json(cities);
      }

      const cityStr = typeof city === 'string' ? city : '';
      
      if (cdekService.isCitiesCacheReady()) {
        const results = cdekService.searchCitiesLocal(cityStr, 20);
        return res.json(results);
      }

      const cities = await cdekService.getCities({
        country_codes: "RU",
        city: cityStr,
        size: 50,
      });
      res.json(cities);
    } catch (error: any) {
      logError("[CDEK] Cities error:", error.message);
      res.status(500).json({ error: "Ошибка при поиске городов" });
    }
  });

  // Get delivery points (PVZ) by city code
  app.get("/api/cdek/delivery-points", async (req, res) => {
    try {
      const { city_code, postal_code, type } = req.query;
      
      if (!city_code && !postal_code) {
        return res.status(400).json({ error: "Укажите city_code или postal_code" });
      }
      
      const cityCodeNum = city_code ? Number(city_code) : undefined;
      if (city_code && isNaN(cityCodeNum!)) {
        return res.status(400).json({ error: "city_code должен быть числом" });
      }
      
      const points = await cdekService.getDeliveryPoints({
        city_code: cityCodeNum,
        postal_code: typeof postal_code === 'string' ? postal_code : undefined,
        type: (typeof type === 'string' ? type : "PVZ") as any,
        country_code: "RU",
        size: 100,
      });
      
      res.json(points);
    } catch (error: any) {
      logError("[CDEK] Delivery points error:", error.message);
      res.status(500).json({ error: "Ошибка при получении пунктов выдачи" });
    }
  });

  // Calculate delivery cost
  app.post("/api/cdek/calculate", async (req, res) => {
    try {
      const { to_city_code, to_postal_code, to_address, weight, tariff_code } = req.body;
      
      if (!to_city_code && !to_postal_code) {
        return res.status(400).json({ error: "Укажите to_city_code или to_postal_code" });
      }
      
      const toCityCode = to_city_code ? Number(to_city_code) : undefined;
      if (to_city_code && isNaN(toCityCode!)) {
        return res.status(400).json({ error: "to_city_code должен быть числом" });
      }
      
      const packageWeight = weight ? Math.max(100, Math.min(Number(weight), 50000)) : 500;
      
      const request = {
        from_location: { code: CDEK_SENDER_CITY_CODE },
        to_location: {
          code: toCityCode,
          postal_code: typeof to_postal_code === 'string' ? to_postal_code : undefined,
          address: typeof to_address === 'string' ? to_address : undefined,
        },
        packages: [{
          weight: packageWeight,
          length: 29,
          width: 20,
          height: 5,
        }],
      };
      
      if (tariff_code) {
        const tariffCodeNum = Number(tariff_code);
        if (isNaN(tariffCodeNum)) {
          return res.status(400).json({ error: "tariff_code должен быть числом" });
        }
        const result = await cdekService.calculateTariff({
          ...request,
          tariff_code: tariffCodeNum,
        });
        return res.json({ tariffs: result ? [result] : [] });
      }
      
      const tariffs = await cdekService.calculateTariffs(request);
      
      // Filter popular tariffs
      const popularTariffs = tariffs.filter(t => 
        [136, 137, 138, 139, 366, 368].includes(t.tariff_code)
      );
      
      const result = popularTariffs.length > 0 ? popularTariffs : tariffs.slice(0, 5);
      res.json({ tariffs: result });
    } catch (error: any) {
      logError("[CDEK] Calculate error:", error.message);
      res.status(500).json({ error: "Ошибка при расчёте доставки", details: error.message });
    }
  });

  // Get available tariffs info
  app.get("/api/cdek/tariffs", (_req, res) => {
    res.json({
      tariffs: CDEK_TARIFFS,
      descriptions: {
        136: "Посылка дверь-дверь",
        137: "Посылка дверь-склад (до ПВЗ)",
        138: "Посылка склад-дверь",
        139: "Посылка склад-склад (ПВЗ-ПВЗ)",
        366: "Посылка дверь-склад эконом",
        368: "Посылка склад-склад эконом",
      },
      from_city: "Тульская область, г. Новомосковск, ПВЗ ул. Мира 3ж",
      from_city_code: CDEK_SENDER_CITY_CODE,
    });
  });

  // Proxy for CDEK Widget v3 - compatible with official service.php format
  // Widget sends: { action: 'offices' | 'calculate', ...params }
  app.get("/api/cdek/maps-key", (_req, res) => {
    const key = process.env.CDEK_MAPS_API_KEY || '';
    res.json({ key });
  });

  app.get("/api/cdek/widget-proxy", async (req, res) => {
    try {
      const { action, ...params } = req.query;
      
      // If no action, it's initial config check
      if (!action) {
        logInfo('[CDEK Widget Proxy] Initial config check');
        res.setHeader('X-Service-Version', '3.11.1');
        return res.json({ status: 'ok', version: '3.11.1' });
      }

      logInfo(`[CDEK Widget Proxy] GET action=${action}`, params);
      res.setHeader('X-Service-Version', '3.11.1');

      if (action === 'offices') {
        const queryParams = new URLSearchParams();
        for (const [key, value] of Object.entries(params)) {
          if (value !== undefined && value !== null && value !== '' && key !== 'action' && key !== 'default_city_code') {
            queryParams.append(key, String(value));
          }
        }
        
        // Use default_city_code if city_code not provided
        if (!queryParams.has('city_code') && !queryParams.has('postal_code')) {
          const defaultCityCode = params.default_city_code;
          if (defaultCityCode) {
            queryParams.append('city_code', String(defaultCityCode));
            logInfo(`[CDEK Widget Proxy GET] Using default city_code: ${defaultCityCode}`);
          } else {
            logInfo('[CDEK Widget Proxy GET] No city filter, returning empty offices');
            return res.json([]);
          }
        }
        
        const url = `/deliverypoints?${queryParams.toString()}`;
        logInfo(`[CDEK Widget Proxy GET] Fetching offices: ${url}`);
        const result = await (cdekService as any).request("GET", url);
        return res.json(result);
      }

      if (action === 'calculate') {
        const result = await (cdekService as any).request("POST", "/calculator/tarifflist", params);
        return res.json(result);
      }

      res.status(400).json({ message: 'Unknown action' });
    } catch (error: any) {
      logError("[CDEK Widget Proxy] Error:", error.message);
      res.status(500).json({ error: "Proxy error", details: error.message });
    }
  });

  app.post("/api/cdek/widget-proxy", async (req, res) => {
    try {
      // Merge query params and body (widget may send action in either)
      const requestData = { ...req.query, ...req.body };
      const { action, ...params } = requestData;

      logInfo(`[CDEK Widget Proxy] POST action=${action}`, JSON.stringify(params).slice(0, 200));
      res.setHeader('X-Service-Version', '3.11.1');

      if (!action) {
        return res.status(400).json({ message: 'Action is required' });
      }

      if (action === 'offices') {
        // For offices, we need to convert params to query string for GET request
        const queryParams = new URLSearchParams();
        for (const [key, value] of Object.entries(params)) {
          if (value !== undefined && value !== null && value !== '' && key !== 'action' && key !== 'default_city_code') {
            if (typeof value === 'object') {
              queryParams.append(key, JSON.stringify(value));
            } else {
              queryParams.append(key, String(value));
            }
          }
        }
        
        // Use default_city_code if city_code not provided
        if (!queryParams.has('city_code') && !queryParams.has('postal_code')) {
          const defaultCityCode = params.default_city_code || req.query.default_city_code;
          if (defaultCityCode) {
            queryParams.append('city_code', String(defaultCityCode));
            logInfo(`[CDEK Widget Proxy POST] Using default city_code: ${defaultCityCode}`);
          } else {
            logInfo('[CDEK Widget Proxy POST] No city filter provided');
            return res.json([]);
          }
        }
        
        const url = `/deliverypoints?${queryParams.toString()}`;
        logInfo(`[CDEK Widget Proxy] Fetching offices: ${url}`);
        const result = await (cdekService as any).request("GET", url);
        return res.json(result);
      }

      if (action === 'calculate') {
        const calcParams = { ...params };
        delete calcParams.action;
        delete calcParams.default_city_code;
        
        if (calcParams.from_location) {
          const fl = calcParams.from_location;
          Object.keys(fl).forEach(k => { if (fl[k] === null || fl[k] === undefined || fl[k] === '') delete fl[k]; });
        }
        if (calcParams.to_location) {
          const tl = calcParams.to_location;
          Object.keys(tl).forEach(k => { if (tl[k] === null || tl[k] === undefined || tl[k] === '') delete tl[k]; });
        }
        
        const toLocation = calcParams.to_location;
        if (!toLocation || (Object.keys(toLocation).length === 0) || 
            (!toLocation.code && !toLocation.address && !toLocation.postal_code)) {
          logInfo('[CDEK Widget Proxy] Empty to_location, returning empty tariffs');
          return res.json({ tariff_codes: [] });
        }
        
        logInfo(`[CDEK Widget Proxy] Calculating:`, JSON.stringify(calcParams).slice(0, 300));
        const result = await (cdekService as any).request("POST", "/calculator/tarifflist", calcParams);
        return res.json(result);
      }

      res.status(400).json({ message: 'Unknown action' });
    } catch (error: any) {
      logError("[CDEK Widget Proxy POST] Error:", error.message);
      res.status(500).json({ error: "Proxy error", details: error.message });
    }
  });
  
  // ============================================
  // STOCK DECREMENT HELPER
  // ============================================

  async function decrementStockForOrderItems(orderItems: any[]): Promise<void> {
    if (!Array.isArray(orderItems) || orderItems.length === 0) return;
    for (const item of orderItems) {
      const productId = item.productId;
      const quantity = Number(item.quantity) || 1;
      const size = item.size || null;
      if (!productId) continue;
      try {
        const product = await storage.getProduct(Number(productId));
        if (!product) continue;
        const newStock = Math.max(0, (product.stock ?? 0) - quantity);
        const updates: any = { stock: newStock };
        if (size && product.sizeStock && typeof product.sizeStock === 'object') {
          const sizeStockMap = product.sizeStock as Record<string, number>;
          // Списываем ТОЛЬКО существующий размер (с учётом legacy-вариантов вида
          // "(OneSize)", "One Size", "OneSize"). Если размера нет в карте —
          // sizeStock не трогаем, чтобы не плодить «фантомные» ключи с нулями
          // и не разводить сумму размеров с общим остатком.
          const norm = normalizeSizeKey(size);
          const matchingKey = Object.keys(sizeStockMap).find(k => normalizeSizeKey(k) === norm);
          if (matchingKey !== undefined) {
            const currentSizeQty = Number(sizeStockMap[matchingKey] ?? 0);
            const newSizeQty = Math.max(0, currentSizeQty - quantity);
            updates.sizeStock = { ...sizeStockMap, [matchingKey]: newSizeQty };
          }
        }
        await storage.updateProduct(Number(productId), updates);
        logInfo(`[StockDecrement] Product ${productId} (size: ${size ?? 'N/A'}): stock ${product.stock} → ${newStock}`);
      } catch (stockErr: any) {
        logError(`[StockDecrement] Error updating stock for product ${productId}:`, stockErr.message);
      }
    }
  }

  // ============================================
  // PAYMENT WEBHOOKS
  // ============================================

  // Settle a single preorder after its deposit payment is confirmed.
  // Mirrors the PREORDER-MULTI- success handling: marks the order paid,
  // bumps the preorder counter, sends Telegram/VK notifications and email.
  async function settlePreorderDepositPaid(
    preorderOrderId: number,
    paymentMethod: string,
    logPrefix: string,
  ): Promise<void> {
    const order = await storage.getOrder(preorderOrderId);
    if (!order) {
      logError(`${logPrefix} Paid preorder callback references missing order ${preorderOrderId}`);
      return;
    }
    if (order.status === "paid") {
      logInfo(`${logPrefix} Preorder ${preorderOrderId} already paid; skipping duplicate callback side effects`);
      return;
    }
    await storage.updateOrderStatus(preorderOrderId, "paid");
    await storage.updateOrderPreorderFields(preorderOrderId, { depositPaid: true, remainingAmount: 0 });
    const items = typeof order.items === 'string' ? JSON.parse(order.items) : (Array.isArray(order.items) ? order.items : []);
    const uniqueProductIds = [...new Set(items.map((i: any) => i.productId).filter(Boolean))];
    for (const pid of uniqueProductIds) {
      await storage.incrementPreorderCurrent(pid as number);
    }
    logInfo(`${logPrefix} Preorder paid: order ${preorderOrderId}, products: [${uniqueProductIds.join(', ')}]`);
    const productNames = [...new Set(items.map((i: any) => i.productName).filter(Boolean))].join(", ");
    const deliveryInfo = (() => {
      try {
        const cd = order.cdekData ? JSON.parse(order.cdekData as string) : null;
        if (!cd) return order.address || "—";
        if (cd.deliveryType === "pickup") return "Самовывоз";
        if (cd.pointAddress) return `СДЭК: ${cd.pointAddress}`;
        if (cd.deliveryType === "cdek") return "СДЭК";
        return order.address || "—";
      } catch { return order.address || "—"; }
    })();
    const notifData = {
      orderId: preorderOrderId,
      productName: productNames || "Предзаказ",
      customerName: order.customerName,
      customerEmail: order.customerEmail,
      depositAmount: order.total,
      totalAmount: order.total,
      items: items.map((i: any) => ({ name: i.productName, size: i.size, color: i.color, quantity: i.quantity || 1 })),
      shippingDate: null,
      paymentMethod,
      deliveryInfo,
    };
    notifyPreorderDeposit(notifData);
    vkNotifyPreorderDeposit(notifData);
    if (order.customerEmail) {
      try {
        const cdForEmail = order.cdekData ? (() => { try { return JSON.parse(order.cdekData as string); } catch { return null; } })() : null;
        const deliveryTypeForEmail = cdForEmail?.deliveryType || 'cdek';
        const deliveryAddressForEmail = deliveryTypeForEmail === 'pickup'
          ? (order.address || '').replace(/^Самовывоз:\s*/i, '')
          : (cdForEmail?.pointAddress || '');
        const emailHtml = getPreorderPaidEmailHtml({
          id: order.id,
          customerName: order.customerName,
          total: order.total,
          items,
          deliveryType: deliveryTypeForEmail,
          deliveryAddress: deliveryAddressForEmail,
        });
        await sendEmail({
          to: order.customerEmail,
          subject: `Предзаказ #${order.id} оформлен — BOOOMERANGS`,
          html: emailHtml,
        });
        logInfo(`${logPrefix} Preorder email sent to ${order.customerEmail}`);
      } catch (emailErr: any) {
        logError(`${logPrefix} Failed to send preorder email:`, emailErr.message);
      }
    }
  }

  app.post("/api/webhooks/yookassa", async (req, res) => {
    logInfo("[YooKassa Webhook] Received webhook:", JSON.stringify(req.body?.event), "payment:", req.body?.object?.id);
    // Anti-spoof (30.04.2026): полагаемся ТОЛЬКО на req.ip (последний хоп XFF после trust proxy=1).
    // Сырой XFF (req.headers['x-forwarded-for'].split(',')[0]) позволял злоумышленнику
    // прислать «webhook от имени ЮKassa» прямо на публичный URL контейнера, подменив XFF
    // на 185.71.76.0 — и обойти allowlist в paymentService.verifyYooKassaWebhook.
    // req.ip = адрес, который реально поставил Yandex Cloud Gateway, его подделать нельзя.
    const ip = req.ip || req.socket.remoteAddress || "";
    logInfo(`[YooKassa Webhook] IP: ${ip}, raw XFF: ${req.headers['x-forwarded-for'] || 'none'}`);
    if (!paymentService.verifyYooKassaWebhook(req.body, ip)) {
      logWarn("[YooKassa Webhook] Verification failed", { ip, body: req.body });
      return res.status(400).send("Verification failed");
    }

    const { event, object } = req.body;
    if (event === "payment.succeeded") {
      const paymentId = object.id;
      const orderId = object.metadata?.order_id;
      const metadataType = object.metadata?.type;
      const metadataGiftCardId = object.metadata?.giftCardId;
      const metadataGiftCardIds = object.metadata?.giftCardIds;
      logInfo(`[YooKassa Webhook] Payment succeeded: ${paymentId}, Order: ${orderId}, type: ${metadataType}, giftCardId: ${metadataGiftCardId}, giftCardIds: ${metadataGiftCardIds}`);

      // Подтверждение через API ЮKassa: не верим телу webhook на слово —
      // реальный запрос к ЮKassa должен подтвердить, что платёж действительно succeeded.
      try {
        const confirmedStatus = await paymentService.getPaymentStatus(paymentId, "yookassa");
        if (!confirmedStatus || confirmedStatus.status !== "succeeded" || !confirmedStatus.paid) {
          logWarn(`[YooKassa Webhook] API confirmation failed for payment ${paymentId}:`, confirmedStatus);
          return res.status(400).send("Payment not confirmed");
        }
        logInfo(`[YooKassa Webhook] API confirmed: payment ${paymentId} is succeeded+paid`);
      } catch (confirmErr: any) {
        logError(`[YooKassa Webhook] API confirmation error for payment ${paymentId}:`, confirmErr?.message);
        return res.status(400).send("Payment confirmation error");
      }
      
      if (orderId) {
        const isGiftCard = orderId.startsWith("GIFT-") || orderId.startsWith("BATCH-") || metadataType === "gift_card" || !!metadataGiftCardId || !!metadataGiftCardIds;
        if (isGiftCard) {
          const giftCardIdsToActivate: number[] = [];
          if (metadataGiftCardIds) {
            giftCardIdsToActivate.push(...metadataGiftCardIds.split(',').map(Number).filter((n: number) => !isNaN(n)));
          } else if (metadataGiftCardId) {
            giftCardIdsToActivate.push(Number(metadataGiftCardId));
          } else if (orderId.startsWith("GIFT-")) {
            giftCardIdsToActivate.push(parseInt(orderId.replace("GIFT-", "")));
          } else if (orderId.startsWith("BATCH-")) {
            const parts = orderId.split("-");
            const batchFirstId = Number(parts[1]);
            const batchQty = Number(parts[2]) || 1;
            if (!isNaN(batchFirstId)) {
              giftCardIdsToActivate.push(batchFirstId);
              const allCards = await storage.getGiftCards();
              const batchCards = allCards.filter(c => c.paymentId === paymentId || c.id === batchFirstId);
              for (const bc of batchCards) {
                if (!giftCardIdsToActivate.includes(bc.id)) giftCardIdsToActivate.push(bc.id);
              }
            }
          } else {
            const numId = Number(orderId);
            if (!isNaN(numId)) giftCardIdsToActivate.push(numId);
          }

          // Активируем ТОЛЬКО карты в статусе "pending": повторная доставка вебхука
          // по тому же платежу не должна ни активировать карту, ни уведомлять владельца второй раз.
          const activatedCards = [];
          for (const cardId of giftCardIdsToActivate) {
            const card = await storage.getGiftCardById(cardId);
            if (!card) {
              logError(`[YooKassa Webhook] Gift card ${cardId} not found`);
              continue;
            }
            if (card.status !== "pending") {
              logInfo(`[YooKassa Webhook] Gift card ${cardId} already ${card.status} — activation skipped`);
              continue;
            }
            await storage.updateGiftCard(cardId, { status: "active" });
            logInfo(`[YooKassa Webhook] Gift card ${cardId} activated`);
            activatedCards.push({ ...card, status: "active" });
          }

          logInfo(`[YooKassa Webhook] Activated ${activatedCards.length} of ${giftCardIdsToActivate.length} gift cards: ${giftCardIdsToActivate.join(', ')}`);

          if (activatedCards.length > 0) {
            const firstCard = activatedCards[0];
            if (firstCard.purchaserEmail) {
              try {
                if (activatedCards.length === 1) {
                  const purchaserHtml = getGiftCardPaidEmailHtml(
                    firstCard.purchaserName || 'Покупатель',
                    firstCard.code,
                    firstCard.amount,
                    firstCard.recipientName,
                    firstCard.recipientEmail,
                    firstCard.message,
                    (firstCard as any).cardColor || 'black'
                  );
                  await sendEmail({
                    to: firstCard.purchaserEmail,
                    subject: `Подарочная карта BOOOMERANGS на ${(firstCard.amount / 100).toLocaleString('ru-RU')} ₽ оплачена`,
                    html: purchaserHtml
                  });
                } else {
                  const cardsHtml = activatedCards.map(c => 
                    `<li>Код: <strong>${c.code}</strong> — ${(c.amount / 100).toLocaleString('ru-RU')} ₽</li>`
                  ).join('');
                  const totalAmount = activatedCards.reduce((s, c) => s + c.amount, 0);
                  const batchHtml = `<h2>Ваши подарочные карты BOOOMERANGS оплачены!</h2>
                    <p>Вы приобрели ${activatedCards.length} подарочных карт на общую сумму ${(totalAmount / 100).toLocaleString('ru-RU')} ₽:</p>
                    <ul>${cardsHtml}</ul>
                    <p>Используйте коды при оформлении заказа на сайте booomerangs.ru</p>`;
                  await sendEmail({
                    to: firstCard.purchaserEmail,
                    subject: `Подарочные карты BOOOMERANGS (${activatedCards.length} шт.) оплачены`,
                    html: batchHtml
                  });
                }
                logInfo(`[YooKassa Webhook] Email sent to purchaser: ${firstCard.purchaserEmail}`);

                for (const card of activatedCards) {
                  if (card.recipientEmail && card.recipientEmail !== card.purchaserEmail) {
                    try {
                      const recipientHtml = getGiftCardReceivedEmailHtml(
                        card.recipientName || 'Друг',
                        card.purchaserName || 'Друг',
                        card.code,
                        card.amount,
                        card.message,
                        (card as any).cardColor || 'black'
                      );
                      await sendEmail({
                        to: card.recipientEmail,
                        subject: `Вам подарили подарочную карту BOOOMERANGS на ${(card.amount / 100).toLocaleString('ru-RU')} ₽!`,
                        html: recipientHtml
                      });
                      logInfo(`[YooKassa Webhook] Email sent to recipient: ${card.recipientEmail}`);
                    } catch (recipientErr: any) {
                      logError(`[YooKassa Webhook] Failed to send recipient email for card ${card.code}:`, recipientErr.message);
                      notifyError('Email подарочная карта (YooKassa)', `Сертификат ${card.code} — не удалось отправить получателю`, `${card.recipientEmail} | ${recipientErr.message}`);
                    }
                  }
                }
              } catch (emailErr: any) {
                logError(`[YooKassa Webhook] Failed to send gift card email:`, emailErr.message);
                notifyError('Email подарочная карта (YooKassa)', 'Не удалось отправить письмо с подарочной картой', emailErr.message);
              }
            }

            // Уведомление владельцу в VK о продаже сертификата (Telegram не дублируем).
            vkNotifyGiftCardSale({
              cards: activatedCards.map((c: any) => ({ code: c.code, amount: c.amount })),
              purchaserName: firstCard.purchaserName,
              purchaserEmail: firstCard.purchaserEmail,
              recipientName: firstCard.recipientName,
              recipientEmail: firstCard.recipientEmail,
              personalMessage: firstCard.message,
              paymentMethod: firstCard.paymentMethod,
              paymentId: String(paymentId || ''),
            });
          }
        } else if (orderId.startsWith("PREORDER-MULTI-")) {
          const multiOrderId = Number(orderId.replace("PREORDER-MULTI-", ""));
          if (!isNaN(multiOrderId)) {
            await storage.updateOrderStatus(multiOrderId, "paid");
            await storage.updateOrderPreorderFields(multiOrderId, { depositPaid: true, remainingAmount: 0 });
            const multiOrder = await storage.getOrder(multiOrderId);
            if (multiOrder) {
              const multiItems = typeof multiOrder.items === 'string' ? JSON.parse(multiOrder.items) : (Array.isArray(multiOrder.items) ? multiOrder.items : []);
              const uniqueProductIds = [...new Set(multiItems.map((i: any) => i.productId).filter(Boolean))];
              for (const pid of uniqueProductIds) {
                await storage.incrementPreorderCurrent(pid as number);
              }
              logInfo(`[YooKassa Webhook] Multi-preorder paid: order ${multiOrderId}, products: [${uniqueProductIds.join(', ')}]`);
              const multiProductNames = [...new Set(multiItems.map((i: any) => i.productName).filter(Boolean))].join(", ");
              const multiCdekDeliveryInfo = (() => {
                try {
                  const cd = multiOrder.cdekData ? JSON.parse(multiOrder.cdekData as string) : null;
                  if (!cd) return multiOrder.address || "—";
                  if (cd.deliveryType === "pickup") return "Самовывоз";
                  if (cd.pointAddress) return `СДЭК: ${cd.pointAddress}`;
                  if (cd.deliveryType === "cdek") return "СДЭК";
                  return multiOrder.address || "—";
                } catch { return multiOrder.address || "—"; }
              })();
              const notifData = {
                orderId: multiOrderId,
                productName: multiProductNames || "Предзаказ (несколько товаров)",
                customerName: multiOrder.customerName,
                customerEmail: multiOrder.customerEmail,
                depositAmount: multiOrder.total,
                totalAmount: multiOrder.total,
                items: multiItems.map((i: any) => ({ name: i.productName, size: i.size, color: i.color, quantity: i.quantity || 1 })),
                shippingDate: null,
                paymentMethod: "ЮКасса",
                deliveryInfo: multiCdekDeliveryInfo,
              };
              notifyPreorderDeposit(notifData);
              vkNotifyPreorderDeposit(notifData);
              if (multiOrder.customerEmail) {
                try {
                  const cdForEmail = multiOrder.cdekData ? (() => { try { return JSON.parse(multiOrder.cdekData as string); } catch { return null; } })() : null;
                  const deliveryTypeForEmail = cdForEmail?.deliveryType || 'cdek';
                  const deliveryAddressForEmail = deliveryTypeForEmail === 'pickup'
                    ? (multiOrder.address || '').replace(/^Самовывоз:\s*/i, '')
                    : (cdForEmail?.pointAddress || '');
                  const emailHtml = getPreorderPaidEmailHtml({
                    id: multiOrder.id,
                    customerName: multiOrder.customerName,
                    total: multiOrder.total,
                    items: multiItems,
                    deliveryType: deliveryTypeForEmail,
                    deliveryAddress: deliveryAddressForEmail,
                  });
                  await sendEmail({
                    to: multiOrder.customerEmail,
                    subject: `Предзаказ #${multiOrder.id} оформлен — BOOOMERANGS`,
                    html: emailHtml,
                  });
                  logInfo(`[YooKassa Webhook] Multi-preorder email sent to ${multiOrder.customerEmail}`);
                } catch (emailErr: any) {
                  logError(`[YooKassa Webhook] Failed to send multi-preorder email:`, emailErr.message);
                }
              }
            }
          }
        } else if (orderId.startsWith("PREORDER-REMAINING-")) {
          const remainingOrderId = Number(orderId.replace("PREORDER-REMAINING-", ""));
          if (!isNaN(remainingOrderId)) {
            await storage.updateOrderPreorderFields(remainingOrderId, { remainingAmount: 0 });
            logInfo(`[YooKassa Webhook] Preorder remaining paid: order ${remainingOrderId}, paymentId=${paymentId}`);
          }
        } else if (orderId.startsWith("PREORDER-") && !orderId.startsWith("PREORDER-REMAINING-")) {
          const preorderOrderId = Number(orderId.replace("PREORDER-", ""));
          if (!isNaN(preorderOrderId)) {
            logInfo(`[YooKassa Webhook] Preorder deposit paid: ${preorderOrderId}, paymentId=${paymentId}`);
            await settlePreorderDepositPaid(preorderOrderId, "ЮКасса", "[YooKassa Webhook]");
          }
        } else if (orderId.startsWith("ADDON-")) {
          const addonOrderId = Number(orderId.replace("ADDON-", ""));
          if (!isNaN(addonOrderId)) {
            logInfo(`[YooKassa Webhook] Addon payment succeeded for order ${addonOrderId}, paymentId=${paymentId}`);
            await processAddonOrderPaid(addonOrderId, paymentId, "yookassa", "[YooKassa Webhook]");
            // If a CDEK waybill was already created for this order, recreate it with the updated items list
            const addonOrderForCdek = await storage.getOrder(addonOrderId);
            if (addonOrderForCdek?.cdekData) {
              try {
                const cdekInfo = JSON.parse(addonOrderForCdek.cdekData as string);
                if (cdekInfo?.orderUuid) {
                  logInfo(`[YooKassa Webhook] Addon order ${addonOrderId} has existing CDEK waybill, recreating with updated items`);
                  recreateCdekWaybillForOrder(addonOrderId).catch(err =>
                    logError(`[YooKassa Webhook] CDEK recreate after addon failed for order ${addonOrderId}:`, err.message)
                  );
                }
              } catch {}
            }
          }
        } else {
          const numericId = Number(orderId);
          if (!isNaN(numericId)) {
            try {
              const order = await storage.getOrder(numericId);
              if (order && order.status !== "paid") {
                await storage.updateOrderStatus(numericId, "paid");
                await storage.updateOrderPaymentId(numericId, paymentId);
                logInfo(`[YooKassa Webhook] Order ${numericId} marked as paid`);
                if (order.sessionId) {
                  storage.clearCart(order.sessionId).catch(err =>
                    logError(`[YooKassa Webhook] clearCart failed for order ${numericId}:`, err?.message)
                  );
                }
                updateCoPurchaseIndex(order.items);

                try {
                  const itemsForStock = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
                  await decrementStockForOrderItems(Array.isArray(itemsForStock) ? itemsForStock : []);
                } catch (stockErr: any) {
                  logError(`[YooKassa Webhook] Stock decrement error for order ${numericId}:`, stockErr.message);
                }

                // Start hold-period for partner commission once payment succeeded.
                // Status STAYS "pending" — admin must manually press "Подтвердить" after hold expires.
                // Fire-and-forget — must not block webhook response. Idempotent: only sets hold_until
                // if not already set, so 1C delivered-sync won't reset the hold timer.
                storage.getCommissionsByOrderId(numericId).then(async commissions => {
                  const holdDays = await getGlobalPartnerHoldDaysCached();
                  const holdUntil = new Date(Date.now() + holdDays * 24 * 60 * 60 * 1000);
                  for (const commission of commissions) {
                    if (commission.status === 'pending' && !commission.holdUntil) {
                      await storage.setCommissionHoldUntil(commission.id, holdUntil);
                      logInfo(`[YooKassa Webhook] Partner commission hold started: order=${numericId} commission=${commission.id} holdDays=${holdDays} holdUntil=${holdUntil.toISOString()}`);
                    }
                  }
                }).catch(err => logError(`[YooKassa Webhook] Commission hold-start failed for order ${numericId}:`, err?.message));

                storage.getOrderBitrixDealId(numericId).then(dealId => {
                  if (!dealId) return;
                  syncOrderStatusToBitrix(numericId, 'paid', dealId).catch(err =>
                    logError(`[YooKassa Webhook] Bitrix sync failed for order ${numericId}:`, err?.message || err)
                  );
                }).catch(err =>
                  logError(`[YooKassa Webhook] getOrderBitrixDealId failed for order ${numericId}:`, err?.message || err)
                );

                if (order.userId && !order.isWholesale) {
                  try {
                    const lr = await storage.accrueOrderLoyalty(order.id);
                    if (lr.accrued) logInfo(`[YooKassa Webhook] User ${order.userId} loyalty updated: +${order.total / 100} RUB, discount: ${lr.discount}%`);
                  } catch (loyaltyErr) {
                    logError(`[YooKassa Webhook] Error updating loyalty for order ${order.id}:`, loyaltyErr);
                  }
                }

                if (order.customerEmail) {
                  try {
                    const orderItems = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
                    const emailHtml = getOrderPaidEmailHtml({
                      id: order.id,
                      customerName: order.customerName,
                      total: order.total,
                      items: Array.isArray(orderItems) ? orderItems : [],
                      address: order.address,
                    });
                    await sendEmail({
                      to: order.customerEmail,
                      subject: `Заказ #${order.id} оплачен — BOOOMERANGS`,
                      html: emailHtml,
                    });
                    logInfo(`[YooKassa Webhook] Order confirmation email sent to ${order.customerEmail}`);
                  } catch (emailErr: any) {
                    logError(`[YooKassa Webhook] Failed to send order email:`, emailErr.message);
                    notifyError('Email (YooKassa)', `Заказ #${order.id} — не удалось отправить письмо покупателю`, `${order.customerEmail} | ${emailErr.message}`);
                  }
                }
                
                if (order.customerEmail) {
                  const _ooItems = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
                  schedulePostPurchaseEmail(numericId, order.customerEmail, order.customerName || '', Array.isArray(_ooItems) ? _ooItems : [])
                    .catch(err => logError(`[YooKassa Webhook] PPEmail schedule failed for order ${numericId}:`, err?.message));
                }

                createCdekWaybillForOrder(numericId).catch(err => 
                  logError(`[YooKassa Webhook] CDEK waybill error for order ${numericId}:`, err.message)
                );

                // Если доставка Ozon — создаём заказ в Ozon Delivery API.
                // Новый контур имеет приоритет; старый Seller-контур остаётся
                // fallback-ом только когда новый публичный флаг выключен.
                if (
                  order.deliveryService === "ozon" &&
                  (isNewOzonDeliveryOrder(order) ||
                    (await isOzonDeliveryApiPublicEnabled()))
                ) {
                  handleNewOzonDeliveryForPaidOrder(
                    order,
                    "YooKassa Webhook",
                  ).catch((err) =>
                    logError(
                      `[YooKassa Webhook] Ozon Delivery API error for order ${numericId}:`,
                      err?.message,
                    ),
                  );
                } else if (order.deliveryService === "ozon" && ozonDeliveryService.isEnabled()) {
                  const _ozDeliveryItems = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
                  let _ozPvzId: string | undefined;
                  try { _ozPvzId = order.cdekData ? JSON.parse(order.cdekData as string)?.ozonPvzId || undefined : undefined; } catch {}
                  ozonDeliveryService.createOrder({
                    externalOrderId: String(order.id),
                    customerPhone: order.customerPhone || "",
                    customerName: order.customerName || "",
                    amount: order.total,
                    pvzId: _ozPvzId,
                    items: (Array.isArray(_ozDeliveryItems) ? _ozDeliveryItems : []).map((item: any) => ({
                      offerId: item.article || item.sku || String(item.productId),
                      quantity: item.quantity || 1,
                      price: item.price || 0,
                      name: item.productName || item.name || "",
                    })),
                  }).then(result => {
                    if (result.success && result.ozonOrderId) {
                      logInfo(`[YooKassa Webhook] Ozon Delivery order created: ${result.ozonOrderId} for order ${numericId}`);
                      // Сохраняем ozonOrderId в addon_data заказа
                      const _ykExisting = (() => { try { return JSON.parse(order.addonData || '{}'); } catch { return {}; } })();
                      storage.updateOrderAddonData(numericId, JSON.stringify({ ..._ykExisting, ozonOrderId: result.ozonOrderId }))
                        .catch(e => logError(`[YooKassa Webhook] Failed to save ozonOrderId for order ${numericId}:`, e?.message));
                    } else {
                      logError(`[YooKassa Webhook] Ozon Delivery order creation failed for order ${numericId}:`, result.error);
                      notifyError('Ozon Доставка', `Заказ #${numericId} — не удалось создать доставку Ozon`, result.error || "");
                      // Сохраняем факт ошибки в YDB — иначе при сбое Ozon API заказ теряется навсегда.
                      // Менеджер может потом повторить через Admin → /api/admin/ozon-delivery/retry-order.
                      const _ykFailExisting = (() => { try { return JSON.parse(order.addonData || '{}'); } catch { return {}; } })();
                      storage.updateOrderAddonData(numericId, JSON.stringify({
                        ..._ykFailExisting,
                        ozonCreateFailed: true,
                        ozonCreateError: result.error || "unknown",
                        ozonCreateFailedAt: new Date().toISOString(),
                      })).catch(e => logError(`[YooKassa Webhook] Failed to save ozonCreateFailed for order ${numericId}:`, e?.message));
                    }
                  }).catch(err => logError(`[YooKassa Webhook] Ozon Delivery error for order ${numericId}:`, err.message));
                }

                const orderItemsParsed = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
                const itemsForNotify = await enrichItemsWithProductColor(Array.isArray(orderItemsParsed) ? orderItemsParsed : []);
                notifyNewOrder({
                  orderId: order.id,
                  customerName: order.customerName,
                  customerEmail: order.customerEmail,
                  customerPhone: order.customerPhone,
                  address: order.address || '',
                  total: order.total,
                  items: itemsForNotify,
                  paymentMethod: 'yookassa',
                  isWholesale: order.isWholesale || false,
                  promoCode: order.promoCode || undefined,
                  deliveryService: order.deliveryService || undefined,
                });
                vkNotifyNewOrder({
                  orderId: order.id,
                  customerName: order.customerName,
                  customerEmail: order.customerEmail,
                  customerPhone: order.customerPhone,
                  address: order.address || '',
                  total: order.total,
                  items: itemsForNotify,
                  paymentMethod: 'yookassa',
                  isWholesale: order.isWholesale || false,
                  promoCode: order.promoCode || undefined,
                  deliveryService: order.deliveryService || undefined,
                });
              }
            } catch (err: any) {
              logError(`[YooKassa Webhook] Error processing order ${numericId}:`, err.message);
            }
          }
        }
      }
    }

    if (event === "payment.canceled") {
      const paymentId = object.id;
      const orderId = object.metadata?.order_id;
      const cancelMetadataType = object.metadata?.type;
      const cancelMetadataGiftCardIds = object.metadata?.giftCardIds;
      const cancelMetadataGiftCardId = object.metadata?.giftCardId;
      logInfo(`[YooKassa Webhook] Payment canceled: ${paymentId}, Order: ${orderId}, type: ${cancelMetadataType}`);
      
      if (orderId) {
        const isCancelGiftCard = orderId.startsWith("GIFT-") || orderId.startsWith("BATCH-") || cancelMetadataType === "gift_card" || !!cancelMetadataGiftCardId || !!cancelMetadataGiftCardIds;
        if (isCancelGiftCard) {
          const cancelCardIds: number[] = [];
          if (cancelMetadataGiftCardIds) {
            cancelCardIds.push(...cancelMetadataGiftCardIds.split(',').map(Number).filter((n: number) => !isNaN(n)));
          } else if (cancelMetadataGiftCardId) {
            cancelCardIds.push(Number(cancelMetadataGiftCardId));
          } else if (orderId.startsWith("GIFT-")) {
            const cid = parseInt(orderId.replace("GIFT-", ""));
            if (!isNaN(cid)) cancelCardIds.push(cid);
          } else if (orderId.startsWith("BATCH-")) {
            const parts = orderId.split("-");
            const batchFirstId = Number(parts[1]);
            if (!isNaN(batchFirstId)) {
              cancelCardIds.push(batchFirstId);
              const allCards = await storage.getGiftCards();
              const batchCards = allCards.filter((c: any) => c.paymentId === paymentId || c.id === batchFirstId);
              for (const bc of batchCards) {
                if (!cancelCardIds.includes(bc.id)) cancelCardIds.push(bc.id);
              }
            }
          } else {
            const cid = Number(orderId);
            if (!isNaN(cid)) cancelCardIds.push(cid);
          }
          for (const cardId of cancelCardIds) {
            await storage.deleteGiftCard(cardId);
            logInfo(`[YooKassa Webhook] Deleted draft gift card ${cardId} after payment cancellation`);
          }
        } else if (orderId.startsWith("PREORDER-REMAINING-")) {
          logInfo(`[YooKassa Webhook] Preorder remaining payment canceled for ${orderId}, keeping order`);
        } else if (orderId.startsWith("PREORDER-MULTI-")) {
          logInfo(`[YooKassa Webhook] Preorder (multi) payment canceled for ${orderId}, keeping order`);
        } else if (orderId.startsWith("PREORDER-")) {
          logInfo(`[YooKassa Webhook] Preorder payment canceled for ${orderId}, keeping order`);
        } else if (orderId.startsWith("ADDON-")) {
          logInfo(`[YooKassa Webhook] Addon payment canceled for ${orderId}, no action needed`);
        } else {
          const numericId = Number(orderId);
          if (!isNaN(numericId)) {
            const order = await storage.getOrder(numericId);
            if (order && order.status === "awaiting_payment") {
              await storage.deleteOrder(numericId);
              logInfo(`[YooKassa Webhook] Deleted draft order ${numericId} after payment cancellation`);
            }
          }
        }
      }
    }

    res.status(200).send("OK");
  });

  app.post("/api/webhooks/tbank", async (req, res) => {
    logInfo("[T-Bank Webhook] Received:", JSON.stringify(req.body));
    
    if (!paymentService.verifyTBankWebhook(req.body)) {
      logWarn("[T-Bank Webhook] Verification failed", req.body);
      return res.status(400).send("Verification failed");
    }

    const { Status, PaymentId, OrderId, Success } = req.body;
    if (Success && Status === "CONFIRMED") {
      logInfo(`[T-Bank Webhook] Payment CONFIRMED: ${PaymentId}, Order: ${OrderId}`);

      // The webhook is already authenticated by T-Bank's signed Token.
      // Do not make order settlement depend on a second outbound GetState call:
      // a transient network/TLS failure there previously turned a real CONFIRMED
      // payment into HTTP 400 and left the order in awaiting_payment.
      logInfo(`[T-Bank Webhook] Signed CONFIRMED accepted; settling order without blocking on GetState`);
      
      if (OrderId) {
        if (OrderId.startsWith("GIFT-")) {
          // Single gift card payment
          const cardId = parseInt(OrderId.replace("GIFT-", ""));
          const giftCardToActivate = await storage.getGiftCardById(cardId);
          if (giftCardToActivate && giftCardToActivate.status === "pending") {
            await storage.updateGiftCard(cardId, { status: "active" });
            logInfo(`[T-Bank Webhook] Gift card ${cardId} activated`);
            vkNotifyGiftCardSale({
              cards: [{ code: giftCardToActivate.code, amount: giftCardToActivate.amount }],
              purchaserName: giftCardToActivate.purchaserName,
              purchaserEmail: giftCardToActivate.purchaserEmail,
              recipientName: giftCardToActivate.recipientName,
              recipientEmail: giftCardToActivate.recipientEmail,
              personalMessage: giftCardToActivate.message,
              paymentMethod: giftCardToActivate.paymentMethod || "tbank",
              paymentId: String(PaymentId),
            });
          } else {
            logInfo(`[T-Bank Webhook] Gift card ${cardId} not pending — activation skipped`);
          }
        } else if (OrderId.startsWith("BATCH-")) {
          // Batch gift cards payment - find cards by paymentId
          const paymentIdStr = String(PaymentId);
          logInfo(`[T-Bank Webhook] Looking for gift cards with paymentId: ${paymentIdStr}`);
          
          const allCards = await storage.getGiftCards();
          logInfo(`[T-Bank Webhook] Total cards in DB: ${allCards.length}`);
          
          // Log pending cards with their paymentIds
          const pendingCards = allCards.filter((c: any) => c.status === "pending");
          logInfo(`[T-Bank Webhook] Pending cards: ${pendingCards.map((c: any) => `${c.code}:${c.paymentId}`).join(', ')}`);
          
          const batchCards = allCards.filter((c: any) => 
            c.paymentId === paymentIdStr && c.status === "pending"
          );
          logInfo(`[T-Bank Webhook] Matched cards: ${batchCards.length}`);
          
          for (const card of batchCards) {
            await storage.updateGiftCard(card.id, { status: "active" });
            logInfo(`[T-Bank Webhook] Gift card ${card.id} (${card.code}) activated`);
          }
          logInfo(`[T-Bank Webhook] Activated ${batchCards.length} gift cards for payment ${PaymentId}`);

          // batchCards уже отфильтрованы по status === "pending" — повтор вебхука не уведомит дважды
          if (batchCards.length > 0) {
            vkNotifyGiftCardSale({
              cards: batchCards.map((c: any) => ({ code: c.code, amount: c.amount })),
              purchaserName: batchCards[0].purchaserName,
              purchaserEmail: batchCards[0].purchaserEmail,
              recipientName: batchCards[0].recipientName,
              recipientEmail: batchCards[0].recipientEmail,
              personalMessage: batchCards[0].message,
              paymentMethod: batchCards[0].paymentMethod || "tbank",
              paymentId: String(PaymentId),
            });
          }
          
          // Send email to purchaser with all cards
          if (batchCards.length > 0 && batchCards[0].purchaserEmail) {
            const firstCard = batchCards[0];
            const totalAmount = batchCards.reduce((sum: number, c: any) => sum + c.amount, 0);
            const allCodes = batchCards.map((c: any) => c.code).join(', ');
            
            try {
              // Create custom HTML for batch purchase
              const batchHtml = `
                <!DOCTYPE html>
                <html>
                <head>
                  <meta charset="utf-8">
                  <style>
                    body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
                    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
                    .logo { font-size: 24px; font-weight: bold; color: #1C1C1C; }
                    .logo span { color: #E53935; }
                    .card { background: linear-gradient(135deg, #1C1C1C 0%, #333 100%); color: #fff; padding: 20px; border-radius: 12px; margin: 10px 0; text-align: center; }
                    .card-code { font-size: 20px; font-weight: bold; letter-spacing: 2px; color: #E53935; }
                    .card-amount { font-size: 18px; margin: 5px 0; }
                    .info { background: #f5f5f5; padding: 15px; border-radius: 8px; margin: 15px 0; }
                    .footer { margin-top: 40px; font-size: 12px; color: #666; }
                  </style>
                </head>
                <body>
                  <div class="container">
                    <div class="logo">BMG<span>BRAND</span></div>
                    <h2>Подарочные карты оплачены!</h2>
                    <p>Привет, ${firstCard.purchaserName || 'Покупатель'}!</p>
                    <p>Ваши подарочные карты (${batchCards.length} шт.) успешно оплачены и активированы.</p>
                    
                    ${batchCards.map((c: any) => `
                      <div class="card">
                        <div class="card-code">${c.code}</div>
                        <div class="card-amount">${(c.amount / 100).toLocaleString('ru-RU')} ₽</div>
                      </div>
                    `).join('')}
                    
                    <div class="info">
                      <p><strong>Общая сумма:</strong> ${(totalAmount / 100).toLocaleString('ru-RU')} ₽</p>
                      <p><strong>Как использовать:</strong> Введите код карты при оформлении заказа на сайте booomerangs.ru</p>
                    </div>
                    
                    <div class="footer">
                      <p>&copy; ${new Date().getFullYear()} BOOOMERANGS. Все права защищены.</p>
                    </div>
                  </div>
                </body>
                </html>
              `;
              
              await sendEmail({
                to: firstCard.purchaserEmail,
                subject: `Подарочные карты BOOOMERANGS (${batchCards.length} шт.) на ${(totalAmount / 100).toLocaleString('ru-RU')} ₽ оплачены`,
                html: batchHtml
              });
              logInfo(`[T-Bank Webhook] Batch email sent to: ${firstCard.purchaserEmail}`);

              for (const card of batchCards) {
                if (card.recipientEmail && card.recipientEmail !== card.purchaserEmail) {
                  try {
                    const recipientHtml = getGiftCardReceivedEmailHtml(
                      card.recipientName || 'Друг',
                      card.purchaserName || 'Друг',
                      card.code,
                      card.amount,
                      card.message
                    );
                    await sendEmail({
                      to: card.recipientEmail,
                      subject: `Вам подарили подарочную карту BOOOMERANGS на ${(card.amount / 100).toLocaleString('ru-RU')} ₽!`,
                      html: recipientHtml
                    });
                    logInfo(`[T-Bank Webhook] Batch recipient email sent to: ${card.recipientEmail}`);
                  } catch (recipientErr: any) {
                    logError(`[T-Bank Webhook] Failed to send batch recipient email to ${card.recipientEmail}:`, recipientErr.message);
                    notifyError('Email подарочная карта (T-Bank)', `Не удалось отправить получателю`, `${card.recipientEmail} | ${recipientErr.message}`);
                  }
                }
              }
            } catch (emailErr: any) {
              logError(`[T-Bank Webhook] Failed to send batch email:`, emailErr.message);
              notifyError('Email подарочная карта (T-Bank)', 'Не удалось отправить письмо с подарочной картой', emailErr.message);
            }
          }
        } else if (OrderId.startsWith("PREORDER-MULTI-")) {
          const multiOrderId = Number(OrderId.replace("PREORDER-MULTI-", ""));
          if (!isNaN(multiOrderId)) {
            await storage.updateOrderStatus(multiOrderId, "paid");
            await storage.updateOrderPreorderFields(multiOrderId, { depositPaid: true, remainingAmount: 0 });
            const multiOrder = await storage.getOrder(multiOrderId);
            if (multiOrder) {
              const multiItems = typeof multiOrder.items === 'string' ? JSON.parse(multiOrder.items) : (Array.isArray(multiOrder.items) ? multiOrder.items : []);
              const uniqueProductIds = [...new Set(multiItems.map((i: any) => i.productId).filter(Boolean))];
              for (const pid of uniqueProductIds) {
                await storage.incrementPreorderCurrent(pid as number);
              }
              logInfo(`[T-Bank Webhook] Multi-preorder paid: order ${multiOrderId}, products: [${uniqueProductIds.join(', ')}]`);
              const multiProductNames = [...new Set(multiItems.map((i: any) => i.productName).filter(Boolean))].join(", ");
              const tbankCdekDeliveryInfo = (() => {
                try {
                  const cd = multiOrder.cdekData ? JSON.parse(multiOrder.cdekData as string) : null;
                  if (!cd) return multiOrder.address || "—";
                  if (cd.deliveryType === "pickup") return "Самовывоз";
                  if (cd.pointAddress) return `СДЭК: ${cd.pointAddress}`;
                  if (cd.deliveryType === "cdek") return "СДЭК";
                  return multiOrder.address || "—";
                } catch { return multiOrder.address || "—"; }
              })();
              const notifData = {
                orderId: multiOrderId,
                productName: multiProductNames || "Предзаказ (несколько товаров)",
                customerName: multiOrder.customerName,
                customerEmail: multiOrder.customerEmail,
                depositAmount: multiOrder.total,
                totalAmount: multiOrder.total,
                items: multiItems.map((i: any) => ({ name: i.productName, size: i.size, color: i.color, quantity: i.quantity || 1 })),
                shippingDate: null,
                paymentMethod: "Т-Банк",
                deliveryInfo: tbankCdekDeliveryInfo,
              };
              notifyPreorderDeposit(notifData);
              vkNotifyPreorderDeposit(notifData);
              if (multiOrder.customerEmail) {
                try {
                  const cdForEmail = multiOrder.cdekData ? (() => { try { return JSON.parse(multiOrder.cdekData as string); } catch { return null; } })() : null;
                  const deliveryTypeForEmail = cdForEmail?.deliveryType || 'cdek';
                  const deliveryAddressForEmail = deliveryTypeForEmail === 'pickup'
                    ? (multiOrder.address || '').replace(/^Самовывоз:\s*/i, '')
                    : (cdForEmail?.pointAddress || '');
                  const emailHtml = getPreorderPaidEmailHtml({
                    id: multiOrder.id,
                    customerName: multiOrder.customerName,
                    total: multiOrder.total,
                    items: multiItems,
                    deliveryType: deliveryTypeForEmail,
                    deliveryAddress: deliveryAddressForEmail,
                  });
                  await sendEmail({
                    to: multiOrder.customerEmail,
                    subject: `Предзаказ #${multiOrder.id} оформлен — BOOOMERANGS`,
                    html: emailHtml,
                  });
                  logInfo(`[T-Bank Webhook] Multi-preorder email sent to ${multiOrder.customerEmail}`);
                } catch (emailErr: any) {
                  logError(`[T-Bank Webhook] Failed to send multi-preorder email:`, emailErr.message);
                }
              }
            }
          }
        } else if (OrderId.startsWith("PREORDER-REMAINING-")) {
          const remainingOrderId = Number(OrderId.replace("PREORDER-REMAINING-", ""));
          if (!isNaN(remainingOrderId)) {
            await storage.updateOrderPreorderFields(remainingOrderId, { remainingAmount: 0 });
            logInfo(`[T-Bank Webhook] Preorder remaining paid: order ${remainingOrderId}, paymentId=${PaymentId}`);
          }
        } else if (OrderId.startsWith("PREORDER-") && !OrderId.startsWith("PREORDER-REMAINING-")) {
          const preorderOrderId = Number(OrderId.replace("PREORDER-", ""));
          if (!isNaN(preorderOrderId)) {
            logInfo(`[T-Bank Webhook] Preorder deposit paid: ${preorderOrderId}, paymentId=${PaymentId}`);
            await settlePreorderDepositPaid(preorderOrderId, "Т-Банк", "[T-Bank Webhook]");
          }
        } else if (OrderId.startsWith("ADDON-")) {
          const addonOrderId = Number(OrderId.replace("ADDON-", ""));
          if (!isNaN(addonOrderId)) {
            logInfo(`[T-Bank Webhook] Addon payment succeeded for order ${addonOrderId}, paymentId=${PaymentId}`);
            await processAddonOrderPaid(addonOrderId, String(PaymentId), "tbank", "[T-Bank Webhook]");
            // If a CDEK waybill was already created for this order, recreate it with the updated items list
            const addonOrderForCdek = await storage.getOrder(addonOrderId);
            if (addonOrderForCdek?.cdekData) {
              try {
                const cdekInfo = JSON.parse(addonOrderForCdek.cdekData as string);
                if (cdekInfo?.orderUuid) {
                  logInfo(`[T-Bank Webhook] Addon order ${addonOrderId} has existing CDEK waybill, recreating with updated items`);
                  recreateCdekWaybillForOrder(addonOrderId).catch(err =>
                    logError(`[T-Bank Webhook] CDEK recreate after addon failed for order ${addonOrderId}:`, err.message)
                  );
                }
              } catch {}
            }
          }
        } else {
          // Could be either a single gift card or a regular order
          const numericId = Number(OrderId);
          if (!isNaN(numericId)) {
            // First check if this is a gift card payment
            const giftCard = await storage.getGiftCardById(numericId);
            if (giftCard && giftCard.status === "pending") {
              // It's a gift card!
              await storage.updateGiftCard(numericId, { 
                status: "active", 
                paymentId: String(PaymentId) 
              });
              logInfo(`[T-Bank Webhook] Gift card ${numericId} (${giftCard.code}) activated`);
              
              // Send email to purchaser
              if (giftCard.purchaserEmail) {
                try {
                  const purchaserHtml = getGiftCardPaidEmailHtml(
                    giftCard.purchaserName || 'Покупатель',
                    giftCard.code,
                    giftCard.amount,
                    giftCard.recipientName,
                    giftCard.recipientEmail,
                    giftCard.message,
                    (giftCard as any).cardColor || 'black'
                  );
                  await sendEmail({
                    to: giftCard.purchaserEmail,
                    subject: `Подарочная карта BOOOMERANGS на ${(giftCard.amount / 100).toLocaleString('ru-RU')} ₽ оплачена`,
                    html: purchaserHtml
                  });
                  logInfo(`[T-Bank Webhook] Email sent to purchaser: ${giftCard.purchaserEmail}`);
                  
                  // If there's a recipient, send them an email too
                  if (giftCard.recipientEmail && giftCard.recipientEmail !== giftCard.purchaserEmail) {
                    const recipientHtml = getGiftCardReceivedEmailHtml(
                      giftCard.recipientName || 'Друг',
                      giftCard.purchaserName || 'Друг',
                      giftCard.code,
                      giftCard.amount,
                      giftCard.message,
                      (giftCard as any).cardColor || 'black'
                    );
                    await sendEmail({
                      to: giftCard.recipientEmail,
                      subject: `Вам подарили подарочную карту BOOOMERANGS на ${(giftCard.amount / 100).toLocaleString('ru-RU')} ₽!`,
                      html: recipientHtml
                    });
                    logInfo(`[T-Bank Webhook] Email sent to recipient: ${giftCard.recipientEmail}`);
                  }
                } catch (emailErr: any) {
                  logError(`[T-Bank Webhook] Failed to send gift card email:`, emailErr.message);
                }
              }

              // Карта была pending → оплата только что подтверждена: уведомляем владельца в VK
              vkNotifyGiftCardSale({
                cards: [{ code: giftCard.code, amount: giftCard.amount }],
                purchaserName: giftCard.purchaserName,
                purchaserEmail: giftCard.purchaserEmail,
                recipientName: giftCard.recipientName,
                recipientEmail: giftCard.recipientEmail,
                personalMessage: giftCard.message,
                paymentMethod: giftCard.paymentMethod || "tbank",
                paymentId: String(PaymentId),
              });
            } else {
              const incomingPaymentId = String(PaymentId);
              const orderBeforePayment = await storage.getOrder(numericId);
              if (!orderBeforePayment) {
                logError(`[T-Bank Webhook] Paid callback references missing order ${numericId}`);
                notifyError("T-Bank: заказ не найден", `Оплата ${incomingPaymentId} получена, но заказ ${numericId} не найден в YDB`, "");
                return res.status(500).send("Order not found");
              }
              if (orderBeforePayment.status === "paid") {
                logInfo(`[T-Bank Webhook] Order ${numericId} is already paid; skipping duplicate callback side effects`);
                return res.status(200).send("OK");
              }
              if (orderBeforePayment.paymentId && String(orderBeforePayment.paymentId) !== incomingPaymentId) {
                logError(`[T-Bank Webhook] Payment ID mismatch for order ${numericId}: stored=${orderBeforePayment.paymentId}, incoming=${incomingPaymentId}`);
                notifyError("T-Bank: mismatch платежа", `Заказ ${numericId} получил другой PaymentId`, `stored=${orderBeforePayment.paymentId}, incoming=${incomingPaymentId}`);
                return res.status(400).send("Payment mismatch");
              }
              const webhookAmount = Number(req.body.Amount);
              if (Number.isFinite(webhookAmount) && webhookAmount > 0 && webhookAmount !== orderBeforePayment.total) {
                logError(`[T-Bank Webhook] Amount mismatch for order ${numericId}: order=${orderBeforePayment.total}, webhook=${webhookAmount}`);
                notifyError("T-Bank: mismatch суммы", `Заказ ${numericId} получил другую сумму`, `order=${orderBeforePayment.total}, webhook=${webhookAmount}`);
                return res.status(400).send("Amount mismatch");
              }
              if (tbankProcessingOrders.has(numericId)) {
                logInfo(`[T-Bank Webhook] Order ${numericId} is already being processed; acknowledging duplicate callback`);
                return res.status(200).send("OK");
              }
              tbankProcessingOrders.add(numericId);

              try {
                await storage.markOrderPaid(numericId, incomingPaymentId);
                logInfo(`[T-Bank Webhook] Order ${numericId} marked as paid`);
                storage.getOrder(numericId).then((o: any) => {
                  if (o) updateCoPurchaseIndex(o.items);
                }).catch(() => {});

                // Start hold-period for partner commission once payment succeeded.
                // Status STAYS "pending" — admin must manually press "Подтвердить" after hold expires.
                storage.getCommissionsByOrderId(numericId).then(async commissions => {
                  const holdDays = await getGlobalPartnerHoldDaysCached();
                  const holdUntil = new Date(Date.now() + holdDays * 24 * 60 * 60 * 1000);
                  for (const commission of commissions) {
                    if (commission.status === 'pending' && !commission.holdUntil) {
                      await storage.setCommissionHoldUntil(commission.id, holdUntil);
                      logInfo(`[T-Bank Webhook] Partner commission hold started: order=${numericId} commission=${commission.id} holdDays=${holdDays} holdUntil=${holdUntil.toISOString()}`);
                    }
                  }
                }).catch(err => logError(`[T-Bank Webhook] Commission hold-start failed for order ${numericId}:`, err?.message));

                storage.getOrderBitrixDealId(numericId).then(dealId => {
                  if (!dealId) return;
                  syncOrderStatusToBitrix(numericId, 'paid', dealId).catch(err =>
                    logError(`[T-Bank Webhook] Bitrix sync failed for order ${numericId}:`, err?.message || err)
                  );
                }).catch(err =>
                  logError(`[T-Bank Webhook] getOrderBitrixDealId failed for order ${numericId}:`, err?.message || err)
                );

                const order = await storage.getOrder(numericId);

                if (order?.sessionId) {
                  storage.clearCart(order.sessionId).catch(err =>
                    logError(`[T-Bank Webhook] clearCart failed for order ${numericId}:`, err?.message)
                  );
                }

                try {
                  const itemsForStock = order && (typeof order.items === 'string' ? JSON.parse(order.items) : order.items);
                  await decrementStockForOrderItems(Array.isArray(itemsForStock) ? itemsForStock : []);
                } catch (stockErr: any) {
                  logError(`[T-Bank Webhook] Stock decrement error for order ${numericId}:`, stockErr.message);
                }
                logInfo(`[T-Bank Webhook] Order ${numericId} details: userId=${order?.userId}, isWholesale=${order?.isWholesale}, email=${order?.customerEmail}`);
                if (order && order.userId && !order.isWholesale) {
                  try {
                    const lr = await storage.accrueOrderLoyalty(order.id);
                    if (lr.accrued) logInfo(`[T-Bank Webhook] User ${order.userId} loyalty updated: +${order.total / 100} RUB, discount: ${lr.discount}%`);
                  } catch (loyaltyErr) {
                    logError(`[T-Bank Webhook] Error updating loyalty for order ${order.id}:`, loyaltyErr);
                  }
                } else if (order && !order.userId) {
                  logInfo(`[T-Bank Webhook] Order ${numericId} has no userId, skipping loyalty update`);
                }
                
                if (order && order.customerEmail) {
                  try {
                    const orderItems = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
                    const emailHtml = getOrderPaidEmailHtml({
                      id: order.id,
                      customerName: order.customerName,
                      total: order.total,
                      items: Array.isArray(orderItems) ? orderItems : [],
                      address: order.address,
                    });
                    await sendEmail({
                      to: order.customerEmail,
                      subject: `Заказ #${order.id} оплачен — BOOOMERANGS`,
                      html: emailHtml,
                    });
                    logInfo(`[T-Bank Webhook] Order confirmation email sent to ${order.customerEmail}`);
                  } catch (emailErr: any) {
                    logError(`[T-Bank Webhook] Failed to send order email:`, emailErr.message);
                    notifyError('Email (T-Bank)', `Заказ #${order.id} — не удалось отправить письмо покупателю`, `${order.customerEmail} | ${emailErr.message}`);
                  }
                }
                
                if (order && order.customerEmail) {
                  const _tbItems = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
                  schedulePostPurchaseEmail(numericId, order.customerEmail, order.customerName || '', Array.isArray(_tbItems) ? _tbItems : [])
                    .catch(err => logError(`[T-Bank Webhook] PPEmail schedule failed for order ${numericId}:`, err?.message));
                }

                createCdekWaybillForOrder(numericId).catch(err => 
                  logError(`[T-Bank Webhook] CDEK waybill error for order ${numericId}:`, err.message)
                );

                // Если доставка Ozon — создаём заказ в Ozon Delivery API.
                // Новый контур имеет приоритет; старый Seller-контур остаётся
                // fallback-ом только когда новый публичный флаг выключен.
                if (
                  order &&
                  order.deliveryService === "ozon" &&
                  (isNewOzonDeliveryOrder(order) ||
                    (await isOzonDeliveryApiPublicEnabled()))
                ) {
                  handleNewOzonDeliveryForPaidOrder(
                    order,
                    "T-Bank Webhook",
                  ).catch((err) =>
                    logError(
                      `[T-Bank Webhook] Ozon Delivery API error for order ${numericId}:`,
                      err?.message,
                    ),
                  );
                } else if (order && order.deliveryService === "ozon" && ozonDeliveryService.isEnabled()) {
                  const _tbOzItems = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
                  let _tbOzPvzId: string | undefined;
                  try { _tbOzPvzId = order.cdekData ? JSON.parse(order.cdekData as string)?.ozonPvzId || undefined : undefined; } catch {}
                  ozonDeliveryService.createOrder({
                    externalOrderId: String(order.id),
                    customerPhone: order.customerPhone || "",
                    customerName: order.customerName || "",
                    amount: order.total,
                    pvzId: _tbOzPvzId,
                    items: (Array.isArray(_tbOzItems) ? _tbOzItems : []).map((item: any) => ({
                      offerId: item.article || item.sku || String(item.productId),
                      quantity: item.quantity || 1,
                      price: item.price || 0,
                      name: item.productName || item.name || "",
                    })),
                  }).then(result => {
                    if (result.success && result.ozonOrderId) {
                      logInfo(`[T-Bank Webhook] Ozon Delivery order created: ${result.ozonOrderId} for order ${numericId}`);
                      // Сохраняем ozonOrderId в addon_data заказа
                      const _tbExisting = (() => { try { return JSON.parse(order.addonData || '{}'); } catch { return {}; } })();
                      storage.updateOrderAddonData(numericId, JSON.stringify({ ..._tbExisting, ozonOrderId: result.ozonOrderId }))
                        .catch(e => logError(`[T-Bank Webhook] Failed to save ozonOrderId for order ${numericId}:`, e?.message));
                    } else {
                      logError(`[T-Bank Webhook] Ozon Delivery order creation failed for order ${numericId}:`, result.error);
                      notifyError('Ozon Доставка', `Заказ #${numericId} — не удалось создать доставку Ozon`, result.error || "");
                      // Сохраняем факт ошибки в YDB — иначе при сбое Ozon API заказ теряется навсегда.
                      // Менеджер может потом повторить через Admin → /api/admin/ozon-delivery/retry-order.
                      const _tbFailExisting = (() => { try { return JSON.parse(order.addonData || '{}'); } catch { return {}; } })();
                      storage.updateOrderAddonData(numericId, JSON.stringify({
                        ..._tbFailExisting,
                        ozonCreateFailed: true,
                        ozonCreateError: result.error || "unknown",
                        ozonCreateFailedAt: new Date().toISOString(),
                      })).catch(e => logError(`[T-Bank Webhook] Failed to save ozonCreateFailed for order ${numericId}:`, e?.message));
                    }
                  }).catch(err => logError(`[T-Bank Webhook] Ozon Delivery error for order ${numericId}:`, err.message));
                }

                if (order) {
                  const orderItemsParsed = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
                  const itemsForNotify = await enrichItemsWithProductColor(Array.isArray(orderItemsParsed) ? orderItemsParsed : []);
                  notifyNewOrder({
                    orderId: order.id,
                    customerName: order.customerName,
                    customerEmail: order.customerEmail,
                    customerPhone: order.customerPhone,
                    address: order.address || '',
                    total: order.total,
                    items: itemsForNotify,
                    paymentMethod: 'tbank',
                    isWholesale: order.isWholesale || false,
                    promoCode: order.promoCode || undefined,
                    deliveryService: order.deliveryService || undefined,
                  });
                  vkNotifyNewOrder({
                    orderId: order.id,
                    customerName: order.customerName,
                    customerEmail: order.customerEmail,
                    customerPhone: order.customerPhone,
                    address: order.address || '',
                    total: order.total,
                    items: itemsForNotify,
                    paymentMethod: 'tbank',
                    isWholesale: order.isWholesale || false,
                    promoCode: order.promoCode || undefined,
                    deliveryService: order.deliveryService || undefined,
                  });
                }
              } catch (err: any) {
                logError(`[T-Bank Webhook] Error updating order ${numericId}:`, err.message);
                return res.status(500).send("Order processing failed");
              } finally {
                tbankProcessingOrders.delete(numericId);
              }
            }
          }
        }
      }
    }

    if (Status === "REJECTED" || Status === "CANCELED" || Status === "DEADLINE_EXPIRED" || Status === "AUTH_FAIL") {
      logInfo(`[T-Bank Webhook] Payment failed (${Status}): ${PaymentId}, Order: ${OrderId}`);
      
      if (OrderId) {
        if (OrderId.startsWith("GIFT-")) {
          const cardId = parseInt(OrderId.replace("GIFT-", ""));
          if (!isNaN(cardId)) {
            await storage.deleteGiftCard(cardId);
            logInfo(`[T-Bank Webhook] Deleted draft gift card ${cardId} after payment failure`);
          }
        } else if (OrderId.startsWith("BATCH-")) {
          const paymentIdStr = String(PaymentId);
          const allCards = await storage.getGiftCards();
          const pendingCards = allCards.filter((c: any) => c.paymentId === paymentIdStr && c.status === "pending");
          for (const card of pendingCards) {
            await storage.deleteGiftCard(card.id);
          }
          logInfo(`[T-Bank Webhook] Deleted ${pendingCards.length} draft gift cards after payment failure`);
        } else if (OrderId.startsWith("PREORDER-REMAINING-")) {
          logInfo(`[T-Bank Webhook] Preorder remaining payment failed for ${OrderId}, keeping order`);
        } else if (OrderId.startsWith("PREORDER-")) {
          logInfo(`[T-Bank Webhook] Preorder payment failed for ${OrderId}, keeping order`);
        } else {
          const numericId = Number(OrderId);
          if (!isNaN(numericId)) {
            const giftCard = await storage.getGiftCardById(numericId);
            if (giftCard && giftCard.status === "pending") {
              await storage.deleteGiftCard(numericId);
              logInfo(`[T-Bank Webhook] Deleted draft gift card ${numericId} after payment failure`);
            } else {
              const order = await storage.getOrder(numericId);
              if (order && order.status === "awaiting_payment") {
                await storage.deleteOrder(numericId);
                logInfo(`[T-Bank Webhook] Deleted draft order ${numericId} after payment failure`);
              }
            }
          }
        }
      }
    }

    res.status(200).send("OK");
  });

  // Get available payment methods
  app.get("/api/payment-methods", async (_req, res) => {
    const methods = [];
    const newOzonDeliveryEnabled = await isOzonDeliveryApiPublicEnabled();
    if (paymentService.isYooKassaEnabled()) {
      methods.push({ id: "yookassa", name: "ЮKassa", description: "Банковские карты, СБП" });
    }
    if (paymentService.isTBankEnabled()) {
      methods.push({ id: "tbank", name: "Т-Банк", description: "Оплата картой, Т-Pay" });
    }
    // Fallback for development if no keys are set
    if (methods.length === 0) {
      methods.push({ id: "yookassa", name: "ЮKassa", description: "Банковские карты, СБП" });
      methods.push({ id: "tbank", name: "Т-Банк", description: "Оплата картой, Т-Pay" });
    }
    res.json({
      methods,
      enabled: methods.length > 0,
      tbankTerminalKey: process.env.TBANK_TERMINAL_KEY || null,
      ozonDeliveryEnabled:
        ozonDeliveryService.isEnabled() || newOzonDeliveryEnabled,
    });
  });

  // Ozon Delivery admin + public (server/routes/ozon.ts)
  registerOzonRoutes(app, authMiddleware, requireAdminRole);

  // Apply auth middleware to all routes below
  app.use(authMiddleware);

  // ─── 1С: файлы приходят фрагментами ─────────────────────────────────────────
  // В ответе mode=init сайт сообщает 1С file_limit; файл больше лимита 1С шлёт
  // несколькими POST `mode=file&filename=...` — части без номера, строго по
  // порядку (протокол синхронный). Части копятся в Object Storage
  // (server/lib/one-c-file-parts.ts). Публикуем файл сразу, как только 1С перешла
  // к следующему файлу (или к mode=import): протокол синхронный, значит
  // предыдущий файл дослан целиком.
  /** Как часто (не чаще) обходим бакет целиком: ловит сборки чужих экземпляров. */
  const ONEC_FULL_SWEEP_MIN_MS = 60 * 1000;
  /** Свежую сборку (< этой паузы) обход не трогает: её может дописывать другой экземпляр. */
  const ONEC_SWEEP_MIN_IDLE_MS = 20 * 1000;
  const ONEC_XML_FRESH_MS = 15 * 60 * 1000;
  /** XML, принятые в этой сессии: mode=import предпочитает их телу запроса. */
  const recentlyPublishedOneCXml = new Map<string, number>();
  /** Файл, чьи фрагменты принимал этот экземпляр контейнера последним. */
  let lastOneCFileKey: string | null = null;
  let lastOneCFullSweepAt = 0;

  /**
   * Публикация полностью полученного файла 1С — прежняя логика приёма:
   * фото → Object Storage (с ретраями), XML → Object Storage + локально для парсера.
   */
  async function publishOneCFile(filename: string, fileBody: Buffer): Promise<{ ok: boolean; error?: string }> {
    const filenameStr = path.basename(filename);
    const isXml = /\.(xml)$/i.test(filenameStr);

    if (!fileBody || fileBody.length === 0) {
      logError(`[1C FILE] Empty body for ${filenameStr}`);
      return { ok: false, error: "Empty file body" };
    }

    if (/\.(jpg|jpeg|png|gif|webp)$/i.test(filenameStr) && process.env.YANDEX_STORAGE_BUCKET_NAME) {
      const ext = filenameStr.toLowerCase().split('.').pop() || 'jpg';
      const contentType = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : 'image/jpeg';
      // Ключ в бакете — ровно тот, что строит разбор XML (getImageUrl): полный
      // относительный путь 1С с заменой разделителей на «_». Через path.basename
      // папка import_files терялась бы (если 1С шлёт путь с «/»), и ссылка
      // товара не совпала бы с загруженным файлом.
      const finalFilename = String(filename).replace(/^[\/\\]+/, '').replace(/[\/\\]/g, '_');
      const MAX_RETRIES = 3;
      let lastError: any = null;

      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
          logInfo(`[1C IMAGE] Upload attempt ${attempt}/${MAX_RETRIES}: ${finalFilename}, size: ${fileBody.length}`);
          const s3Url = await uploadToYandexStorage(fileBody, finalFilename, contentType);
          if (s3Url) {
            existingFilesCache.add(`products/${finalFilename}`);
            logInfo(`[1C IMAGE] *** SUCCESS (attempt ${attempt}): ${filenameStr} -> ${s3Url} ***`);
            return { ok: true };
          }
          lastError = "uploadToYandexStorage returned null";
          logError(`[1C IMAGE] Attempt ${attempt} failed: returned null`);
        } catch (err: any) {
          lastError = err.message || err;
          logError(`[1C IMAGE] Attempt ${attempt} exception: ${lastError}`);
        }

        // Wait before retry (exponential backoff)
        if (attempt < MAX_RETRIES) {
          const delay = 1000 * attempt;
          logInfo(`[1C IMAGE] Waiting ${delay}ms before retry...`);
          await new Promise(r => setTimeout(r, delay));
        }
      }

      logError(`[1C IMAGE] *** FAILED after ${MAX_RETRIES} attempts: ${filenameStr}, error: ${lastError} ***`);
      return { ok: false, error: "Upload failed after retries: " + lastError };
    }

    // XML (или фото без бакета): сохраняем в Object Storage и локально для парсера
    if (isXml && process.env.YANDEX_STORAGE_BUCKET_NAME) {
      try {
        logInfo(`[1C XML] *** UPLOADING TO S3: ${filenameStr}, size: ${fileBody.length} ***`);
        const s3Url = await uploadToYandexStorage(fileBody, filenameStr, 'application/xml');
        if (s3Url) {
          logInfo(`[1C XML] *** SUCCESS: ${filenameStr} -> ${s3Url} ***`);
        } else {
          logError(`[1C XML] ERROR: uploadToYandexStorage returned null for XML ${filenameStr}`);
        }
      } catch (err: any) {
        logError(`[1C XML] UPLOAD ERROR for ${filenameStr}:`, err.message || err);
      }
    } else {
      logInfo(`[1C XML] Skipping S3 upload: isXml=${isXml}, bucket=${!!process.env.YANDEX_STORAGE_BUCKET_NAME}`);
    }

    // Also save locally for immediate parsing (in case same container processes import)
    const uploadPath = path.resolve(process.cwd(), "1c_uploads", filenameStr);
    const dir = path.dirname(uploadPath);
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(uploadPath, fileBody);
      logInfo(`[1C] Saved file locally: ${filenameStr}`);
      if (isXml) recentlyPublishedOneCXml.set(filenameStr, Date.now());
      return { ok: true };
    } catch (err) {
      logError(`[1C] Failed to save file ${filenameStr}:`, err);
      return { ok: false, error: "Error saving file" };
    }
  }

  /** Публикация одной сборки: publishOneCFile + снятие сборки при успехе. */
  async function publishPendingOneCFile(file: PendingOneCFile): Promise<void> {
    logInfo(`[1C PARTS] Публикую ${oneCFileKey(file.type, file.filename)}: ${file.parts} фрагм., ${file.data.length} Б`);
    const result = await publishOneCFile(file.filename, file.data);
    if (result.ok) {
      await dropOneCAssembly(file.type, file.filename);
    } else {
      logError(`[1C PARTS] Не опубликован ${oneCFileKey(file.type, file.filename)}: ${result.error}`);
    }
  }

  /**
   * Опубликовать досланные файлы 1С (кроме файла, который принимается сейчас).
   * Быстрый путь без обхода бакета: фрагменты файла принимал этот экземпляр
   * контейнера последним, а 1С уже перешла к другому файлу или к mode=import —
   * значит файл дослан и публикуется сразу (в пределах своего типа обмена).
   * Полный обход бакета — редко: он ловит сборки, оставшиеся от других
   * экземпляров контейнера, и не трогает свежие сборки (их может дописывать
   * другой экземпляр). На границах обмена (init/import) обход форсируется.
   */
  async function flushPendingOneCFiles(exchangeType: string, currentKey?: string, forceFullSweep = false): Promise<void> {
    const previousKey = lastOneCFileKey;
    lastOneCFileKey = currentKey ?? null;

    const fast = fastPublishDecision(previousKey, currentKey, exchangeType);
    if (fast) {
      const pending = await collectOneCFile(fast.type, fast.filename);
      if (pending) await publishPendingOneCFile(pending);
    }

    const now = Date.now();
    if (!forceFullSweep && now - lastOneCFullSweepAt < ONEC_FULL_SWEEP_MIN_MS) return;
    lastOneCFullSweepAt = now;
    for (const file of await collectPendingOneCFiles(currentKey, ONEC_SWEEP_MIN_IDLE_MS)) {
      await publishPendingOneCFile(file);
    }
  }

  /** Целый XML этой сессии: локальная копия, иначе Object Storage. */
  async function readStoredOneCXml(filename: string): Promise<string | null> {
    const filenameStr = path.basename(filename);
    const uploadPath = path.resolve(process.cwd(), "1c_uploads", filenameStr);
    try {
      if (fs.existsSync(uploadPath)) return fs.readFileSync(uploadPath, "utf-8");
    } catch (err: any) {
      logWarn(`[1C] Не удалось прочитать ${uploadPath}:`, err.message || err);
    }
    if (process.env.YANDEX_STORAGE_BUCKET_NAME) {
      return await downloadFromYandexStorage(`products/${filenameStr}`);
    }
    return null;
  }

    // 1C CommerceML Exchange (Standard Protocol)
  app.all("/api/1c-exchange", express.raw({ type: '*/*', limit: '500mb' }), async (req, res, next) => {
    // Log ALL requests with full details
    const bodyLen = Buffer.isBuffer(req.body) ? req.body.length : (typeof req.body === 'string' ? req.body.length : 0);
    logInfo(`\n========== 1C REQUEST ==========`);
    logInfo(`[1C] ${req.method} ${req.url}`);
    logInfo(`[1C] Body size: ${bodyLen} bytes`);
    logInfo(`[1C] Content-Type: ${req.headers['content-type']}`);
    logInfo(`================================\n`);
    
    // Normalize query params
    const type = (req.query.type as string || "").toLowerCase();
    const mode = (req.query.mode as string || "").toLowerCase();
    const filename = req.query.filename as string;
    
    // Enhanced logging for file saving issue
    if (req.method === "POST" && mode === "file") {
      logInfo(`[1C DEBUG] Receiving file: ${filename}, type: ${type}, body-size: ${req.body?.length || 0}`);
    }

    if (!is1CSyncEnabled) {
      logInfo(`[1C] Sync disabled — rejecting request`);
      return res.status(403).send("failure\n1C sync is disabled");
    }

    // Склейка фрагментов 1С: публикуем досланные файлы (см. one-c-file-parts.ts).
    // Текущий файл-продолжение не трогаем. На границах обмена (init/import)
    // обходим бакет целиком: там оседают сборки от других экземпляров и хвосты.
    try {
      const currentFileKey =
        mode === "file" && filename ? oneCFileKey(type, String(filename)) : undefined;
      await flushPendingOneCFiles(type, currentFileKey, mode === "init" || mode === "import");
    } catch (flushErr: any) {
      logError("[1C PARTS] Ошибка публикации сборок:", flushErr?.message || flushErr);
    }

    if (req.method === "GET" && mode === "checkauth") {
      logInfo(`[1C DEBUG] Bypassing checkauth for type: ${type}. Headers: ${JSON.stringify(req.headers)}`);
      
      // 1C standard: success\nCookieName\nCookieValue
      const cookieName = "PHPSESSID";
      const cookieValue = "replit-session-id";
      
      // Use simple \n and NO extra quotes or anything. 
      // Some 1C versions are very sensitive to any extra characters including \r
      const response = "success\n" + cookieName + "\n" + cookieValue;
      
      logInfo(`[1C DEBUG] Sending checkauth response body: ${JSON.stringify(response)}`);
      
      // Ensure headers are exactly what 1C expects
      res.setHeader("Content-Type", "text/plain; charset=windows-1251");
      res.setHeader("Set-Cookie", `${cookieName}=${cookieValue}; Path=/; HttpOnly`);
      
      // Use end() with a buffer to ensure no extra encoding/formatting by Express for strings
      return res.end(Buffer.from(response, "binary"));
    }

    // Ensure session cookie for 1C (critical for sequence of requests)
    if (!req.headers.cookie) {
      logInfo("[1C DEBUG] No incoming cookie, setting PHPSESSID in response headers");
      res.setHeader("Set-Cookie", "PHPSESSID=replit-session-id; Path=/; HttpOnly");
    } else {
      logInfo(`[1C DEBUG] Incoming cookies: ${req.headers.cookie}`);
    }
    
    // Continue to specific handlers or handle simple GETs here
    if (req.method === "GET") {
      logInfo(`[1C DEBUG] GET request: type=${type}, mode=${mode}, filename=${filename}`);
      
      if (type === "catalog" && mode === "checkauth") {
        res.setHeader("Content-Type", "text/plain; charset=windows-1251");
        return res.end(Buffer.from("success\nPHPSESSID\nreplit-session-id", "binary"));
      }
      if (type === "catalog" && mode === "init") {
        logInfo("[1C] Catalog init received. Sending file limits.");
        await discardStaleOneCPartAssemblies();
        res.setHeader("Content-Type", "text/plain; charset=windows-1251");
        const initResponse = `zip=no\nfile_limit=${ONEC_FILE_PART_LIMIT}`;
        logInfo(`[1C DEBUG] Sending init response: ${initResponse}`);
        return res.end(Buffer.from(initResponse, "binary"));
      }
      if (type === "sale" && mode === "checkauth") {
        res.setHeader("Content-Type", "text/plain; charset=windows-1251");
        return res.end(Buffer.from("success\nPHPSESSID\nreplit-session-id", "binary"));
      }
      if (type === "sale" && mode === "init") {
        logInfo("[1C] Sale init received. Sending file limits.");
        await discardStaleOneCPartAssemblies();
        res.setHeader("Content-Type", "text/plain; charset=windows-1251");
        const initResponse = `zip=no\nfile_limit=${ONEC_FILE_PART_LIMIT}`;
        logInfo(`[1C DEBUG] Sending init response: ${initResponse}`);
        return res.end(Buffer.from(initResponse, "binary"));
      }
      if (type === "sale" && mode === "query") {
        try {
          const orders = await storage.getUnsyncedOrdersFor1C();
          logInfo(`[1C] Exporting ${orders.length} unsynced orders to 1C`);
          lastExportedOrderIds = orders.map(o => o.id);

          // Read global VAT settings (same as invoice PDF)
          let vatRate = 5;
          let vatMode: 'included' | 'on_top' = 'included';
          try {
            const vatSetting = await storage.getBonusSetting("invoice_vat_rate");
            if (vatSetting) {
              const parsed = parseFloat(vatSetting);
              if (!isNaN(parsed) && parsed >= 0 && parsed <= 100) vatRate = parsed;
            }
            const modeSetting = await storage.getBonusSetting("invoice_vat_mode");
            if (modeSetting === 'on_top' || modeSetting === 'included') vatMode = modeSetting;
          } catch (e) {
            logWarn("[1C] Could not read VAT settings, using defaults (5%, included):", e);
          }
          const vatRateNum = vatRate;

          const builder = new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: "@_" });
          
          const xmlObj = {
            "КоммерческаяИнформация": {
              "@_ВерсияСхемы": "2.05",
              "@_ДатаФормирования": new Date().toISOString(),
              "Документ": orders.map(order => {
                let orderDateObj: Date;
                try {
                  orderDateObj = order.createdAt ? new Date(order.createdAt) : new Date();
                  if (isNaN(orderDateObj.getTime())) orderDateObj = new Date();
                } catch {
                  orderDateObj = new Date();
                }
                const orderDate = orderDateObj.toISOString().split('T')[0];
                const orderTime = orderDateObj.toTimeString().split(' ')[0];

                const filteredItems = order.items.filter((item: any) => !item._discountDetails);
                const discountEntry = order.items.find((item: any) => item._discountDetails);
                const discountDetails = discountEntry?._discountDetails || {};
                let orderVatTotal = 0;

                const товары = filteredItems.map((item: any) => {
                  const itemPrice = item.price || 0;
                  const itemTotal = (itemPrice * item.quantity) / 100;
                  let vatAmount: number;
                  if (vatRateNum === 0) {
                    vatAmount = 0;
                  } else if (vatMode === 'on_top') {
                    vatAmount = Math.round(itemTotal * vatRateNum) / 100;
                  } else {
                    vatAmount = Math.round(itemTotal * vatRateNum / (100 + vatRateNum) * 100) / 100;
                  }
                  orderVatTotal += vatAmount;
                  const baseName = item.productName || item.name || "Товар";

                  const sizeVal = item.size ? String(item.size).trim() : "";
                  const isOneSize = !sizeVal || sizeVal.toLowerCase() === "one size" || sizeVal.toLowerCase() === "onesize";
                  const colorVal = item.color ? String(item.color).trim() : "";
                  const hasColor = colorVal && colorVal.toLowerCase() !== "default";

                  // В 1С отправляем только GUID характеристики, который выдала сама 1С.
                  // Сайтовый (придуманный сайтом) GUID ей неизвестен: она не может
                  // привязать характеристику и подставляет в это поле название товара.
                  // Позиции без известного GUID уходят так же, как и раньше — с
                  // наименованием и значением характеристики, но без <Ид>.
                  const rawCharGuid = item.sizeCharacteristicId || null;
                  const charGuid = isOneCCharacteristicGuid(rawCharGuid) ? rawCharGuid : null;
                  if (rawCharGuid && !charGuid) {
                    logInfo(`[1C] Игнорирую GUID характеристики, которого нет в 1С: ${baseName} (${sizeVal}) → ${rawCharGuid}`);
                  }

                  const characteristics: any[] = [];
                  if (!isOneSize) {
                    const sizeChar: any = { "Наименование": "Размер", "Значение": sizeVal };
                    if (charGuid) sizeChar["Ид"] = charGuid;
                    characteristics.push(sizeChar);
                  }
                  if (hasColor) {
                    characteristics.push({ "Наименование": "Цвет", "Значение": colorVal });
                  }

                  // Use full variant ID (productGuid#charGuid) when characteristic GUID is known
                  const itemExternalId = (charGuid && item.productExternalId && !item.productExternalId.includes('#'))
                    ? `${item.productExternalId}#${charGuid}`
                    : (item.productExternalId || item.productId?.toString() || "unknown");

                  const result: any = {
                    "Ид": itemExternalId,
                    "Артикул": item.sku || "",
                    "Наименование": baseName,
                    "БазоваяЕдиница": {
                      "@_Код": "796",
                      "@_НаименованиеПолное": "Штука",
                      "@_МеждународноеСокращение": "PCE",
                      "#text": "шт",
                    },
                    "ЦенаЗаЕдиницу": (itemPrice / 100).toFixed(2),
                    "Количество": item.quantity.toString(),
                    ...(order.isWholesale ? { "КоличествоВРезерве": item.quantity.toString() } : {}),
                    "Сумма": itemTotal.toFixed(2),
                    "СтавкиНалогов": {
                      "СтавкаНалога": {
                        "Наименование": "НДС",
                        "Ставка": vatRateNum.toString(),
                      }
                    },
                    "Налоги": {
                      "Налог": {
                        "Наименование": "НДС",
                        "УчтеноВСумме": vatMode === 'included' ? "true" : "false",
                        "Сумма": vatAmount.toFixed(2),
                        "Ставка": vatRateNum.toString(),
                      }
                    },
                    "ЗначенияРеквизитов": {
                      "ЗначениеРеквизита": [
                        { "Наименование": "ВидНоменклатуры", "Значение": "Товар" },
                        { "Наименование": "ТипНоменклатуры", "Значение": "Товар" },
                      ]
                    },
                  };

                  if (characteristics.length > 0) {
                    result["ХарактеристикиТовара"] = {
                      "ХарактеристикаТовара": characteristics.length === 1 ? characteristics[0] : characteristics,
                    };
                  }

                  return result;
                });

                const totalDiscount = (discountDetails.promoDiscountAmount || 0) + (discountDetails.loyaltyDiscountAmount || 0) + (discountDetails.giftCardAmount || 0);

                let statusText = "Новый";
                if (order.status === "paid" || order.status === "completed") statusText = "Оплачен";
                else if (order.status === "shipped") statusText = "Отгружен";
                else if (order.status === "ready_for_pickup") statusText = "Готов к выдаче";
                else if (order.status === "cancelled") statusText = "Отменён";
                else if (order.status === "pending") statusText = "В обработке";

                let paymentMethodText = "Онлайн-оплата";
                if (order.isWholesale) paymentMethodText = "Безналичный расчёт";

                let deliveryMethodText = "СДЭК";
                if (order.transportCompany === "yandex") deliveryMethodText = "Яндекс Доставка";
                else if (order.transportCompany === "cdek") deliveryMethodText = "СДЭК";
                else if (order.transportCompany === "self") deliveryMethodText = "Самовывоз";
                else if (order.transportCompany) deliveryMethodText = order.transportCompany;

                const docRekvizity: any[] = [
                  { "Наименование": "Статус заказа", "Значение": statusText },
                  { "Наименование": "Способ оплаты", "Значение": paymentMethodText },
                  { "Наименование": "Способ доставки", "Значение": deliveryMethodText },
                  { "Наименование": "Заказ оптовый", "Значение": order.isWholesale ? "true" : "false" },
                ];

                if (order.isPreorder) {
                  docRekvizity.push({ "Наименование": "Предзаказ", "Значение": "true" });
                }

                // ВАЖНО: номер счёта сайта в 1С НЕ передаётся (решение владельца, 29.09.2026).
                // Счёт нумерует и отправляет клиенту сам сайт; в 1С бухгалтер ведёт свой
                // номер счёта. Не добавлять сюда реквизит «Номер счёта» и не тянуть
                // invoice_number в выборки заказов для обмена с 1С.

                const doc: any = {
                  "Ид": order.id.toString(),
                  "Номер": order.orderNumber || `SITE-${order.id}`,
                  "Дата": orderDate,
                  "Время": orderTime,
                  "ХозОперация": "Заказ товара",
                  "Роль": "Продавец",
                  "Валюта": "RUB",
                  "Курс": "1",
                  "Сумма": (order.total / 100).toFixed(2),
                  "Контрагенты": {
                    "Контрагент": {
                      "Ид": order.userId ? `user_${order.userId}` : `email_${(order.customerEmail || '').toLowerCase().trim()}`,
                      "Наименование": order.customerName,
                      "Роль": "Покупатель",
                      "ПолноеНаименование": order.customerName,
                      "Адрес": { "Представление": order.address },
                      "Контакты": {
                        "Контакт": [
                          { "Тип": "ТелефонРабочий", "Значение": order.customerPhone || "" },
                          { "Тип": "Почта", "Значение": order.customerEmail || "" }
                        ]
                      }
                    }
                  },
                  "Товары": { "Товар": товары },
                  "ЗначенияРеквизитов": {
                    "ЗначениеРеквизита": docRekvizity,
                  }
                };

                if (totalDiscount > 0) {
                  const скидки: any[] = [];
                  if (discountDetails.promoDiscountAmount > 0) {
                    скидки.push({
                      "Наименование": `Промокод ${discountDetails.promoCode || ''}`.trim(),
                      "Сумма": (discountDetails.promoDiscountAmount / 100).toFixed(2),
                      "УчтеноВСумме": "true",
                    });
                  }
                  if (discountDetails.loyaltyDiscountAmount > 0) {
                    скидки.push({
                      "Наименование": `Скидка лояльности ${discountDetails.loyaltyPercent || 0}%`,
                      "Сумма": (discountDetails.loyaltyDiscountAmount / 100).toFixed(2),
                      "УчтеноВСумме": "true",
                    });
                  }
                  if (discountDetails.giftCardAmount > 0) {
                    скидки.push({
                      "Наименование": `Подарочная карта ${discountDetails.giftCardCode || ''}`.trim(),
                      "Сумма": (discountDetails.giftCardAmount / 100).toFixed(2),
                      "УчтеноВСумме": "true",
                    });
                  }
                  if (скидки.length > 0) {
                    doc["Скидки"] = {
                      "Скидка": скидки.length === 1 ? скидки[0] : скидки,
                    };
                  }
                }

                return doc;
              })
            }
          };
          
          const xmlData = builder.build(xmlObj);
          res.set("Content-Type", "application/xml");
          return res.send(xmlData);
        } catch (e) {
          logError("[1C] Order export error:", e);
          return res.status(500).send("failure");
        }
      }
      if (type === "sale" && mode === "success") {
        if (lastExportedOrderIds.length > 0) {
          logInfo(`[1C] Marking ${lastExportedOrderIds.length} orders as synced to 1C`);
          try {
            await storage.markOrdersSyncedTo1C(lastExportedOrderIds);
            logInfo(`[1C] Successfully marked orders as synced: [${lastExportedOrderIds.join(', ')}]`);
          } catch (err) {
            logError(`[1C] Error marking orders as synced:`, err);
          }
          lastExportedOrderIds = [];
        }
        return res.send("success");
      }
      if (type === "catalog" && mode === "import") {
        const filenameStr = path.basename(filename as string);
        const uploadPath = path.resolve(process.cwd(), "1c_uploads", filenameStr);
        logInfo(`[1C] GET Import command received. Filename: ${filenameStr}. Reading from: ${uploadPath}`);
        
        // Ensure 1c_uploads directory exists
        const uploadDir = path.resolve(process.cwd(), "1c_uploads");
        if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

        // In cloud environment, the file might be in Object Storage instead of local disk
        let xmlData: string | null = null;
        
        if (fs.existsSync(uploadPath)) {
          xmlData = fs.readFileSync(uploadPath, "utf-8");
        } else if (process.env.YANDEX_STORAGE_BUCKET_NAME) {
          logInfo(`[1C] File not found locally, checking Object Storage for products/${filename}`);
          xmlData = await downloadFromYandexStorage(`products/${filename}`);
        }

        if (xmlData) {
          // Load existing files from Object Storage before parsing XML
          await loadExistingFilesFromStorage(true);
          
          const xmlParserOptions = {
            ignoreAttributes: false,
            attributeNamePrefix: "@_",
            allowBooleanAttributes: true,
            parseAttributeValue: true,
            trimValues: true,
            // Optimization for large files - but NOT for Картинка (we need array)
            stopNodes: ["*.Описание"],
            // Always treat these tags as arrays
            isArray: (name: string) => {
              return name === "Картинка" || name === "Товар" || name === "Предложение" || 
                     name === "ЗначениеРеквизита" || name === "ЗначенияСвойства" || name === "ХарактеристикаТовара";
            }
          };
          const parser = new XMLParser(xmlParserOptions);
          
          try {
            const result = parser.parse(xmlData);
            logInfo(`[1C] Processing XML data for ${filename}`);
            
            // Handle Products
            const catalog = result?.["КоммерческаяИнформация"]?.["Каталог"];
            if (catalog?.["Товары"]?.["Товар"]) {
              const items = catalog["Товары"]["Товар"];
              const productsArray = Array.isArray(items) ? items : [items];
              logInfo(`[1C IMPORT] ========== STARTING IMPORT ==========`);
              logInfo(`[1C IMPORT] Total products in XML: ${productsArray.length}`);
              
              let processedCount = 0;
              let createdCount = 0;
              let updatedCount = 0;
              let errorCount = 0;
              const newProducts1c: Array<{ name: string; sku: string; slug: string }> = [];
              
              const { generateUniqueSlug } = await import("./slugify");
              const allProducts = await storage.getProducts();
              const existingSlugs: string[] = allProducts
                .map((p: any) => p.slug)
                .filter(Boolean);
              const productsByExtId = new Map<string, any>();
              const { normalizeProductName } = await import("./slugify");
              const cachedByNormName = new Map<string, any>();
              for (const p of allProducts) {
                if ((p as any).externalId) productsByExtId.set((p as any).externalId, p);
                const n = normalizeProductName((p as any).name);
                if (n.length >= 6) {
                  const cur = cachedByNormName.get(n);
                  if (!cur || ((cur as any).isHidden && !(p as any).isHidden)) cachedByNormName.set(n, p);
                }
              }
              
              for (const item of productsArray) {
                processedCount++;
                const externalId = item["Ид"];
                const name = item["Наименование"];
                
                // When using stopNodes, the value might be in different format
                const description = typeof item["Описание"] === 'string' ? item["Описание"] : (item["Описание"]?.["#text"] || "");
                const sku = item["Артикул"] || "";
                
                // Extract sizes and colors
                let sizes: string[] = [];
                let colors: string[] = [];
                const propsData = item["ЗначенияРеквизитов"]?.["ЗначениеРеквизита"];
                if (propsData) {
                   const props = Array.isArray(propsData) ? propsData : [propsData];
                   for (const prop of props) {
                     if (prop["Наименование"] === "Размер") sizes.push(prop["Значение"]);
                     if (prop["Наименование"] === "Цвет") colors.push(prop["Значение"]);
                   }
                }

                const imgData = item["Картинка"];
                // Parse ALL images from 1C (usually 3-4 per product)
                let allImages: string[] = [];
                const fallbackUrl = "/attached_assets/generated_images/oversized_black_t-shirt_streetwear.png";
                
                const extractPath = (img: any): string | null => {
                  if (typeof img === 'string' && img.trim()) return img.trim();
                  if (img && typeof img === 'object' && img["#text"]) return img["#text"];
                  return null;
                };
                
                // Track all paths from XML for logging
                const xmlImagePaths: string[] = [];
                const missingImages: string[] = [];
                
                if (Array.isArray(imgData)) {
                  for (const img of imgData) {
                    const path = extractPath(img);
                    if (path) {
                      xmlImagePaths.push(path);
                      const url = getImageUrl(path, existingFilesCache);
                      if (url && url !== fallbackUrl) {
                        allImages.push(url);
                      } else {
                        missingImages.push(path);
                      }
                    }
                  }
                } else {
                  const path = extractPath(imgData);
                  if (path) {
                    xmlImagePaths.push(path);
                    const url = getImageUrl(path, existingFilesCache);
                    if (url && url !== fallbackUrl) {
                      allImages.push(url);
                    } else {
                      missingImages.push(path);
                    }
                  }
                }
                
                // Detailed logging
                logInfo(`[1C IMPORT] Product: ${name}, SKU: ${sku}`);
                logInfo(`[1C IMPORT]   - XML paths: ${xmlImagePaths.length}, Found in S3: ${allImages.length}, Missing: ${missingImages.length}`);
                if (missingImages.length > 0) {
                  logInfo(`[1C IMPORT]   - MISSING FILES (1C did not upload): ${missingImages.join(', ')}`);
                }
                const imageUrl = allImages.length > 0 ? allImages[0] : fallbackUrl;
                const thumbnailUrl = await generate1cThumbUrl(imageUrl) || imageUrl;
                const images = allImages.length > 0 ? allImages : [fallbackUrl];
                
                // Extract 1C group hierarchy for auto-subcategory creation
                let importGroup1c = "";
                let importGroupHierarchy: GroupHierarchy | null = null;
                const importGroupId = extractGroupId(item["Группы"]);
                if (importGroupId) {
                  const groupId = importGroupId;
                  const xmlGroups = result?.["КоммерческаяИнформация"]?.["Каталог"]?.["Группы"]?.["Группа"];
                  if (xmlGroups) {
                    const xmlGroupsArray = Array.isArray(xmlGroups) ? xmlGroups : [xmlGroups];
                    const findGroupWithPath = (arr: any[], id: string, parentName?: string): { name: string; hierarchy: GroupHierarchy } | null => {
                      for (const g of arr) {
                        const gName = g["Наименование"] || "";
                        const rootName = parentName || gName;
                        if (g["Ид"] === id) {
                          return { name: gName, hierarchy: { rootGroup: rootName, subGroup: parentName ? gName : null } };
                        }
                        if (g["Группы"]?.["Группа"]) {
                          const nested = Array.isArray(g["Группы"]["Группа"]) ? g["Группы"]["Группа"] : [g["Группы"]["Группа"]];
                          const found = findGroupWithPath(nested, id, rootName);
                          if (found) return found;
                        }
                      }
                      return null;
                    };
                    const groupResult = findGroupWithPath(xmlGroupsArray, groupId);
                    if (groupResult) {
                      importGroup1c = groupResult.name;
                      importGroupHierarchy = groupResult.hierarchy;
                    }
                  }
                }
                
                let category: string;
                let subcategory: string | null;
                
                if (importGroupHierarchy && isIgnoredRootGroup(importGroupHierarchy.rootGroup)) {
                  logInfo(`[1C IMPORT] SKIP product "${name}" — root group "${importGroupHierarchy.rootGroup}" is ignored`);
                  processedCount++;
                  continue;
                }
                
                if (importGroupHierarchy && isAllowedRootGroup(importGroupHierarchy.rootGroup)) {
                  const mapped = mapGroupHierarchyToCategory(importGroupHierarchy);
                  if (mapped) {
                    if (mapped.category === "socks") {
                      const sockResult = mapProductCategory(sku, name, importGroup1c);
                      category = sockResult.category;
                      subcategory = sockResult.subcategory;
                    } else {
                      category = mapped.category;
                      subcategory = mapped.subcategory;
                    }
                    if (subcategory) {
                      await autoAddSubcategory(category, subcategory, storage);
                    }
                  } else {
                    const fallback = mapProductCategory(sku, name, importGroup1c);
                    category = fallback.category;
                    subcategory = fallback.subcategory;
                  }
                } else {
                  const fallback = mapProductCategory(sku, name, importGroup1c);
                  category = fallback.category;
                  subcategory = fallback.subcategory;
                }
                
                if (importGroupHierarchy) {
                  logInfo(`[1C IMPORT] Product "${name}" 1C group: "${importGroup1c}" (root: "${importGroupHierarchy.rootGroup}", sub: "${importGroupHierarchy.subGroup || 'N/A'}") -> ${category}/${subcategory}`);
                }
                
                const onSale = isOnSale(name, 0);
                
                const existing = productsByExtId.get(externalId);
                const hasRealNewImages = allImages.length > 0 && !allImages.every(img => img.includes(fallbackUrl));
                
                // Extract color and sizes from product name
                const { extractColorFromName, extractSizesFromName } = await import("./categoryMapper");
                const extractedColor = extractColorFromName(name);
                const extractedSizes = extractSizesFromName(name);
                
                // Use extracted sizes if XML didn't provide them
                const finalSizes = sanitizeSizes(sizes.length > 0 ? sizes : extractedSizes);
                
                try {
                  if (!existing) {
                    const normName = normalizeProductName(name);
                    const existingByName = normName.length >= 6 ? cachedByNormName.get(normName) : null;
                    if (existingByName) {
                      const updateData: any = { externalId, name, description, category, subcategory, onSale, sizes: finalSizes, colors, color: extractedColor };
                      if (hasRealNewImages) {
                        updateData.imageUrl = imageUrl;
                        updateData.thumbnailUrl = thumbnailUrl;
                        updateData.images = images;
                      }
                      if (sku) updateData.sku = sku;
                      logInfo(`[1C IMPORT] Same product by name "${name}" already exists (id ${existingByName.id}) — updating instead of creating`);
                      await storage.updateProduct(existingByName.id, updateData);
                      await throttle();
                      updatedCount++;
                    } else {
                    const slug = generateUniqueSlug(name, existingSlugs);
                    existingSlugs.push(slug);
                    const created1c = await storage.createProduct({ 
                      externalId, sku, name, description, price: 0, 
                      imageUrl, thumbnailUrl, images, 
                      category, subcategory, onSale, sizes: finalSizes, colors,
                      color: extractedColor,
                      slug,
                      isNew: true,
                      badgeText: "NEW",
                      artistSlug: getArtistSlugFromName(name) || undefined,
                    } as any);
                    enqueueNewProduct(created1c.id).catch(() => {});
                    newProducts1c.push({ name, sku: sku || "", slug });
                    await throttle();
                    createdCount++;
                    logInfo(`[1C IMPORT] [${processedCount}/${productsArray.length}] CREATED: ${name} → ${slug} (${sku}) [Color: ${extractedColor || 'N/A'}, Sizes: ${finalSizes.join(',')}]`);
                    }
                  } else {
                    const updateData: any = { name, description, sku, category, subcategory, onSale, sizes: finalSizes, colors, color: extractedColor };
                    if (hasRealNewImages) {
                      updateData.imageUrl = imageUrl;
                      updateData.thumbnailUrl = thumbnailUrl;
                      updateData.images = images;
                    }
                    // Auto-set artistSlug only if not yet tagged (don't overwrite manual admin settings)
                    if (!(existing as any).artistSlug) {
                      const detectedArtistSlug = getArtistSlugFromName(name);
                      if (detectedArtistSlug) updateData.artistSlug = detectedArtistSlug;
                    }
                    if (!(existing as any).slug) {
                      const slug = generateUniqueSlug(name, existingSlugs);
                      existingSlugs.push(slug);
                      updateData.slug = slug;
                      logInfo(`[1C IMPORT] Auto-slug for existing product: ${name} → ${slug}`);
                    }
                    await storage.updateProduct(existing.id, updateData);
                    await throttle();
                    updatedCount++;
                    logInfo(`[1C IMPORT] [${processedCount}/${productsArray.length}] UPDATED: ${name} (${sku}) [Color: ${extractedColor || 'N/A'}]`);
                  }
                } catch (productError: any) {
                  errorCount++;
                  logError(`[1C IMPORT] [${processedCount}/${productsArray.length}] ERROR for ${name}: ${productError.message}`);
                }
              }
              
              logInfo(`[1C IMPORT] ========== IMPORT COMPLETE ==========`);
              logInfo(`[1C IMPORT] Total in XML: ${productsArray.length}`);
              logInfo(`[1C IMPORT] Created: ${createdCount}`);
              logInfo(`[1C IMPORT] Updated: ${updatedCount}`);
              logInfo(`[1C IMPORT] Errors: ${errorCount}`);
              if (newProducts1c.length > 0) {
                const siteUrl = process.env.SITE_URL || 'https://www.booomerangs.ru';
                sendProductsBatchAlert(
                  `🆕 1С-импорт добавил ${newProducts1c.length} товар(ов)`,
                  newProducts1c.map(p => `${p.name}${p.sku ? ` (${p.sku})` : ''} — ${siteUrl}/${p.slug}`),
                  'Новые товары уже в каталоге.'
                );
              }
              storage.clearCache();
            }

            // Handle Offers (Prices + Sizes)
            const offersPkg = result?.["КоммерческаяИнформация"]?.["ПакетПредложений"];
            if (offersPkg?.["Предложения"]?.["Предложение"]) {
              const offers = offersPkg["Предложения"]["Предложение"];
              const offersArray = Array.isArray(offers) ? offers : [offers];
              logInfo(`[1C] Found ${offersArray.length} offers to process`);
              
              // Build price types map from XML header
              const priceTypesMap = buildPriceTypesMap(result);
              logInfo(`[1C] Price types found: ${Array.from(priceTypesMap.values()).join(', ') || 'none'}`);
              
              // Collect sizes and prices from offers (deduplicated by baseId)
              const productSizes = await processOffersSizes(offersArray);
              const productPrices = collectPricesFromOffers(offersArray, priceTypesMap);
              
              // Update prices (one update per product instead of per offer)
              await updateProductPricesFromOffers(productPrices);
              
              // Update sizes for products
              const sizesUpdated = await updateProductSizesFromOffers(productSizes, productPrices);
              logInfo(`[1C] Sizes updated for ${sizesUpdated} products`);
            }
            storage.clearCache(); // Clear cache once at the end
          } catch (e) {
            logError(`[1C] XML Parse error for ${filename}:`, e);
          }
        } else {
          logError(`[1C] File data not found for ${filename}`);
        }
        return res.send("success");
      }
      // NOTE: sale checkauth, init, query are handled earlier in this handler (lines 191-257)
    }
    
    // For POST requests with body, let the next handler take over or handle here
    if (req.method === "POST") {
      logInfo(`[1C DEBUG] POST request: type=${type}, mode=${mode}, filename=${filename}, size=${req.headers['content-length']}`);
      
      // File and import handling is done in the dedicated app.post handler below
      // Just pass through to the main handler for both catalog and sale types
      if ((type === "catalog" || type === "sale") && (mode === "file" || mode === "import")) {
        logInfo(`[1C DEBUG] Middleware passing through to main handler: type=${type}, mode=${mode}, filename=${filename}`);
        return next();
      }
      if (type === "sale" && mode === "success") {
        logInfo("[1C] Sale exchange finished successfully");
        return res.send("success");
      }
      
      // Log unhandled POST requests
      logInfo(`[1C WARNING] Unhandled POST: type=${type}, mode=${mode}, filename=${filename}`);
      logInfo(`[1C WARNING] This POST was not processed! Returning success anyway.`);
    }

    res.send("success");
  });

  // Sync products from Object Storage (for production where 1c_uploads is not available)
  app.post("/api/sync-from-storage", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getSyncKey();

    if (!expectedKey || apiKey !== expectedKey) {
      logInfo(`[Sync] Unauthorized sync attempt`);
      return res.status(401).json({ error: "Unauthorized" });
    }

    logInfo("[Sync] Starting sync from Object Storage...");
    
    try {
      // Load existing files from Object Storage before parsing XML
      await loadExistingFilesFromStorage(true);
      
      const xmlParserOptions = {
        ignoreAttributes: false,
        attributeNamePrefix: "@_",
        allowBooleanAttributes: true,
        parseAttributeValue: true,
        trimValues: true,
        // Always treat these tags as arrays
        isArray: (name: string) => {
          return name === "Картинка" || name === "Товар" || name === "Предложение" || 
                 name === "ЗначениеРеквизита" || name === "ЗначенияСвойства" || name === "ХарактеристикаТовара";
        }
      };
      const parser = new XMLParser(xmlParserOptions);
      
      // Download import.xml from Object Storage
      const importXml = await downloadFromYandexStorage("products/import.xml");
      if (!importXml) {
        return res.status(404).json({ error: "import.xml not found in Object Storage" });
      }
      
      logInfo("[Sync] Downloaded import.xml, parsing...");
      const importResult = parser.parse(importXml);
      
      let productsCreated = 0;
      let productsUpdated = 0;
      const newProductsSync: Array<{ name: string; sku: string; id: number }> = [];
      
      // Parse products from import.xml
      const items = importResult?.["КоммерческаяИнформация"]?.["Каталог"]?.["Товары"]?.["Товар"];
      if (items) {
        const productsArray = Array.isArray(items) ? items : [items];
        logInfo(`[Sync] Found ${productsArray.length} products in import.xml`);
        
        for (const item of productsArray) {
          const externalId = item["Ид"];
          const name = item["Наименование"];
          const description = item["Описание"] || "";
          const sku = item["Артикул"] || "";
          
          let sizes: string[] = [];
          let colors: string[] = [];
          if (item["ЗначенияРеквизитов"]?.["ЗначениеРеквизита"]) {
            const props = Array.isArray(item["ЗначенияРеквизитов"]["ЗначениеРеквизита"]) 
              ? item["ЗначенияРеквизитов"]["ЗначениеРеквизита"] 
              : [item["ЗначенияРеквизитов"]["ЗначениеРеквизита"]];
            for (const prop of props) {
              const propName = prop["Наименование"];
              const propValue = prop["Значение"];
              if (propName === "Размер" && propValue) sizes.push(propValue);
              if (propName === "Цвет" && propValue) colors.push(propValue);
            }
          }
          
          sizes = sanitizeSizes(sizes);
          const imgData = item["Картинка"];
          // Parse ALL images from 1C
          let allImages: string[] = [];
          const fallbackUrl = "/attached_assets/generated_images/oversized_black_t-shirt_streetwear.png";
          
          const extractPath = (img: any): string | null => {
            if (typeof img === 'string' && img.trim()) return img.trim();
            if (img && typeof img === 'object' && img["#text"]) return img["#text"];
            return null;
          };
          
          if (Array.isArray(imgData)) {
            for (const img of imgData) {
              const path = extractPath(img);
              if (path) {
                const url = getImageUrl(path, existingFilesCache);
                if (url && url !== fallbackUrl) allImages.push(url);
              }
            }
          } else {
            const path = extractPath(imgData);
            if (path) {
              const url = getImageUrl(path, existingFilesCache);
              if (url && url !== fallbackUrl) allImages.push(url);
            }
          }
          const imageUrl = allImages.length > 0 ? allImages[0] : fallbackUrl;
          const thumbnailUrl = await generate1cThumbUrl(imageUrl) || imageUrl;
          const images = allImages.length > 0 ? allImages : [fallbackUrl];
          
          // Extract 1C group hierarchy for category mapping
          let group1c = "";
          let groupHierarchy: GroupHierarchy | null = null;
          const syncGroupId = extractGroupId(item["Группы"]);
          if (syncGroupId) {
            const groupId = syncGroupId;
            const groups = importResult?.["КоммерческаяИнформация"]?.["Каталог"]?.["Группы"]?.["Группа"];
            if (groups) {
              const groupsArray = Array.isArray(groups) ? groups : [groups];
              const findGroupWithPath = (groupsArr: any[], id: string, parentName?: string): { name: string; hierarchy: GroupHierarchy } | null => {
                for (const g of groupsArr) {
                  const gName = g["Наименование"] || "";
                  const rootName = parentName || gName;
                  if (g["Ид"] === id) {
                    return {
                      name: gName,
                      hierarchy: { rootGroup: rootName, subGroup: parentName ? gName : null }
                    };
                  }
                  if (g["Группы"]?.["Группа"]) {
                    const nested = Array.isArray(g["Группы"]["Группа"]) ? g["Группы"]["Группа"] : [g["Группы"]["Группа"]];
                    const found = findGroupWithPath(nested, id, rootName);
                    if (found) return found;
                  }
                }
                return null;
              };
              const result = findGroupWithPath(groupsArray, groupId);
              if (result) {
                group1c = result.name;
                groupHierarchy = result.hierarchy;
              }
            }
          }
          
          let category: string;
          let subcategory: string | null;
          
          if (groupHierarchy && isIgnoredRootGroup(groupHierarchy.rootGroup)) {
            logInfo(`[Sync] SKIP product "${name}" — root group "${groupHierarchy.rootGroup}" is ignored`);
            continue;
          }
          
          if (groupHierarchy && isAllowedRootGroup(groupHierarchy.rootGroup)) {
            const mapped = mapGroupHierarchyToCategory(groupHierarchy);
            if (mapped) {
              if (mapped.category === "socks") {
                const sockResult = mapProductCategory(sku, name, group1c);
                category = sockResult.category;
                subcategory = sockResult.subcategory;
              } else {
                category = mapped.category;
                subcategory = mapped.subcategory;
              }
              
              if (subcategory) {
                await autoAddSubcategory(category, subcategory, storage);
              }
            } else {
              const fallback = mapProductCategory(sku, name, group1c);
              category = fallback.category;
              subcategory = fallback.subcategory;
            }
          } else {
            const fallback = mapProductCategory(sku, name, group1c);
            category = fallback.category;
            subcategory = fallback.subcategory;
          }
          
          if (group1c || groupHierarchy) {
            logInfo(`[Sync] Product "${name}" 1C group: "${group1c}" (root: "${groupHierarchy?.rootGroup || 'N/A'}", sub: "${groupHierarchy?.subGroup || 'N/A'}") -> ${category}/${subcategory}`);
          }
          const onSale = isOnSale(name, 0);
          
          try {
            const existing = await storage.getProductByExternalId(externalId);
            const hasRealNewImages = allImages.length > 0 && !allImages.every(img => img.includes(fallbackUrl));
            
            if (!existing) {
              const existingBySku = sku ? await storage.getProductBySku(sku) : null;
              if (existingBySku) {
                // Build update object - omit image fields if no real new images
                const updateData: any = { externalId, name, description, category, subcategory, onSale, sizes, colors };
                if (hasRealNewImages) {
                  updateData.imageUrl = imageUrl;
                  updateData.thumbnailUrl = thumbnailUrl;
                  updateData.images = images;
                }
                await storage.updateProduct(existingBySku.id, updateData);
                productsUpdated++;
                await throttle(); // Prevent YDB overload
              } else {
                const createdSync2 = await storage.createProduct({
                  externalId,
                  sku,
                  name,
                  description,
                  price: 0,
                  imageUrl,
                  thumbnailUrl,
                  images,
                  category,
                  subcategory,
                  onSale,
                  sizes,
                  colors,
                  color: extractColorFromName(name) || 'Default',
                  isNew: true,
                  badgeText: "NEW"
                } as any);
                enqueueNewProduct(createdSync2.id).catch(() => {});
                newProductsSync.push({ name, sku: sku || "", id: createdSync2.id });
                productsCreated++;
                await throttle(); // Prevent YDB overload
              }
            } else {
              // Build update object - omit image fields if no real new images
              const updateData: any = { name, description, sku, category, subcategory, onSale, sizes, colors, skipCacheClear: true };
              if (hasRealNewImages) {
                updateData.imageUrl = imageUrl;
                updateData.thumbnailUrl = thumbnailUrl;
                updateData.images = images;
              }
              await storage.updateProduct(existing.id, updateData);
              productsUpdated++;
              await throttleBulk(); // Use shorter delay for bulk operations
            }
          } catch (err: any) {
            logError(`[Sync] Failed to save product ${name}:`, err.message);
          }
        }
      }
      
      if (newProductsSync.length > 0) {
        const siteUrl = process.env.SITE_URL || 'https://www.booomerangs.ru';
        sendProductsBatchAlert(
          `🆕 1С-синк добавил ${newProductsSync.length} товар(ов)`,
          newProductsSync.map(p => `${p.name}${p.sku ? ` (${p.sku})` : ''} — ${siteUrl}/products/${p.id}`),
          'Новые товары уже в каталоге.'
        );
      }

      // Download and parse offers.xml for prices and sizes
      logInfo("[Sync] Attempting to download offers.xml from products/offers.xml...");
      const offersXml = await downloadFromYandexStorage("products/offers.xml");
      let pricesUpdated = 0;
      let sizesUpdated = 0;

      if (offersXml) {
        logInfo("[Sync] Downloaded offers.xml, parsing...");
        const offersResult = parser.parse(offersXml);
        const offers = offersResult?.["КоммерческаяИнформация"]?.["ПакетПредложений"]?.["Предложения"]?.["Предложение"];
        
        if (offers) {
          const offersArray = Array.isArray(offers) ? offers : [offers];
          logInfo(`[Sync] Found ${offersArray.length} offers in offers.xml`);
          
          // Build price types map from XML header
          const priceTypesMap = buildPriceTypesMap(offersResult);
          logInfo(`[Sync] Price types found: ${Array.from(priceTypesMap.values()).join(', ') || 'none'}`);
          
          // Collect sizes from offers
          const productSizes = await processOffersSizes(offersArray);
          
          // Collect prices AND stock from offers (deduplicated by baseId)
          const productPrices = collectPricesFromOffers(offersArray, priceTypesMap);
          
          // Update prices AND stock (one update per product instead of per offer)
          pricesUpdated = await updateProductPricesFromOffers(productPrices);
          logInfo(`[Sync] Prices and stock updated for ${pricesUpdated} products`);
          
          // Update sizes for products
          sizesUpdated = await updateProductSizesFromOffers(productSizes, productPrices);
          logInfo(`[Sync] Sizes updated for ${sizesUpdated} products`);
        }
      }
      
      storage.clearCache();
      logInfo(`[Sync] Complete: ${productsCreated} created, ${productsUpdated} updated`);
      logInfo(`[Sync] Prices and stock: ${pricesUpdated} products updated`);
      
      // Auto-fix colors for products with null/empty color
      const allProducts = await storage.getProducts();
      let colorsFixed = 0;
      for (const product of allProducts) {
        if (!product.color || product.color === 'Default' || product.color === 'null') {
          const extractedColor = extractColorFromName(product.name);
          if (extractedColor) {
            await storage.updateProduct(product.id, { color: extractedColor });
            colorsFixed++;
          }
        }
      }
      if (colorsFixed > 0) {
        logInfo(`[Sync] Auto-fixed colors for ${colorsFixed} products`);
        storage.clearCache();
      }
      
      return res.json({ 
        success: true, 
        message: `Synced from Object Storage: ${productsCreated} created, ${productsUpdated} updated, ${colorsFixed} colors fixed` 
      });
    } catch (err: any) {
      logError("[Sync] Critical error during synchronization:", err);
      return res.status(500).json({ error: "Synchronization failed", details: err.message });
    }
  });

  // Get list of files in Object Storage for diagnostics (protected)
  app.get("/api/storage-files", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      await loadExistingFilesFromStorage(true);
      const files = Array.from(existingFilesCache).sort();
      const imageFiles = files.filter(f => /\.(jpg|jpeg|png|gif|webp)$/i.test(f));
      const xmlFiles = files.filter(f => /\.xml$/i.test(f));
      
      return res.json({
        total: files.length,
        images: imageFiles.length,
        xml: xmlFiles.length,
        imageFiles: imageFiles.slice(0, 100), // First 100 for preview
        hasMore: imageFiles.length > 100
      });
    } catch (error: any) {
      return res.status(500).json({ error: error.message });
    }
  });

  // Convert existing images in Object Storage to WebP format (protected)
  // Use ?limit=20 to process in batches (default 20, max 50)
  app.post("/api/convert-images-to-webp", async (req, res) => {
    const expectedKey = getAdminKey();
    if (!expectedKey) {
      logError("[WebP] SYNC_API_KEY not configured");
      return res.status(503).json({ error: "Service misconfigured: SYNC_API_KEY required" });
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const limit = Math.min(parseInt(req.query.limit as string) || 40, 50);
      logInfo(`[WebP] Starting image conversion (limit: ${limit})...`);
      
      // Clear cache to get fresh data including newly synced products
      storage.clearCache();
      logInfo(`[WebP] Cache cleared to get fresh product data`);
      
      // Get main product images (imageUrl) from database - PRIORITY
      const allProducts = await storage.getProducts();
      const mainImageKeys = new Set<string>();
      for (const product of allProducts) {
        if (product.imageUrl && /\.(jpg|jpeg|png)/i.test(product.imageUrl)) {
          // Extract key from URL: https://storage.yandexcloud.net/bmg/products/filename.jpg -> products/filename.jpg
          const match = product.imageUrl.match(/products\/[^?]+/);
          if (match) {
            mainImageKeys.add(match[0]);
          }
        }
      }
      logInfo(`[WebP] Found ${mainImageKeys.size} main product images in database`);
      
      // List all images in products folder
      const allKeys = await listObjectsFromYandexStorage("products/");
      const allWebpKeys = new Set(allKeys.filter(key => /\.webp$/i.test(key)));
      
      // Find images that don't have WebP version yet
      const needsConversion = allKeys
        .filter(key => /\.(jpg|jpeg|png)$/i.test(key))
        .filter(key => {
          const webpKey = key.replace(/\.(jpg|jpeg|png)$/i, '.webp');
          return !allWebpKeys.has(webpKey);
        });
      
      // PRIORITY: Main images first (imageUrl), then secondary images
      const mainImagesNeedConversion = needsConversion.filter(key => mainImageKeys.has(key));
      const secondaryImagesNeedConversion = needsConversion.filter(key => !mainImageKeys.has(key));
      
      logInfo(`[WebP] Priority: ${mainImagesNeedConversion.length} main images, ${secondaryImagesNeedConversion.length} secondary images need conversion`);
      
      // Take main images first, then fill with secondary if limit allows
      const imageKeys = [
        ...mainImagesNeedConversion.slice(0, limit),
        ...secondaryImagesNeedConversion.slice(0, Math.max(0, limit - mainImagesNeedConversion.length))
      ];
      
      const totalRemaining = needsConversion.length;
      
      logInfo(`[WebP] Found ${totalRemaining} images needing conversion, processing ${imageKeys.length}`);
      
      let converted = 0;
      let failed = 0;
      
      for (const key of imageKeys) {
        try {
          const webpKey = key.replace(/\.(jpg|jpeg|png)$/i, '.webp');
          const thumbKey = key.replace(/\.(jpg|jpeg|png)$/i, '_thumb.webp');
          
          // Download original image
          const imageBuffer = await downloadBinaryFromYandexStorage(key);
          if (!imageBuffer) {
            logInfo(`[WebP] Could not download: ${key}`);
            failed++;
            continue;
          }
          
          // Convert to WebP (full size)
          const webpBuffer = await sharp(imageBuffer)
            .webp({ quality: 85 })
            .toBuffer();
          
          const thumbBuffer = await sharp(imageBuffer)
            .resize(800, null, { withoutEnlargement: true, kernel: 'lanczos3' })
            .sharpen()
            .webp({ quality: 88 })
            .toBuffer();
          
          // Upload WebP version
          const webpFilename = webpKey.replace('products/', '');
          await uploadToYandexStorage(webpBuffer, webpFilename, 'image/webp');
          
          // Upload thumbnail
          const thumbFilename = thumbKey.replace('products/', '');
          await uploadToYandexStorage(thumbBuffer, thumbFilename, 'image/webp');
          
          logInfo(`[WebP] Converted: ${key} -> ${webpKey} + thumbnail`);
          converted++;
          
        } catch (err: any) {
          logError(`[WebP] Failed to convert ${key}:`, err.message);
          failed++;
        }
      }
      
      const remaining = totalRemaining - converted;
      logInfo(`[WebP] Batch complete: ${converted} converted, ${failed} failed, ${remaining} remaining`);
      
      // Clear cache so next request sees fresh data
      storage.clearCache();
      
      res.json({
        success: true,
        message: `Converted ${converted} images to WebP`,
        details: { converted, failed, remaining, hint: remaining > 0 ? "Run again to convert more" : "All done!" }
      });
      
    } catch (error) {
      logError("[WebP] Error:", error);
      res.status(500).json({ error: "Conversion failed", details: String(error) });
    }
  });

  // Smart update: only switch to WebP if file exists in bucket (protected)
  app.post("/api/update-images-to-webp", async (req, res) => {
    const expectedKey = getAdminKey();
    if (!expectedKey) {
      logError("[WebP URLs] SYNC_API_KEY not configured");
      return res.status(503).json({ error: "Service misconfigured: SYNC_API_KEY required" });
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    // Helper to check if webp file exists in bucket
    async function webpExists(jpgUrl: string): Promise<boolean> {
      try {
        const webpUrl = jpgUrl.replace(/\.(jpg|jpeg|png)(\?.*)?$/i, '.webp');
        const baseUrl = webpUrl.split('?')[0]; // Remove query params
        const response = await fetch(baseUrl, { method: 'HEAD' });
        return response.status === 200;
      } catch {
        return false;
      }
    }
    
    try {
      logInfo("[WebP URLs] Smart update: checking which WebP files exist...");
      
      // Clear cache to get fresh data including newly synced products
      storage.clearCache();
      
      const products = await storage.getProducts();
      let updated = 0;
      let skipped = 0;
      
      const BATCH_SIZE = 5; // Smaller batches for HEAD requests
      const DELAY_MS = 300;
      
      const productsToCheck = products.filter(p => 
        p.imageUrl && /\.(jpg|jpeg|png)(\?|$)/i.test(p.imageUrl)
      );
      
      const alreadyWebp = products.filter(p => 
        p.imageUrl && /\.webp(\?|$)/i.test(p.imageUrl)
      ).length;
      
      logInfo(`[WebP URLs] Checking ${productsToCheck.length} products for WebP versions (${alreadyWebp} already on WebP)...`);
      
      for (let i = 0; i < productsToCheck.length; i += BATCH_SIZE) {
        const batch = productsToCheck.slice(i, i + BATCH_SIZE);

        // allSettled — one failed product must not abort the whole batch.
        const results = await Promise.allSettled(batch.map(async (product) => {
          // Check if webp exists in bucket
          const hasWebp = await webpExists(product.imageUrl!);
          
          if (hasWebp) {
            const webpUrl = product.imageUrl!.replace(/\.(jpg|jpeg|png)(\?|$)/i, '.webp$2');
            
            const updatedImages = (product as any).images?.map((img: string) => 
              img.replace(/\.(jpg|jpeg|png)(\?|$)/i, '.webp$2')
            );
            
            const updateData: any = { imageUrl: webpUrl };
            if (updatedImages) {
              updateData.images = updatedImages;
            }
            
            await storage.updateProduct(product.id, updateData);
            updated++;
            logInfo(`[WebP] Updated: ${product.name?.substring(0, 30)}`);
          } else {
            skipped++;
          }
        }));

        const failedInBatch = results.filter(r => r.status === 'rejected');
        if (failedInBatch.length) {
          logWarn(`[WebP URLs] ${failedInBatch.length}/${results.length} items failed in batch:`,
            failedInBatch.slice(0, 3).map(f => (f as PromiseRejectedResult).reason?.message || (f as PromiseRejectedResult).reason));
        }

        logInfo(`[WebP URLs] Progress: ${Math.min(i + BATCH_SIZE, productsToCheck.length)}/${productsToCheck.length} (updated: ${updated}, skipped: ${skipped})`);
        
        if (i + BATCH_SIZE < productsToCheck.length) {
          await new Promise(resolve => setTimeout(resolve, DELAY_MS));
        }
      }
      
      logInfo(`[WebP URLs] Complete: ${updated} updated, ${skipped} skipped (no WebP file), ${alreadyWebp} already on WebP`);
      storage.clearCache();
      
      const needsJpg = productsToCheck.length;
      res.json({
        success: true,
        message: updated > 0 
          ? `Обновлено ${updated} товаров на WebP, пропущено ${skipped} (нет WebP файла)`
          : needsJpg === 0 
            ? `Все ${alreadyWebp} товаров уже используют WebP`
            : `Пропущено ${skipped} товаров (нет WebP файла в бакете), ${alreadyWebp} уже на WebP`,
        details: { updated, skipped, alreadyWebp, needsJpg, total: products.length }
      });
      
    } catch (error) {
      logError("[WebP URLs] Error:", error);
      res.status(500).json({ error: "Update failed", details: String(error) });
    }
  });

  // Rollback image URLs from WebP to JPG (protected) - use if webp files don't exist
  app.post("/api/rollback-images-to-jpg", async (req, res) => {
    const expectedKey = getAdminKey();
    if (!expectedKey) {
      return res.status(503).json({ error: "Service misconfigured: SYNC_API_KEY required" });
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Rollback JPG] Rolling back image URLs to JPG...");
      
      const products = await storage.getProducts();
      let updated = 0;
      
      const BATCH_SIZE = 10;
      const DELAY_MS = 500;
      
      const productsToUpdate = products.filter(p => 
        p.imageUrl && /\.webp(\?|$)/i.test(p.imageUrl)
      );
      
      logInfo(`[Rollback JPG] Found ${productsToUpdate.length} products to rollback`);
      
      for (let i = 0; i < productsToUpdate.length; i += BATCH_SIZE) {
        const batch = productsToUpdate.slice(i, i + BATCH_SIZE);

        // allSettled — one bad row must not abort the rollback batch.
        const results = await Promise.allSettled(batch.map(async (product) => {
          const jpgUrl = product.imageUrl!.replace(/\.webp(\?|$)/i, '.jpg$1');

          const updatedImages = (product as any).images?.map((img: string) =>
            img.replace(/\.webp(\?|$)/i, '.jpg$1')
          );

          const updateData: any = { imageUrl: jpgUrl };
          if (updatedImages) {
            updateData.images = updatedImages;
          }

          await storage.updateProduct(product.id, updateData);
          updated++;
        }));

        const failedInBatch = results.filter(r => r.status === 'rejected');
        if (failedInBatch.length) {
          logWarn(`[Rollback JPG] ${failedInBatch.length}/${results.length} items failed in batch:`,
            failedInBatch.slice(0, 3).map(f => (f as PromiseRejectedResult).reason?.message || (f as PromiseRejectedResult).reason));
        }

        logInfo(`[Rollback JPG] Batch ${Math.floor(i/BATCH_SIZE) + 1}: ${Math.min(i + BATCH_SIZE, productsToUpdate.length)}/${productsToUpdate.length}`);
        
        if (i + BATCH_SIZE < productsToUpdate.length) {
          await new Promise(resolve => setTimeout(resolve, DELAY_MS));
        }
      }
      
      logInfo(`[Rollback JPG] Complete: ${updated} products rolled back`);
      storage.clearCache();
      
      res.json({
        success: true,
        message: `Rolled back ${updated} product image URLs to JPG`,
        details: { updated, total: products.length }
      });
      
    } catch (error) {
      logError("[Rollback JPG] Error:", error);
      res.status(500).json({ error: "Rollback failed", details: String(error) });
    }
  });

  // Smart delete JPG files that have WebP versions (protected)
  // Body params:
  //   limit: number (optional) - max files to delete, default = all
  //   filter: string (optional) - filter files by name (e.g. "N024" to delete only N024 products)
  //   dryRun: boolean (optional) - if true, only show what would be deleted without deleting
  app.post("/api/delete-jpg-with-webp", async (req, res) => {
    const expectedKey = getAdminKey();
    if (!expectedKey) {
      return res.status(503).json({ error: "Service misconfigured: SYNC_API_KEY required" });
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const { limit, filter, dryRun } = req.body || {};
      const maxDelete = typeof limit === 'number' && limit > 0 ? limit : Infinity;
      const filterStr = typeof filter === 'string' ? filter.toLowerCase() : null;
      const isDryRun = dryRun === true;
      
      logInfo(`[Delete JPG] Smart delete: limit=${maxDelete}, filter="${filterStr || 'none'}", dryRun=${isDryRun}`);
      
      const allKeys = await listObjectsFromYandexStorage("products/");
      
      let jpgFiles = allKeys.filter(key => /\.(jpg|jpeg|png)$/i.test(key));
      const webpFiles = new Set(allKeys.filter(key => /\.webp$/i.test(key)));
      
      // Apply filter if provided
      if (filterStr) {
        jpgFiles = jpgFiles.filter(key => key.toLowerCase().includes(filterStr));
        logInfo(`[Delete JPG] After filter "${filterStr}": ${jpgFiles.length} JPG/PNG files`);
      }
      
      logInfo(`[Delete JPG] Found ${jpgFiles.length} JPG/PNG files, ${webpFiles.size} WebP files total`);
      
      // Get all thumbnailUrls from products to protect them
      const products = await storage.getProducts();
      const usedThumbnails = new Set<string>();
      for (const p of products) {
        if (p.thumbnailUrl) {
          // Extract key from URL (after /bmg/)
          const match = p.thumbnailUrl.match(/\/bmg\/(.+?)(\?|$)/);
          if (match) usedThumbnails.add(match[1]);
        }
      }
      logInfo(`[Delete JPG] Found ${usedThumbnails.size} thumbnails in use by products`);
      
      const jpgToDelete: string[] = [];
      
      for (const jpgKey of jpgFiles) {
        const webpKey = jpgKey.replace(/\.(jpg|jpeg|png)$/i, '.webp');
        if (webpFiles.has(webpKey)) {
          // Check if this JPG is used as a thumbnail
          if (usedThumbnails.has(jpgKey)) {
            logInfo(`[Delete JPG] PROTECTED (used as thumbnail): ${jpgKey}`);
            continue;
          }
          jpgToDelete.push(jpgKey);
          if (jpgToDelete.length >= maxDelete) break;
        }
      }
      
      logInfo(`[Delete JPG] ${jpgToDelete.length} JPG files have WebP versions and will be deleted`);
      
      // Dry run - just return what would be deleted
      if (isDryRun) {
        return res.json({
          success: true,
          dryRun: true,
          message: `Would delete ${jpgToDelete.length} JPG files`,
          files: jpgToDelete.slice(0, 50), // Show first 50
          totalToDelete: jpgToDelete.length
        });
      }
      
      let deleted = 0;
      let errors = 0;
      const BATCH_SIZE = 10;
      const DELAY_MS = 200;
      
      for (let i = 0; i < jpgToDelete.length; i += BATCH_SIZE) {
        const batch = jpgToDelete.slice(i, i + BATCH_SIZE);
        
        await Promise.all(batch.map(async (key) => {
          try {
            const success = await deleteFromYandexStorage(key);
            if (success) {
              deleted++;
            } else {
              errors++;
            }
          } catch (err) {
            logError(`[Delete JPG] Failed to delete ${key}:`, err);
            errors++;
          }
        }));
        
        logInfo(`[Delete JPG] Batch ${Math.floor(i/BATCH_SIZE) + 1}: deleted ${deleted}/${jpgToDelete.length}`);
        
        if (i + BATCH_SIZE < jpgToDelete.length) {
          await new Promise(resolve => setTimeout(resolve, DELAY_MS));
        }
      }
      
      logInfo(`[Delete JPG] Complete: ${deleted} deleted, ${errors} errors`);
      
      res.json({
        success: true,
        message: `Deleted ${deleted} JPG files that had WebP versions`,
        details: {
          deleted,
          errors,
          filter: filterStr,
          limit: maxDelete === Infinity ? "all" : maxDelete
        }
      });
      
    } catch (error) {
      logError("[Delete JPG] Error:", error);
      res.status(500).json({ error: "Delete JPG failed", details: String(error) });
    }
  });

  // Generate thumbnails from existing WebP images (protected)
  app.post("/api/generate-thumbnails", async (req, res) => {
    const expectedKey = getAdminKey();
    if (!expectedKey) {
      logError("[Thumbnails] SYNC_API_KEY not configured");
      return res.status(503).json({ error: "Service misconfigured: SYNC_API_KEY required" });
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);
      const force = req.query.force === "true";
      const folder = (req.query.folder as string) || "all"; // "products", "site", or "all"
      logInfo(`[Thumbnails] Starting thumbnail generation (limit: ${limit}, force: ${force}, folder: ${folder})...`);

      const bucketName = process.env.YANDEX_STORAGE_BUCKET_NAME || "bmg";
      const { S3Client: S3Regen, PutObjectCommand: PutRegen } = await import("@aws-sdk/client-s3");
      const s3Regen = new S3Regen({
        region: "ru-central1",
        endpoint: "https://storage.yandexcloud.net",
        credentials: {
          accessKeyId: process.env.YANDEX_STORAGE_ACCESS_KEY || "",
          secretAccessKey: process.env.YANDEX_STORAGE_SECRET_KEY || "",
        },
      });

      const foldersToProcess: string[] = [];
      if (folder === "all" || folder === "products") foldersToProcess.push("products/");
      if (folder === "all" || folder === "site") foldersToProcess.push("site/");

      let allToProcess: string[] = [];

      for (const prefix of foldersToProcess) {
        const allKeys = await listObjectsFromYandexStorage(prefix);
        const webpKeys = allKeys.filter(key => /\.webp$/i.test(key) && !/_thumb\.webp$/i.test(key));
        const existingThumbs = new Set(allKeys.filter(key => /_thumb\.webp$/i.test(key)));

        if (force) {
          allToProcess = allToProcess.concat(webpKeys);
          logInfo(`[Thumbnails] Force mode for ${prefix}: ${webpKeys.length} images`);
        } else {
          const needsThumbnail = webpKeys.filter(key => {
            const thumbKey = key.replace(/\.webp$/i, '_thumb.webp');
            return !existingThumbs.has(thumbKey);
          });
          allToProcess = allToProcess.concat(needsThumbnail);
          logInfo(`[Thumbnails] ${prefix}: ${needsThumbnail.length} images need thumbnails`);
        }
      }

      const totalCount = allToProcess.length;
      const toProcess = allToProcess.slice(0, limit);
      logInfo(`[Thumbnails] Total to process: ${totalCount}, this batch: ${toProcess.length}`);

      let generated = 0;
      let failed = 0;

      for (const key of toProcess) {
        try {
          const thumbKey = key.replace(/\.webp$/i, '_thumb.webp');

          const imageBuffer = await downloadBinaryFromYandexStorage(key);
          if (!imageBuffer) {
            logInfo(`[Thumbnails] Could not download: ${key}`);
            failed++;
            continue;
          }

          const thumbBuffer = await sharp(imageBuffer)
            .resize(800, null, { withoutEnlargement: true, kernel: 'lanczos3' })
            .sharpen()
            .webp({ quality: 88 })
            .toBuffer();

          if (key.startsWith("products/")) {
            const thumbFilename = thumbKey.replace('products/', '');
            await uploadToYandexStorage(thumbBuffer, thumbFilename, 'image/webp');
          } else {
            await s3Regen.send(new PutRegen({
              Bucket: bucketName,
              Key: thumbKey,
              Body: thumbBuffer,
              ContentType: "image/webp",
              ACL: "public-read",
              CacheControl: "public, max-age=31536000, immutable",
            }));
          }

          logInfo(`[Thumbnails] Generated: ${thumbKey}`);
          generated++;

        } catch (err: any) {
          logError(`[Thumbnails] Failed for ${key}:`, err.message);
          failed++;
        }
      }

      const remaining = totalCount - toProcess.length + (toProcess.length - generated);
      logInfo(`[Thumbnails] Batch complete: ${generated} generated, ${failed} failed, ~${remaining} remaining`);
      res.json({
        success: true,
        message: `Generated ${generated} thumbnails (450px, quality 88, sharp)`,
        details: { generated, failed, remaining, force, folder, hint: remaining > 0 ? "Run again to generate more" : "All done!" }
      });

    } catch (error) {
      logError("[Thumbnails] Error:", error);
      res.status(500).json({ error: "Generation failed", details: String(error) });
    }
  });

  // Add thumbnail_url column to YDB products table (migration)
  app.post("/api/migrate-thumbnail-column", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Migration] Adding thumbnail_url column to products table...");
      
      const result = await storage.addThumbnailColumn();
      
      logInfo("[Migration] Result:", result.message);
      res.json({ success: result.success, message: result.message });
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add wholesale columns to users table (migration)
  app.post("/api/migrate-wholesale-columns", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Migration] Adding wholesale columns to users table...");
      
      const { authStorage } = await import("./auth-storage");
      const result = await authStorage.addWholesaleColumns();
      
      logInfo("[Migration] Result:", result.message);
      res.json({ success: result.success, message: result.message });
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add wholesale_price column to products table (migration)
  app.post("/api/migrate-wholesale-price-column", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Migration] Adding wholesale_price column to products table...");
      
      const result = await storage.addWholesalePriceColumn();
      
      logInfo("[Migration] Result:", result.message);
      res.json({ success: result.success, message: result.message });
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add on_sale column to products table (migration)
  app.post("/api/migrate-on-sale-column", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Migration] Adding on_sale column to products table...");
      
      const result = await storage.addOnSaleColumn();
      
      logInfo("[Migration] Result:", result.message);
      res.json({ success: result.success, message: result.message });
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add old_price column to products table (migration)
  app.post("/api/migrate-old-price-column", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Migration] Adding old_price column to products table...");
      
      const result = await (storage as any).addOldPriceColumn();
      
      logInfo("[Migration] Result:", result.message);
      res.json({ success: result.success, message: result.message });
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add is_hidden column to products table (migration)
  app.post("/api/migrate-is-hidden-column", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Migration] Adding is_hidden column to products table...");
      
      const result = await storage.addIsHiddenColumn();
      
      logInfo("[Migration] Result:", result.message);
      res.json({ success: result.success, message: result.message });
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add auto_hide_override column to products table (migration)
  app.post("/api/migrate-auto-hide-override-column", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Migration] Adding auto_hide_override column to products table...");
      
      const result = await storage.addAutoHideOverrideColumn();
      
      logInfo("[Migration] Result:", result.message);
      res.json({ success: result.success, message: result.message });
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add product details columns (migration for admin product editor)
  app.post("/api/migrate-product-details-columns", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Migration] Adding product details columns...");
      
      const ydb = await import("ydb-sdk");
      const ydbDriver = await waitForDriver();
      
      if (!ydbDriver) {
        return res.status(503).json({ error: "YDB not available" });
      }
      
      const utf8Type = ydb.Ydb.Type.create({ optionalType: { item: { typeId: ydb.Ydb.Type.PrimitiveTypeId.UTF8 } } });
      const jsonType = ydb.Ydb.Type.create({ optionalType: { item: { typeId: ydb.Ydb.Type.PrimitiveTypeId.JSON } } });

      const columnsToAdd = [
        { name: 'composition', type: utf8Type },
        { name: 'care_instructions', type: utf8Type },
        { name: 'delivery', type: utf8Type },
        { name: 'return_policy', type: utf8Type },
        { name: 'measurements', type: jsonType },
        { name: 'look_products', type: jsonType },
        { name: 'look_category', type: utf8Type },
        { name: 'look_subcategory', type: utf8Type },
        { name: 'note', type: utf8Type },
      ];
      
      const results: string[] = [];
      
      for (const col of columnsToAdd) {
        try {
          await ydbDriver.tableClient.withSession(async (session) => {
            await session.alterTable('products', {
              addColumns: [{ name: col.name, type: col.type }]
            } as any);
          });
          results.push(`${col.name}: added`);
          logInfo(`[Migration] Added column: ${col.name}`);
        } catch (err: any) {
          if (err.message?.includes("already exists") || err.message?.includes("Duplicate column") || err.message?.includes("Cannot alter type")) {
            results.push(`${col.name}: already exists`);
          } else {
            results.push(`${col.name}: error - ${err.message}`);
          }
        }
      }
      
      res.json({ success: true, results });
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add feature_badge_ids column to products table (migration)
  app.post("/api/migrate-feature-badge-ids-column", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) return res.status(401).json({ error: "Unauthorized" });
    try {
      const ydb = await import("ydb-sdk");
      const ydbDriver = await waitForDriver();
      if (!ydbDriver) return res.status(503).json({ error: "YDB not available" });
      try {
        await ydbDriver.tableClient.withSession(async (session) => {
          await session.executeQuery(`ALTER TABLE products ADD COLUMN feature_badge_ids Json`);
        });
        logInfo("[Migration] Added column: feature_badge_ids");
        res.json({ success: true, message: "feature_badge_ids: added" });
      } catch (err: any) {
        if (err.message?.includes("already exists") || err.message?.includes("Duplicate column") || err.message?.includes("Cannot alter type") || err.message?.includes("Member not found")) {
          res.json({ success: true, message: "feature_badge_ids: already exists" });
        } else {
          throw err;
        }
      }
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add stock column to products table (migration)
  app.post("/api/migrate-stock-column", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Migration] Adding stock column to products table...");
      
      const result = await storage.addStockColumn();
      
      logInfo("[Migration] Result:", result.message);
      res.json({ success: result.success, message: result.message });
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add slug column to products table (migration)
  app.post("/api/migrate-slug-column", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Migration] Adding slug column to products table...");
      const result = await storage.addSlugColumn();
      logInfo("[Migration] Result:", result.message);
      res.json({ success: result.success, message: result.message });
    } catch (error) {
      logError("[Migration] Error:", error);
      res.status(500).json({ error: "Migration failed", details: String(error) });
    }
  });

  // Add video_url column to products table (migration)
  app.post("/api/migrate-video-url-column", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const ydb = await import("ydb-sdk");
      const ydbDriver = await waitForDriver();
      if (!ydbDriver) return res.status(503).json({ error: "YDB not available" });
      await ydbDriver.tableClient.withSession(async (session: any) => {
        await session.executeQuery(`ALTER TABLE products ADD COLUMN video_url Utf8`);
      });
      res.json({ success: true, message: "products.video_url: added" });
    } catch (err: any) {
      const msg = err.message || String(err);
      if (msg.includes("already exists") || msg.includes("Member not found")) {
        return res.json({ success: true, message: "products.video_url: already exists" });
      }
      res.status(500).json({ error: msg });
    }
  });

  // Backfill slugs for all products that don't have one
  app.post("/api/backfill-slugs", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const { generateUniqueSlug } = await import("./slugify");
      const products = await storage.getProducts();
      const existingSlugs: string[] = [];
      let updated = 0;
      let skipped = 0;
      
      for (const product of products) {
        const slugValue = (product as any).slug;
        const hasValidSlug = slugValue && !/^\d+$/.test(String(slugValue));
        if (hasValidSlug) {
          existingSlugs.push(slugValue);
          skipped++;
          continue;
        }
        
        const slug = generateUniqueSlug(product.name, existingSlugs);
        existingSlugs.push(slug);
        
        await storage.updateProduct(product.id, { slug } as any);
        updated++;
        logInfo(`[Slug Backfill] ${product.name} → ${slug}`);
        await new Promise(r => setTimeout(r, 50));
      }
      
      if (updated > 0) {
        storage.clearCache();
        logInfo(`[Slug Backfill] Cache cleared after ${updated} slug updates`);
      }
      logInfo(`[Slug Backfill] Done: ${updated} updated, ${skipped} skipped`);
      res.json({ success: true, updated, skipped });
    } catch (error) {
      logError("[Slug Backfill] Error:", error);
      res.status(500).json({ error: "Backfill failed", details: String(error) });
    }
  });

  // Get product by slug (public API)
  app.get("/api/products/by-slug/:slug", async (req, res) => {
    try {
      const slug = req.params.slug;
      const product = await storage.getProductBySlug(slug);
      if (!product) {
        return res.status(404).json({ error: "Product not found" });
      }
      res.json(product);
    } catch (error) {
      logError("[API] Error fetching product by slug:", error);
      res.status(500).json({ error: "Failed to fetch product" });
    }
  });

  // Auto-hide all products without images or with zero price (admin only)
  // Optional filter: "noimage" or "zeroprice" to only hide specific type
  app.post("/api/products/auto-hide-problematic", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const { filter } = req.body; // "noimage" | "zeroprice" | undefined (both)
      const products = await storage.getProducts();
      let hiddenNoImage = 0;
      let hiddenZeroPrice = 0;
      let skippedOverride = 0;
      
      for (const product of products) {
        if ((product as any).isHidden === true) continue;
        if ((product as any).autoHideOverride === true) {
          skippedOverride++;
          continue;
        }
        if ((product as any).preorderEnabled === true) continue;
        
        // Check for issues
        const url = product.imageUrl || "";
        const hasNoRealImage = !url || 
          url === "" || 
          url === "/placeholder.svg" ||
          url.startsWith("/attached_assets/") ||
          url.startsWith("/1c_uploads/") ||
          (!url.startsWith("https://storage.yandexcloud.net/") && !url.startsWith("http"));
        const hasZeroPrice = !product.price || product.price <= 0;
        
        // Apply filter if specified
        let shouldHide = false;
        if (filter === "noimage" && hasNoRealImage) {
          shouldHide = true;
        } else if (filter === "zeroprice" && hasZeroPrice) {
          shouldHide = true;
        } else if (!filter && (hasNoRealImage || hasZeroPrice)) {
          shouldHide = true;
        }
        
        if (shouldHide) {
          await storage.updateProduct(product.id, { isHidden: true } as any);
          // Add small delay to avoid YDB resource exhaustion
          await new Promise(resolve => setTimeout(resolve, 50));
          if (hasNoRealImage) hiddenNoImage++;
          if (hasZeroPrice && !hasNoRealImage) hiddenZeroPrice++;
          logInfo(`[AutoHide] Hidden product "${product.name}" (noImage=${hasNoRealImage}, zeroPrice=${hasZeroPrice})`);
        }
      }
      
      logInfo(`[AutoHide] Hidden ${hiddenNoImage} products without images, ${hiddenZeroPrice} products with zero price, skipped ${skippedOverride} with override`);
      res.json({ 
        success: true, 
        hiddenNoImage, 
        hiddenZeroPrice, 
        skippedOverride,
        total: hiddenNoImage + hiddenZeroPrice
      });
    } catch (error) {
      logError("[AutoHide] Error:", error);
      res.status(500).json({ error: "Failed to auto-hide products" });
    }
  });

  // Admin maintenance: cache flush, duplicate detection, bulk delete (server/routes/product-maintenance.ts)
  registerProductMaintenanceRoutes(app, requireAdminOrApiKey);

  // Hide/show product (admin only)
  app.post("/api/products/:id/hide", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const id = parseInt(req.params.id);
      const { hidden } = req.body;
      
      // Get current product to check if it has issues
      const product = await storage.getProduct(id);
      if (!product) {
        return res.status(404).json({ error: "Product not found" });
      }
      
      const updateData: any = { isHidden: hidden };
      
      // Check if product has issues (no image, zero price, or zero stock)
      const url = product.imageUrl || "";
      const hasNoRealImage = !url || 
        url === "" || 
        url === "/placeholder.svg" ||
        url.startsWith("/attached_assets/") ||
        url.startsWith("/1c_uploads/") ||
        (!url.startsWith("https://storage.yandexcloud.net/") && !url.startsWith("http"));
      const hasZeroPrice = !product.price || product.price <= 0;
      const hasZeroStock = !product.stock || product.stock <= 0;
      const hasIssues = hasNoRealImage || hasZeroPrice || hasZeroStock;
      
      if (!hidden) {
        // Admin is SHOWING the product - set inStock=true so public API shows it
        // и ВСЕГДА защищаем его от автопрятания (1С-синк, auto-hide проблемных):
        // показанный руками товар скрывается только вручную.
        updateData.inStock = true;
        updateData.autoHideOverride = true;
        logInfo(`[Admin] Product ${id} shown with autoHideOverride (issues: noImage=${hasNoRealImage}, zeroPrice=${hasZeroPrice}, zeroStock=${hasZeroStock}, hasIssues=${hasIssues})`);
      } else {
        // Admin is HIDING the product - remove override and set inStock=false
        updateData.autoHideOverride = false;
        updateData.inStock = false;
      }
      
      await storage.updateProduct(id, updateData);
      
      logInfo(`[Admin] Product ${id} ${hidden ? 'hidden' : 'shown'}`);
      res.json({ success: true, id, hidden, autoHideOverride: updateData.autoHideOverride });
    } catch (error) {
      logError("[Admin] Error hiding product:", error);
      res.status(500).json({ error: "Failed to update product visibility" });
    }
  });

  // Get hidden products (admin only)
  app.get("/api/products/hidden", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const products = await storage.getProducts();
      const hiddenProducts = products.filter((p: any) => p.isHidden === true);
      logInfo(`[Admin] Found ${hiddenProducts.length} hidden products out of ${products.length} total`);
      res.json({ products: hiddenProducts, total: hiddenProducts.length });
    } catch (error) {
      logError("[Admin] Error getting hidden products:", error);
      res.status(500).json({ error: "Failed to get hidden products" });
    }
  });

  // Get products without images (admin only)
  app.get("/api/products/no-image", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const products = await storage.getProducts();
      const noImageProducts = products.filter((p: any) => {
        const url = p.imageUrl || "";
        // No image, empty, placeholder, or local path (not from storage)
        return !url || 
               url === "" || 
               url === "/placeholder.svg" ||
               url.startsWith("/attached_assets/") ||
               url.startsWith("/1c_uploads/") ||
               (!url.startsWith("https://storage.yandexcloud.net/") && !url.startsWith("http"));
      });
      logInfo(`[Admin] Found ${noImageProducts.length} products without proper images`);
      res.json({ products: noImageProducts, total: noImageProducts.length });
    } catch (error) {
      logError("[Admin] Error getting products without images:", error);
      res.status(500).json({ error: "Failed to get products without images" });
    }
  });

  // Get products with zero or negative price (admin only)
  app.get("/api/products/zero-price", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const products = await storage.getProducts();
      const zeroPriceProducts = products.filter((p: any) => {
        const price = p.price || 0;
        return price <= 0;
      });
      logInfo(`[Admin] Found ${zeroPriceProducts.length} products with zero or negative price`);
      res.json({ products: zeroPriceProducts, total: zeroPriceProducts.length });
    } catch (error) {
      logError("[Admin] Error getting zero-price products:", error);
      res.status(500).json({ error: "Failed to get zero-price products" });
    }
  });

  // Admin products management (server/routes/admin-products.ts)
  registerAdminProductsRoutes(app, getAdminKey, processStockNotifications);

  // ============ END ADMIN PRODUCT MANAGEMENT ============

  // Regenerate product thumbnails: generate new _thumb.webp files AND update DB (protected)
  // Now generates thumbnails for ALL images in the product's images array (not just first two)
  app.post("/api/update-thumbnail-urls", async (req, res) => {
    const expectedKey = getAdminKey();
    if (!expectedKey) {
      logError("[Thumbnails] SYNC_API_KEY not configured");
      return res.status(503).json({ error: "Service misconfigured: SYNC_API_KEY required" });
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);
      const offset = parseInt(req.query.offset as string) || 0;
      const force = req.query.force === "true";
      logInfo(`[Thumbnails] Regenerating product thumbnails (limit: ${limit}, offset: ${offset}, force: ${force})...`);
      
      const products = await storage.getProducts();
      const bucketName = process.env.YANDEX_STORAGE_BUCKET_NAME || "bmg";
      
      const getThumbUrl = (url: string) => url.replace(/\.webp(\?|$)/i, '_thumb.webp$1');
      
      const needsThumb = (p: any) => {
        const hasWebp = p.imageUrl && p.imageUrl.includes('.webp');
        if (!hasWebp) return false;
        if (force) return true;
        const needsMain = !p.thumbnailUrl || p.thumbnailUrl === p.imageUrl || !p.thumbnailUrl.includes('_thumb');
        if (needsMain) return true;
        const webpImages = (p.images || []).filter((img: string) => img?.includes('.webp'));
        for (const img of webpImages) {
          const expectedThumb = getThumbUrl(img);
          if (!p.imageThumbnails || !p.imageThumbnails.includes(expectedThumb)) return true;
        }
        return false;
      };
      
      const toProcess = products.filter(needsThumb).slice(offset, offset + limit);
      const totalNeedingUpdate = products.filter(needsThumb).length;
      
      logInfo(`[Thumbnails] ${totalNeedingUpdate} products need thumbnails, processing ${toProcess.length} from offset ${offset}`);
      
      let generated = 0;
      let failed = 0;
      let thumbsCreated = 0;
      
      const generateThumb = async (url: string, width: number = 800): Promise<{ thumbKey: string; thumbUrl: string } | null> => {
        const urlMatch = url.match(/\/bmg\/(.+?)(\?|$)/);
        if (!urlMatch) return null;
        const sourceKey = urlMatch[1];
        const thumbKey = sourceKey.replace(/\.webp$/i, '_thumb.webp');
        const imageBuffer = await downloadBinaryFromYandexStorage(sourceKey);
        if (!imageBuffer) return null;
        const thumbBuffer = await sharp(imageBuffer)
          .resize(width, null, { withoutEnlargement: true })
          .webp({ quality: 100 })
          .toBuffer();
        const thumbFilename = thumbKey.replace('products/', '');
        await uploadToYandexStorage(thumbBuffer, thumbFilename, 'image/webp');
        const thumbUrl = `https://storage.yandexcloud.net/${bucketName}/${thumbKey}`;
        return { thumbKey, thumbUrl };
      };
      
      for (const product of toProcess) {
        try {
          const updateData: any = {};
          
          const needsMain = force || !product.thumbnailUrl || product.thumbnailUrl === product.imageUrl || !product.thumbnailUrl.includes('_thumb');
          if (needsMain) {
            const result = await generateThumb(product.imageUrl);
            if (result) {
              updateData.thumbnailUrl = result.thumbUrl;
              thumbsCreated++;
              logInfo(`[Thumbnails] Main OK: ${product.name?.slice(0, 40)}`);
            }
          }
          
          const allImages: string[] = product.images || [];
          const webpImages = allImages.filter((img: string) => img?.includes('.webp'));
          
          if (webpImages.length > 0) {
            const existingThumbs: string[] = product.imageThumbnails || [];
            const newThumbs: string[] = [...existingThumbs];
            
            for (let i = 0; i < webpImages.length; i++) {
              const img = webpImages[i];
              const expectedThumb = getThumbUrl(img);
              const alreadyExists = newThumbs.some(t => t === expectedThumb);
              
              if (force || !alreadyExists) {
                const result = await generateThumb(img);
                if (result) {
                  if (!newThumbs.includes(result.thumbUrl)) {
                    newThumbs.push(result.thumbUrl);
                  }
                  thumbsCreated++;
                  
                  if (i === 1) {
                    updateData.hoverThumbnailUrl = result.thumbUrl;
                  }
                  
                  logInfo(`[Thumbnails] Image ${i + 1}/${webpImages.length} OK: ${product.name?.slice(0, 30)}`);
                }
              }
            }
            
            if (newThumbs.length > existingThumbs.length || force) {
              updateData.imageThumbnails = newThumbs;
            }
          }
          
          if (Object.keys(updateData).length > 0) {
            await storage.updateProduct(product.id, updateData);
            generated++;
          }
          
        } catch (err: any) {
          logError(`[Thumbnails] Failed for ${product.name}: ${err.message}`);
          failed++;
        }
      }
      
      const remaining = Math.max(0, totalNeedingUpdate - offset - limit);
      if (generated > 0) storage.clearCache();
      
      logInfo(`[Thumbnails] Batch done: ${generated} products updated, ${thumbsCreated} thumbnails created, ${failed} failed, ~${remaining} remaining`);
      res.json({
        success: true,
        message: `Regenerated thumbnails for ${generated} products (${thumbsCreated} thumbnails created)`,
        details: { generated, thumbsCreated, failed, remaining, nextOffset: offset + limit, hint: remaining > 0 ? `Run again with offset=${offset + limit}` : "All done!" }
      });
      
    } catch (error) {
      logError("[Thumbnails] Error:", error);
      res.status(500).json({ error: "Update failed", details: String(error) });
    }
  });

  // Fix thumbnailUrl: replace .jpg with .webp for all products
  app.post("/api/fix-thumbnail-urls", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Fix Thumbnails] Starting to fix .jpg thumbnailUrls -> .webp...");
      
      const products = await storage.getProducts();
      let updated = 0;
      let skipped = 0;
      
      for (const product of products) {
        // Check if thumbnailUrl contains .jpg or .jpeg
        if (product.thumbnailUrl && /\.(jpg|jpeg)(\?|$)/i.test(product.thumbnailUrl)) {
          // Replace .jpg/.jpeg with .webp
          const newThumbnailUrl = product.thumbnailUrl.replace(/\.(jpg|jpeg)/i, '.webp');
          
          await storage.updateProduct(product.id, { 
            thumbnailUrl: newThumbnailUrl 
          } as any);
          
          logInfo(`[Fix Thumbnails] Fixed: ${product.name?.slice(0, 40)} | ${product.thumbnailUrl?.slice(-50)} -> .webp`);
          updated++;
          
          // Throttle to prevent YDB overload
          if (updated % 10 === 0) {
            await new Promise(r => setTimeout(r, 100));
          }
        } else {
          skipped++;
        }
      }
      
      logInfo(`[Fix Thumbnails] Complete: ${updated} fixed, ${skipped} skipped`);
      storage.clearCache();
      
      res.json({
        success: true,
        message: `Fixed ${updated} thumbnail URLs (.jpg -> .webp)`,
        details: { updated, skipped, total: products.length }
      });
      
    } catch (error) {
      logError("[Fix Thumbnails] Error:", error);
      res.status(500).json({ error: "Fix failed", details: String(error) });
    }
  });

  // Backfill product categories based on SKU and name (protected)
  app.post("/api/backfill-categories", async (req, res) => {
    const expectedKey = getAdminKey();
    
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      logInfo(`[Categories] Auth failed`);

      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Categories] Starting category backfill...");
      
      const products = await storage.getProducts();
      let updated = 0;
      const categoryStats: Record<string, number> = {};
      const unrecognized: Array<{id: number, name: string, sku: string}> = [];
      
      for (const product of products) {
        const sku = product.sku || "";
        const name = product.name || "";
        
        const { category, subcategory } = mapProductCategory(sku, name);
        const onSale = isOnSale(name, product.price);
        
        // SKIP products already in SALE category (manually assigned, preserve them)
        if (product.category === "sale") {
          categoryStats["sale/Распродажа"] = (categoryStats["sale/Распродажа"] || 0) + 1;
          continue;
        }
        
        // Only update if category changed or onSale status
        if (product.category !== category || product.subcategory !== subcategory || product.onSale !== onSale) {
          const oldCat = `${product.category}/${product.subcategory || "none"}`;
          const newCat = `${category}/${subcategory || "none"}`;
          logInfo(`[Categories] UPDATING ${product.id} (${product.sku}): ${oldCat} -> ${newCat}`);
          
          await storage.updateProduct(product.id, { 
            category,
            subcategory,
            onSale
          } as any);
          await throttle(); // Prevent YDB overload
          
          updated++;
        }
        
        // Stats
        const key = `${category}/${subcategory || "none"}`;
        categoryStats[key] = (categoryStats[key] || 0) + 1;
        
        // Track unrecognized products (in 1C Import category)
        if (category === "1C Import") {
          unrecognized.push({ id: product.id, name: product.name, sku: product.sku || "" });
        }
      }
      
      logInfo(`[Categories] Complete: ${updated} products updated`);
      storage.clearCache();
      
      // Clear TanStack Query cache on frontend might be needed, but server-side cache is handled
      logInfo("[Cache] Cleared all cached data via storage.clearCache()");
      
      res.json({
        success: true,
        message: `Updated ${updated} product categories`,
        details: { updated, total: products.length, stats: categoryStats, unrecognized }
      });
      
    } catch (error) {
      logError("[Categories] Error:", error);
      res.status(500).json({ error: "Backfill failed", details: String(error) });
    }
  });

  // Backfill images - initialize images array from imageUrl for existing products
  app.post("/api/backfill-images", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Images] Starting images backfill...");
      
      const products = await storage.getProducts();
      let updated = 0;
      
      for (const product of products) {
        // If images is empty or undefined, initialize from imageUrl
        const currentImages = (product as any).images as string[] | null;
        if (!currentImages || currentImages.length === 0) {
          if (product.imageUrl) {
            await storage.updateProduct(product.id, { 
              images: [product.imageUrl]
            } as any);
            await throttle(); // Prevent YDB overload
            updated++;
            logInfo(`[Images] Initialized images for product ${product.id}: [${product.imageUrl}]`);
          }
        }
      }
      
      storage.clearCache();
      logInfo(`[Images] Complete: ${updated} products updated`);
      
      res.json({
        success: true,
        message: `Initialized images array for ${updated} products`,
        details: { updated, total: products.length }
      });
      
    } catch (error) {
      logError("[Images] Error:", error);
      res.status(500).json({ error: "Backfill failed", details: String(error) });
    }
  });

  // Move specific products to SALE category (one-time migration)
  app.post("/api/move-to-sale", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    try {
      logInfo("[SALE] Starting move to SALE category...");
      
      // Keywords from 1C SALE group (from screenshots)
      const saleKeywords = [
        "бини_детская", "бини детская",
        "электроника",
        "тетрис",
        "тамагочи",
        "кассета",
        "денди",
        "маска мэнгу", "ts01 маска",
        "кибер самурай", "(самурай)",
        "футболка.*душнила",
        "девочка с зонтом",
        "cyber hare",
        "facepalm",
        "rayden",
        "fleece 1/4 zip", "fleece.*zip",
        "killer cat",
        "90-е",
        "l/01",
        "free 01", "free.01", "free 01",
        "3-х(б/н) bmg", "3-х.*б/н.*bmg",
        "zip-худи", "zip худи",
        "(logo)", "\"logo\"",
        "\"bmg\" 01", "bmg\" 01",
        "тула белая", "тула.*2-х",
        "футболка.*демон"
      ];
      
      const products = await storage.getProducts();
      logInfo(`[SALE] Total products to check: ${products.length}`);
      let updated = 0;
      const movedProducts: string[] = [];
      
      for (const product of products) {
        const nameLower = (product.name || "").toLowerCase();
        
        // Debug: log products with sale-related keywords
        if (nameLower.includes("бини") || nameLower.includes("электроник") || nameLower.includes("тетрис")) {
          logInfo(`[SALE] Checking: ${product.name} | category: ${product.category}`);
        }
        
        // Check if product matches any SALE keyword
        let matchesSale = false;
        for (const keyword of saleKeywords) {
          if (keyword.includes(".*")) {
            // Regex pattern
            const regex = new RegExp(keyword, "i");
            if (regex.test(nameLower)) {
              matchesSale = true;
              break;
            }
          } else if (nameLower.includes(keyword.toLowerCase())) {
            matchesSale = true;
            break;
          }
        }
        
        if (matchesSale && product.category !== "sale") {
          logInfo(`[SALE] Moving to SALE: ${product.name}`);
          await storage.updateProduct(product.id, {
            category: "sale",
            subcategory: "Распродажа",
            onSale: true
          });
          movedProducts.push(product.name);
          updated++;
          await throttle();
        }
      }
      
      logInfo(`[SALE] Moved ${updated} products to SALE category`);
      res.json({ 
        success: true, 
        message: `Moved ${updated} products to SALE`,
        products: movedProducts
      });
    } catch (error) {
      logError("[SALE] Error:", error);
      res.status(500).json({ error: "Failed to move products to SALE" });
    }
  });

  // Backfill colors from product names
  app.post("/api/backfill-colors", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Colors] Starting color backfill...");
      
      const { extractColorFromName } = await import("./categoryMapper");
      const products = await storage.getProducts();
      let updated = 0;
      const colorStats: Record<string, number> = {};
      
      for (const product of products) {
        const extractedColor = extractColorFromName(product.name);
        const currentColor = (product as any).color;
        
        if (extractedColor && currentColor !== extractedColor) {
          await storage.updateProduct(product.id, { color: extractedColor, skipCacheClear: true } as any);
          await throttleBulk(); // Use shorter delay for bulk operations
          updated++;
          colorStats[extractedColor] = (colorStats[extractedColor] || 0) + 1;
          logInfo(`[Colors] ${product.id}: "${currentColor || 'null'}" -> "${extractedColor}"`);
        }
      }
      
      storage.clearCache(); // Clear cache once at the end
      logInfo(`[Colors] Complete: ${updated} products updated`);
      
      res.json({
        success: true,
        message: `Updated colors for ${updated} products`,
        details: { updated, total: products.length, colorStats }
      });
      
    } catch (error) {
      logError("[Colors] Error:", error);
      res.status(500).json({ error: "Backfill failed", details: String(error) });
    }
  });

  // Backfill sizes from product names
  app.post("/api/backfill-sizes", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Sizes] Starting sizes backfill...");
      
      const { extractSizesFromName } = await import("./categoryMapper");
      const products = await storage.getProducts();
      let updated = 0;
      const sizeStats: Record<string, number> = {};
      
      for (const product of products) {
        const extractedSizes = sanitizeSizes(extractSizesFromName(product.name));
        const currentSizes = product.sizes || [];
        
        // Update if we found sizes and they're different from current
        if (extractedSizes.length > 0 && JSON.stringify(extractedSizes.sort()) !== JSON.stringify(currentSizes.sort())) {
          await storage.updateProduct(product.id, { sizes: extractedSizes, skipCacheClear: true } as any);
          await throttleBulk(); // Use shorter delay for bulk operations
          updated++;
          for (const size of extractedSizes) {
            sizeStats[size] = (sizeStats[size] || 0) + 1;
          }
          logInfo(`[Sizes] ${product.id} "${product.name}": [${currentSizes.join(', ')}] -> [${extractedSizes.join(', ')}]`);
        }
      }
      
      storage.clearCache(); // Clear cache once at the end
      logInfo(`[Sizes] Complete: ${updated} products updated`);
      
      res.json({
        success: true,
        message: `Updated sizes for ${updated} products`,
        details: { updated, total: products.length, sizeStats }
      });
      
    } catch (error) {
      logError("[Sizes] Error:", error);
      res.status(500).json({ error: "Backfill failed", details: String(error) });
    }
  });

  // Sync in_stock field with isHidden for existing products
  app.post("/api/backfill-stock", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Backfill Stock] Starting in_stock sync...");
      const products = await storage.getProducts();
      let updated = 0;
      
      for (const product of products) {
        // If product is hidden, set in_stock to false
        // This syncs in_stock with isHidden for older products
        const shouldBeOutOfStock = (product as any).isHidden === true;
        const currentInStock = (product as any).inStock;
        
        // Only update if they're out of sync
        if (shouldBeOutOfStock && currentInStock !== false) {
          await storage.updateProduct(product.id, { inStock: false } as any);
          updated++;
          logInfo(`[Backfill Stock] Set in_stock=false for "${product.name}"`);
          await new Promise(r => setTimeout(r, 150)); // Throttle
        }
      }
      
      // Clear cache after bulk update
      storage.clearCache();
      
      logInfo(`[Backfill Stock] Updated ${updated} products`);
      res.json({
        success: true,
        message: `Synced in_stock for ${updated} products`,
        details: { updated, total: products.length }
      });
      
    } catch (error) {
      logError("[Backfill Stock] Error:", error);
      res.status(500).json({ error: "Backfill failed", details: String(error) });
    }
  });

  // One-time cleanup: remove garbage 1C artifact sizes (0-stock non-standard sizes like sock sizes)
  app.post("/api/admin/cleanup-product-sizes", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const products = await storage.getProducts();
      let updated = 0;
      const changes: string[] = [];

      for (const product of products) {
        const currentSizes: string[] = (product as any).sizes || [];
        const sizeStock: Record<string, number> = (product as any).sizeStock || {};
        if (currentSizes.length === 0) continue;

        const cleanSizes = sanitizeSizes(currentSizes.filter(size => {
          const canonSize = canonicalizeSizeKey(size);
          const stock = sizeStock[canonSize] ?? sizeStock[size] ?? 0;
          if (stock > 0) return true;
          // Stock = 0: keep only standard clothing sizes (XS, S, M, L, XL, XXL, XXXL, etc.)
          return STANDARD_CLOTHING_SIZES.has(canonSize.toUpperCase()) ||
                 STANDARD_CLOTHING_SIZES.has(size.toUpperCase());
        }));

        if (cleanSizes.length !== currentSizes.length) {
          const removed = currentSizes.filter(s => !cleanSizes.includes(s));
          changes.push(`"${product.name}": removed [${removed.join(', ')}]`);
          await storage.updateProduct(product.id, { sizes: cleanSizes, skipCacheClear: true } as any);
          updated++;
          if (updated % 10 === 0) await new Promise(r => setTimeout(r, 50));
        }
      }

      storage.clearCache();
      logInfo(`[CleanupSizes] Cleaned ${updated} products`, changes);
      return res.json({ success: true, updated, changes });
    } catch (error) {
      logError("[CleanupSizes] Error:", error);
      return res.status(500).json({ error: String(error) });
    }
  });

  // Update sizes from offers.xml (for clothing items with S, M, L, XL sizes)
  app.post("/api/update-sizes-from-offers", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[UpdateSizes] Starting sizes update from offers.xml...");
      
      // Download offers.xml from storage
      const offersXml = await downloadFromYandexStorage("products/offers.xml");
      if (!offersXml) {
        return res.status(404).json({ error: "offers.xml not found in storage" });
      }
      
      logInfo("[UpdateSizes] Downloaded offers.xml, parsing...");
      
      const parser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: "@_"
      });
      const offersData = parser.parse(offersXml);
      
      // Navigate to offers array
      const packages = offersData["КоммерческаяИнформация"]?.["ПакетПредложений"];
      const packagesArray = Array.isArray(packages) ? packages : (packages ? [packages] : []);
      
      let totalOffers = 0;
      const allProductSizes = new Map<string, Set<string>>();
      
      for (const pkg of packagesArray) {
        const offers = pkg["Предложения"]?.["Предложение"];
        if (!offers) continue;
        
        const offersArray = Array.isArray(offers) ? offers : [offers];
        totalOffers += offersArray.length;
        
        for (const offer of offersArray) {
          const offerId = offer["Ид"];
          if (!offerId) continue;
          
          const baseId = getBaseProductId(offerId);
          const size = extractSizeFromOffer(offer);
          
          if (baseId && size) {
            if (!allProductSizes.has(baseId)) {
              allProductSizes.set(baseId, new Set());
            }
            allProductSizes.get(baseId)!.add(size);
          }
        }
      }
      
      logInfo(`[UpdateSizes] Found ${totalOffers} offers, ${allProductSizes.size} products with sizes`);
      
      // Update products in database
      let updated = 0;
      const sizeStats: Record<string, number> = {};
      
      for (const [baseId, sizesSet] of allProductSizes) {
        const product = await storage.getProductByExternalId(baseId);
        if (product) {
          if (isStockSyncDisabled(product)) {
            logInfo(`[UpdateSizes] SKIP "${product.name}": размеры и остатки ведём вручную`);
            continue;
          }
          const sizes = sortSizes(Array.from(sizesSet));
          if (sizes.length > 0) {
            const currentSizes = product.sizes || [];
            if (JSON.stringify(sizes) !== JSON.stringify(currentSizes)) {
              logInfo(`[UpdateSizes] ${product.name}: [${currentSizes.join(', ')}] -> [${sizes.join(', ')}]`);
              await storage.updateProduct(product.id, { sizes, skipCacheClear: true } as any);
              await throttleBulk(); // Use shorter delay for bulk operations
              updated++;
              for (const size of sizes) {
                sizeStats[size] = (sizeStats[size] || 0) + 1;
              }
            }
          }
        }
      }
      
      storage.clearCache();
      logInfo(`[UpdateSizes] Complete: ${updated} products updated`);
      
      res.json({
        success: true,
        message: `Updated sizes for ${updated} products from offers.xml`,
        details: { 
          updated, 
          totalOffers,
          productsWithSizes: allProductSizes.size,
          sizeStats 
        }
      });
      
    } catch (error) {
      logError("[UpdateSizes] Error:", error);
      res.status(500).json({ error: "Update sizes failed", details: String(error) });
    }
  });

  // Update stock from offers.xml (manual sync)
  app.post("/api/update-stock-from-offers", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[UpdateStock] Starting stock update from offers.xml...");
      
      const offersXml = await downloadFromYandexStorage("products/offers.xml");
      if (!offersXml) {
        return res.status(404).json({ error: "offers.xml not found in storage" });
      }
      
      logInfo("[UpdateStock] Downloaded offers.xml, parsing...");
      
      const parser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: "@_"
      });
      const offersData = parser.parse(offersXml);
      
      const packages = offersData["КоммерческаяИнформация"]?.["ПакетПредложений"];
      const packagesArray = Array.isArray(packages) ? packages : (packages ? [packages] : []);
      
      let totalOffers = 0;
      let updated = 0;
      
      for (const pkg of packagesArray) {
        const offers = pkg["Предложения"]?.["Предложение"];
        if (!offers) continue;
        
        const offersArray = Array.isArray(offers) ? offers : [offers];
        totalOffers += offersArray.length;
        
        const priceTypesMap = buildPriceTypesMap(offersData);
        const productPrices = collectPricesFromOffers(offersArray, priceTypesMap);
        
        logInfo(`[UpdateStock] Processing ${productPrices.size} products...`);
        
        updated = await updateProductPricesFromOffers(productPrices);
      }
      
      storage.clearCache();
      
      logInfo(`[UpdateStock] Updated stock for ${updated} products`);
      
      res.json({
        success: true,
        message: `Updated stock for ${updated} products from offers.xml`,
        details: { updated, totalOffers }
      });
      
    } catch (error) {
      logError("[UpdateStock] Error:", error);
      res.status(500).json({ error: "Update stock failed", details: String(error) });
    }
  });

  // Delete all products from database (admin only)
  app.delete("/api/products/all", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      logInfo("[Admin] Deleting all products from database...");
      
      const products = await storage.getProducts();
      let deleted = 0;
      
      for (const product of products) {
        await storage.deleteProduct(product.id);
        await throttle(); // Prevent YDB overload
        deleted++;
      }
      
      storage.clearCache();
      logInfo(`[Admin] Deleted ${deleted} products`);
      
      res.json({
        success: true,
        message: `Deleted ${deleted} products from database`,
        deleted
      });
      
    } catch (error) {
      logError("[Admin] Error deleting products:", error);
      res.status(500).json({ error: "Delete failed", details: String(error) });
    }
  });

  // Считает видимые товары по под-подкатегориям (из тёплого in-memory кэша) и
  // добавляет `count` к каждой под-подкатегории, чтобы клиент мог скрывать
  // пустые разделы. Если кэш товаров холодный — ничего не добавляем (ответ
  // категорий не блокируем и не заставляем идти в YDB).
  function attachSubSubcategoryCounts(categories: Record<string, any>): Record<string, any> {
    if (!isProductsCacheWarm()) return categories;
    try {
      const index = buildCategoryIndex(categories);
      const counts = new Map<string, number>();
      const seenProductIds = new Set<number>();
      for (const cat of Object.values<any>(categories)) {
        const catSlug = cat?.slug;
        if (!catSlug) continue;
        const products = getCachedProductsByCategory(catSlug, 2000) as any[];
        for (const p of products) {
          const pid = Number(p.id || 0);
          if (!pid || seenProductIds.has(pid)) continue;
          seenProductIds.add(pid);
          for (const path of resolveProductCategoryPaths(p, index)) {
            if (path.subSubcategorySlug) {
              const key = `${path.categorySlug}/${path.subcategorySlug}/${path.subSubcategorySlug}`;
              counts.set(key, (counts.get(key) || 0) + 1);
            }
          }
        }
      }
      for (const cat of Object.values<any>(categories)) {
        for (const sub of (cat?.subcategories || [])) {
          for (const ss of (sub?.subSubcategories || [])) {
            // Кэш тёплый — для пустых разделов тоже проставляем count=0,
            // чтобы клиент мог их скрыть (undefined ≠ 0 в Navbar).
            ss.count = counts.get(`${cat.slug}/${sub.slug}/${ss.slug}`) ?? 0;
          }
        }
      }
    } catch { /* counts опциональны — не ломаем категории */ }
    return categories;
  }

  // Get categories list for navigation (dynamic from DB, fallback to hardcoded)
  app.get("/api/categories", async (req, res) => {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    try {
      const dynamicConfig = await storage.getPageSettings("site_config");
      if (dynamicConfig?.categories_data) {
        const cats = typeof dynamicConfig.categories_data === 'string' 
          ? JSON.parse(dynamicConfig.categories_data) 
          : dynamicConfig.categories_data;
        if (cats && Object.keys(cats).length > 0) {
          return res.json(attachSubSubcategoryCounts(normalizeCategories(cats)));
        }
      }
    } catch (e) {
      // fallback to hardcoded
    }
    res.json(CATEGORIES);
  });

  // Admin categories config (server/routes/categories-admin.ts)
  registerCategoriesAdminRoutes(app, getAdminKey);

  // CRITICAL: Need separate express.raw() for POST handler to ensure body is parsed correctly
  // The app.all() middleware parses body but Express may not preserve it across next() calls in all cases
  app.post("/api/1c-exchange", express.raw({ type: '*/*', limit: '500mb' }), async (req, res) => {
    if (!is1CSyncEnabled) {
      logInfo(`[1C] Sync disabled — rejecting POST request`);
      return res.status(403).send("failure\n1C sync is disabled");
    }
    
    const { type, mode, filename } = req.query;
    const bodySize = Buffer.isBuffer(req.body) ? req.body.length : 0;
    logInfo(`[1C EXCHANGE] POST Type: ${type}, Mode: ${mode}, Filename: ${filename}, BodySize: ${bodySize} bytes`);
    
    logInfo(`[1C DEBUG] POST request for mode: ${mode}`);

    // Handle file uploads for both catalog and sale types
    if ((type === "catalog" || type === "sale") && mode === "file") {
      const filenameStr = path.basename(filename as string);
      const isImage = /\.(jpg|jpeg|png|gif|webp)$/i.test(filenameStr);
      const fileBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      logInfo(`[1C FILE] Processing file: ${filenameStr}, isImage: ${isImage}, bodyLength: ${fileBody.length}`);
      if (isImage) {
        logInfo(`[1C IMAGE] *** RECEIVED: ${filenameStr}, bodySize: ${fileBody.length} ***`);
      } else {
        logInfo(`\n========== XML FILE RECEIVED ==========`);
        logInfo(`[1C XML] File: ${filenameStr}, size: ${fileBody.length}`);
        logInfo(`========================================\n`);
      }

      // Файл больше file_limit приходит несколькими запросами: копим фрагменты
      // в Object Storage, файл публикует следующий запрос 1С.
      const part = await accumulateOneCFilePart(type as string, String(filename), fileBody);
      if (part.error) {
        logError(`[1C FILE] Фрагмент файла ${filenameStr} не принят: ${part.error}`);
        return res.send(`failure\n${part.error}`);
      }
      logInfo(`[1C FILE] Принят фрагмент ${part.parts} файла ${filenameStr}: +${fileBody.length} Б (сборка ${part.bytes} Б)`);
      return res.send("success");
    }
    
    // Handle import for both catalog and sale types
    if ((type === "catalog" || type === "sale") && mode === "import") {
      // 1С может прислать XML и телом запроса, но тело режется шлюзом на больших
      // файлах. Если файл принят файлом (`mode=file`) в этой сессии — берём его
      // из хранилища: там гарантированно целая версия (см. flushPendingOneCFiles).
      let xmlData = req.body.toString();
      const xmlKey = filename ? path.basename(String(filename)) : "";
      const xmlPublishedAt = xmlKey ? recentlyPublishedOneCXml.get(xmlKey) : undefined;
      if (xmlPublishedAt && Date.now() - xmlPublishedAt < ONEC_XML_FRESH_MS) {
        const storedXml = await readStoredOneCXml(xmlKey);
        if (storedXml && storedXml.length > 0) {
          logInfo(`[1C XML] mode=import: использую склеенный файл ${xmlKey} (${storedXml.length} Б) вместо тела запроса (${xmlData.length} Б)`);
          xmlData = storedXml;
        }
      }
      
      // Save XML to Object Storage for debugging
      try {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filenameStr = typeof filename === 'string' ? filename : `import_${timestamp}.xml`;
        const s3Key = `xml_logs/${filenameStr.replace(/\//g, '_')}`;
        await uploadToYandexStorage(Buffer.from(xmlData), s3Key, 'application/xml');
        logInfo(`[1C] Saved XML to Object Storage: ${s3Key}`);
      } catch (xmlSaveErr) {
        logError(`[1C] Failed to save XML to storage:`, xmlSaveErr);
      }
      
      // Load existing files from Object Storage before parsing XML
      await loadExistingFilesFromStorage(true);
      
      const parser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: "@_",
        // Always treat Картинка as array even if there's only one
        isArray: (name: string) => {
          return name === "Картинка" || name === "Товар" || name === "Предложение" || 
                 name === "ЗначениеРеквизита" || name === "ЗначенияСвойства" || name === "ХарактеристикаТовара";
        }
      });
      
      try {
        const result = parser.parse(xmlData);
        logInfo(`[1C] Parsing XML for mode=import, filename: ${filename}`);
        
        // Basic CommerceML parsing logic
        const catalog = result?.["КоммерческаяИнформация"]?.["Классификатор"] || result?.["КоммерческаяИнформация"]?.["ПакетПредложений"];
        
        // Handle Products
        if (result?.["КоммерческаяИнформация"]?.["Каталог"]?.["Товары"]?.["Товар"]) {
          const items = result["КоммерческаяИнформация"]["Каталог"]["Товары"]["Товар"];
          const productsArray = Array.isArray(items) ? items : [items];
          
          let productsCreated = 0;
          let productsUpdated = 0;
          let productsFailed = 0;
          
          const allCachedProducts = await storage.getProducts();
          const cachedByExtId = new Map<string, any>();
          const cachedBySku = new Map<string, any>();
          const { normalizeProductName } = await import("./slugify");
          const cachedByNormName = new Map<string, any>();
          for (const p of allCachedProducts) {
            if ((p as any).externalId) cachedByExtId.set((p as any).externalId, p);
            if ((p as any).sku) cachedBySku.set((p as any).sku, p);
            const n = normalizeProductName((p as any).name);
            if (n.length >= 6) {
              const cur = cachedByNormName.get(n);
              if (!cur || ((cur as any).isHidden && !(p as any).isHidden)) cachedByNormName.set(n, p);
            }
          }
          
          for (const item of productsArray) {
            try {
              const externalId = item["Ид"];
              const name = item["Наименование"];
              const description = item["Описание"] || "";
              const sku = item["Артикул"] || "";
              
              if (!externalId || !name) {
                logWarn(`[1C] Skipping product without externalId or name`);
                productsFailed++;
                continue;
              }
              
              // Extract sizes and colors from properties if available
              let sizes: string[] = [];
              let colors: string[] = [];
              if (item["ЗначенияРеквизитов"]?.["ЗначениеРеквизита"]) {
                 const props = Array.isArray(item["ЗначенияРеквизитов"]["ЗначениеРеквизита"]) 
                   ? item["ЗначенияРеквизитов"]["ЗначениеРеквизита"] 
                   : [item["ЗначенияРеквизитов"]["ЗначениеРеквизита"]];
                 for (const prop of props) {
                   if (prop["Наименование"] === "Размер") sizes.push(prop["Значение"]);
                   if (prop["Наименование"] === "Цвет") colors.push(prop["Значение"]);
                 }
              }
              sizes = sanitizeSizes(sizes);

              // Image parsing - use Object Storage URL, parse ALL images
              // With isArray option, imgData should always be an array now
              const imgData = item["Картинка"];
              let allImages: string[] = [];
              const fallbackUrl = "/attached_assets/generated_images/oversized_black_t-shirt_streetwear.png";
              
              // DETAILED LOGGING FOR IMAGE DEBUGGING
              const imgDataCount = Array.isArray(imgData) ? imgData.length : (imgData ? 1 : 0);
              logInfo(`[1C IMG DEBUG] Product: ${name?.slice(0,40)}, imgData count: ${imgDataCount}, type: ${typeof imgData}, isArray: ${Array.isArray(imgData)}`);
              
              const extractPath = (img: any): string | null => {
                if (typeof img === 'string' && img.trim()) return img.trim();
                if (img && typeof img === 'object' && img["#text"]) return img["#text"];
                return null;
              };
              
              // imgData is now always an array due to isArray option
              if (Array.isArray(imgData)) {
                for (let i = 0; i < imgData.length; i++) {
                  const img = imgData[i];
                  const path = extractPath(img);
                  logInfo(`[1C IMG DEBUG]   [${i}] raw: ${JSON.stringify(img)?.slice(0,100)}, path: ${path?.slice(0,60)}`);
                  if (path) {
                    const url = getImageUrl(path, existingFilesCache);
                    logInfo(`[1C IMG DEBUG]   [${i}] url: ${url?.slice(0,80)}, isFallback: ${url === fallbackUrl}`);
                    if (url && url !== fallbackUrl) allImages.push(url);
                  }
                }
              } else if (imgData) {
                // Fallback for single value (shouldn't happen with isArray)
                const path = extractPath(imgData);
                logInfo(`[1C IMG DEBUG]   single raw: ${JSON.stringify(imgData)?.slice(0,100)}, path: ${path?.slice(0,60)}`);
                if (path) {
                  const url = getImageUrl(path, existingFilesCache);
                  logInfo(`[1C IMG DEBUG]   single url: ${url?.slice(0,80)}, isFallback: ${url === fallbackUrl}`);
                  if (url && url !== fallbackUrl) allImages.push(url);
                }
              }
              
              logInfo(`[1C IMG DEBUG] Result: ${allImages.length} valid images for ${name?.slice(0,30)}`);
              
              // Log if no images found
              if (allImages.length === 0) {
                logWarn(`[1C] WARNING: No images found for product ${name} (${sku}), imgData type: ${typeof imgData}, isArray: ${Array.isArray(imgData)}`);
              }
              
              const imageUrl = allImages.length > 0 ? allImages[0] : fallbackUrl;
              const thumbnailUrl = getThumbnailUrl(imageUrl);
              const images = allImages.length > 0 ? allImages : [fallbackUrl];
              const { category, subcategory } = mapProductCategory(sku, name);
              const onSale = isOnSale(name, 0);
              
              logInfo(`[1C] Processing: ${name} (SKU: ${sku}, extId: ${externalId}, images: ${images.length})`);
              
              const existing = cachedByExtId.get(externalId);
              const hasRealNewImages = allImages.length > 0 && !allImages.every(img => img.includes(fallbackUrl));
              
              if (!existing) {
                const existingBySku = sku ? cachedBySku.get(sku) : null;
                if (existingBySku) {
                  // Build update object - omit image fields if no real new images
                  const updateData: any = { externalId, name, description, category, subcategory, onSale, sizes, colors };
                  if (hasRealNewImages) {
                    updateData.imageUrl = imageUrl;
                    updateData.thumbnailUrl = thumbnailUrl;
                    updateData.images = images;
                  }
                  
                  logInfo(`[1C] SKU ${sku} already exists for product ${existingBySku.id}, updating by SKU instead. hasRealNewImages: ${hasRealNewImages}`);
                  await storage.updateProduct(existingBySku.id, updateData);
                  productsUpdated++;
                  await throttle(); // Prevent YDB overload
                } else {
                  const normName = normalizeProductName(name);
                  const existingByName = normName.length >= 6 ? cachedByNormName.get(normName) : null;
                  if (existingByName) {
                    // Same physical product under a new externalId — update in place
                    // instead of creating a duplicate (prevents -2/-3 slug clones).
                    const updateData: any = { externalId, name, description, category, subcategory, onSale, sizes, colors };
                    if (hasRealNewImages) {
                      updateData.imageUrl = imageUrl;
                      updateData.thumbnailUrl = thumbnailUrl;
                      updateData.images = images;
                    }
                    if (sku) updateData.sku = sku;
                    logInfo(`[1C] Same product by name "${name}" already exists (id ${existingByName.id}) — updating instead of creating`);
                    await storage.updateProduct(existingByName.id, updateData);
                    productsUpdated++;
                    await throttle(); // Prevent YDB overload
                  } else {
                    logInfo(`[1C] Creating new product: ${name} (${externalId})`);
                    const created1cV2 = await storage.createProduct({
                      externalId,
                      sku,
                      name,
                      description,
                      price: 0,
                      imageUrl,
                      thumbnailUrl,
                      images,
                      category,
                      subcategory,
                      onSale,
                      sizes,
                      colors,
                      color: extractColorFromName(name) || 'Default',
                      isNew: true,
                      badgeText: "NEW"
                    } as any);
                    enqueueNewProduct(created1cV2.id).catch(() => {});
                    productsCreated++;
                    await throttle(); // Prevent YDB overload
                  }
                }
              } else {
                // IMPORTANT: Only update images if we have REAL new images (not fallback)
                const hasRealNewImages = allImages.length > 0 && !allImages.every(img => img.includes(fallbackUrl));
                
                // Build update object - omit image fields if no real new images
                const updateData: any = { name, description, sku, category, subcategory, onSale, sizes, colors, skipCacheClear: true };
                if (hasRealNewImages) {
                  updateData.imageUrl = imageUrl;
                  updateData.thumbnailUrl = thumbnailUrl;
                  updateData.images = images;
                }
                
                logInfo(`[1C] Updating existing product: ${name} (${externalId}), hasRealNewImages: ${hasRealNewImages}, updateImages: ${hasRealNewImages}`);
                await storage.updateProduct(existing.id, updateData);
                productsUpdated++;
                await throttleBulk(); // Use shorter delay for bulk operations
              }
            } catch (itemErr: any) {
              logError(`[1C] Failed to process product:`, itemErr.message || itemErr);
              productsFailed++;
            }
          }
          
          logInfo(`[1C] Products import: ${productsCreated} created, ${productsUpdated} updated, ${productsFailed} failed`);
        }

        // Handle Offers (Prices + Sizes)
        if (result?.["КоммерческаяИнформация"]?.["ПакетПредложений"]?.["Предложения"]?.["Предложение"]) {
          const offers = result["КоммерческаяИнформация"]["ПакетПредложений"]["Предложения"]["Предложение"];
          const offersArray = Array.isArray(offers) ? offers : [offers];
          
          // Build price types map from XML header
          const priceTypesMap = buildPriceTypesMap(result);
          logInfo(`[1C] Price types found: ${Array.from(priceTypesMap.values()).join(', ') || 'none'}`);
          
          // Collect sizes and prices from offers (deduplicated by baseId)
          const productSizes = await processOffersSizes(offersArray);
          const productPrices = collectPricesFromOffers(offersArray, priceTypesMap);
          
          // Update prices (one update per product instead of per offer)
          await updateProductPricesFromOffers(productPrices);
          
          // Update sizes for products
          const sizesUpdated = await updateProductSizesFromOffers(productSizes, productPrices);
          logInfo(`[1C] Sizes updated for ${sizesUpdated} products`);
        }
        
        logInfo("[1C] Import successful");
        storage.clearCache(); // Clear cache once at the end
        return res.send("success");
      } catch (err) {
        logError("[1C] Import failed:", err);
        return res.send("failure\nError parsing XML");
      }
    }
    
    res.send("success");
  });

  // Serve 1C images
  app.get("/api/1c-images/*", (req, res) => {
    const filePath = (req.params as any)[0] || "";
    const fullPath = path.resolve(process.cwd(), "1c_uploads", filePath);
    if (fs.existsSync(fullPath)) {
      res.sendFile(fullPath);
    } else {
      res.status(404).send("Image not found");
    }
  });

  // Serve attached assets
  app.use("/attached_assets", express.static(path.resolve(process.cwd(), "attached_assets")));


    // Products with pagination support + Cache-Control
    app.get(api.products.list.path, async (req, res) => {
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const requestedLimit = parseInt(req.query.limit as string) || 24;
      // Публичный список отдаём не больше 200 товаров за раз: ответ на 500 и
      // больше товаров весит > 3.5 МБ, и платформа отвечает 502
      // (JobResponseTooLong), то есть поисковик получает ошибку сервера.
      const maxLimit = req.query.admin === "true" ? 5000 : 200;
      const limit = Math.min(maxLimit, Math.max(1, requestedLimit));
      const category = req.query.category as string | undefined;
      const subcategory = req.query.subcategory as string | undefined;
      const subSubcategory = req.query.subSubcategory as string | undefined;
      const onSale = req.query.sale === "true";
      const search = req.query.search as string | undefined;
      const minPrice = req.query.minPrice ? parseInt(req.query.minPrice as string) : undefined;
      const maxPrice = req.query.maxPrice ? parseInt(req.query.maxPrice as string) : undefined;
      const sizeFilter = req.query.size as string | undefined;
      const sortBy = req.query.sort as string | undefined;
      const artistSlugFilter = req.query.artistSlug as string | undefined;
      
      const allProducts = await storage.getProducts();
      const apiKey = req.headers["x-api-key"] as string;
      const isAdminRequest = req.query.admin === "true" && checkAdminKey(apiKey);
      
      let filtered = allProducts.filter(p => {
        if (!p.price || p.price <= 0) return false;
        if (!isAdminRequest && (p as any).isHidden) return false;
        const isPreorderProduct = (p as any).preorderEnabled === true;
        const hasOverride = (p as any).autoHideOverride === true;
        const stockQty = typeof (p as any).stock === 'number' ? (p as any).stock : 0;
        if (!isAdminRequest && (p as any).inStock === false && stockQty <= 0 && !isPreorderProduct && !hasOverride) return false;
        if (!isAdminRequest) {
          const url = p.imageUrl || (p.images && p.images[0]) || "";
          // Same logic as /api/products/no-image endpoint
          const hasNoRealImage = !url || 
            url === "" || 
            url === "/placeholder.svg" ||
            url.startsWith("/attached_assets/") ||
            url.startsWith("/1c_uploads/") ||
            (!url.startsWith("https://storage.yandexcloud.net/") && !url.startsWith("http"));
          if (hasNoRealImage) return false;
        }
        return true;
      });
      
      // Smart search filter with synonym expansion and relevance scoring.
      // Each concept has separate `triggers` (matched against query tokens) and
      // `productTerms` (matched against product text). This prevents generic roots
      // like "тёпл" in product descriptions from causing false positives.
      if (search && search.trim().length >= 2) {
        interface Concept {
          triggers: string[];    // substrings to match in query tokens
          productTerms: string[]; // substrings to match in product searchable text
        }
        const CONCEPTS: Concept[] = [
          // warmth — triggers are user-facing words; productTerms are specific materials
          {
            triggers: ["тёпл", "тепл", "warm", "winter", "зимн"],
            productTerms: ["флис", "fleece", "утепл", "шерст", "wool", "плюш", "начёс", "начес", "трёхнитк", "трехнитк", "3-х нитк", "3х нитк"],
          },
          {
            triggers: ["лёгк", "легк", "летн", "summer"],
            productTerms: ["хлопок", "cotton", "тонк", "лёгк", "легк"],
          },
          // categories
          { triggers: ["костюм", "suit", "комплект"], productTerms: ["костюм", "suit", "комплект"] },
          { triggers: ["толстовк", "худи", "hoodie"], productTerms: ["толстовк", "худи", "hoodie"] },
          { triggers: ["свитшот", "sweatshirt"], productTerms: ["свитшот", "sweatshirt"] },
          { triggers: ["футболк", "tshirt", "t-shirt"], productTerms: ["футболк", "tshirt", "t-shirt"] },
          { triggers: ["свитер", "sweater", "джемпер", "jumper", "кофт"], productTerms: ["свитер", "sweater", "джемпер", "jumper", "кофт"] },
          { triggers: ["штаны", "брюки", "джоггер", "jogger", "pants", "трек"], productTerms: ["штаны", "брюки", "джоггер", "jogger", "pants", "трек"] },
          { triggers: ["шорты", "shorts"], productTerms: ["шорты", "shorts"] },
          { triggers: ["носки", "носк", "socks"], productTerms: ["носки", "носк", "socks"] },
          { triggers: ["куртк", "jacket", "coat", "пальто", "плащ", "ветровк", "анорак"], productTerms: ["куртк", "jacket", "coat", "пальто", "плащ", "ветровк", "анорак"] },
          { triggers: ["платье", "dress"], productTerms: ["платье", "dress"] },
          { triggers: ["юбка", "skirt"], productTerms: ["юбка", "skirt"] },
          // style / fit
          { triggers: ["оверсайз", "oversized", "oversize", "широк", "свободн"], productTerms: ["оверсайз", "oversized", "oversize", "широк", "свободн"] },
          { triggers: ["базов", "basic", "classic", "класс"], productTerms: ["базов", "basic", "classic", "класс"] },
          { triggers: ["винтаж", "vintage", "retro", "ретро"], productTerms: ["винтаж", "vintage", "retro", "ретро"] },
          { triggers: ["спорт", "sport", "active"], productTerms: ["спорт", "sport", "active"] },
          { triggers: ["slim", "слим", "зауженн", "облегающ"], productTerms: ["slim", "слим", "зауженн", "облегающ"] },
          // colours
          { triggers: ["черн", "black"], productTerms: ["черн", "black"] },
          { triggers: ["бел", "white", "cream", "молочн", "айвор"], productTerms: ["бел", "white", "cream", "молочн", "айвор"] },
          { triggers: ["серый", "grey", "gray"], productTerms: ["серый", "серо", "grey", "gray"] },
          { triggers: ["красн", "малинов", "red"], productTerms: ["красн", "малинов", "red"] },
          { triggers: ["синий", "blue", "navy"], productTerms: ["синий", "синих", "blue", "navy"] },
          { triggers: ["зелён", "зелен", "хаки", "khaki", "olive", "олив"], productTerms: ["зелён", "зелен", "хаки", "khaki", "olive", "олив"] },
          { triggers: ["бежев", "beige", "кремов", "camel", "кэмел"], productTerms: ["бежев", "beige", "кремов", "camel", "кэмел"] },
          { triggers: ["розов", "pink"], productTerms: ["розов", "pink"] },
          { triggers: ["желт", "yellow"], productTerms: ["желт", "yellow"] },
          { triggers: ["оранж", "orange"], productTerms: ["оранж", "orange"] },
          { triggers: ["фиолет", "purple", "сирен", "лаванд"], productTerms: ["фиолет", "purple", "сирен", "лаванд"] },
          { triggers: ["коричн", "brown", "шоколад"], productTerms: ["коричн", "brown", "шоколад"] },
          // prints / art
          { triggers: ["принт", "print", "график", "рисунок"], productTerms: ["принт", "print", "график", "рисунок"] },
          { triggers: ["вышивк", "embroid", "вышит"], productTerms: ["вышивк", "embroid", "вышит"] },
          { triggers: ["полос", "stripe"], productTerms: ["полос", "stripe"] },
          { triggers: ["клетк", "plaid"], productTerms: ["клетк", "plaid"] },
        ];

        const MIN_TOKEN_LEN_FOR_REVERSE = 4;
        const SCORE_THRESHOLD = 0.5;

        const tokens = search.toLowerCase().trim().split(/\s+/);
        const activatedConcepts = new Set<number>();
        const rawTokensNotInGroups: string[] = [];

        for (const token of tokens) {
          let matched = false;
          CONCEPTS.forEach((concept, idx) => {
            if (concept.triggers.some(tr =>
              token.includes(tr) ||
              (token.length >= MIN_TOKEN_LEN_FOR_REVERSE && tr.includes(token))
            )) {
              activatedConcepts.add(idx);
              matched = true;
            }
          });
          if (!matched) rawTokensNotInGroups.push(token);
        }

        interface ScoredProduct { product: (typeof filtered)[0]; score: number }
        const scored: ScoredProduct[] = [];

        for (const p of filtered) {
          // Full text (incl. description) — used only for literal token matching
          const searchableText = [
            p.name, p.description, p.sku, p.category, p.subcategory, p.color
          ].filter(Boolean).join(' ').toLowerCase();

          // Structural text (no description) — used for concept/category matching
          // Excludes description so that cross-sell mentions ("подходит к худи") don't
          // cause a coat/dress to appear in hoodie search results.
          const structuralText = [
            p.name, p.sku, p.category, p.subcategory, p.color
          ].filter(Boolean).join(' ').toLowerCase();

          // All literal (non-concept) tokens must be present in product text
          if (!rawTokensNotInGroups.every(t => searchableText.includes(t))) continue;

          const totalConcepts = activatedConcepts.size;
          if (totalConcepts === 0) {
            scored.push({ product: p, score: 1 });
            continue;
          }

          let hits = 0;
          for (const idx of activatedConcepts) {
            if (CONCEPTS[idx].productTerms.some(term => structuralText.includes(term))) hits++;
          }

          const score = hits / totalConcepts;
          if (score >= SCORE_THRESHOLD) scored.push({ product: p, score });
        }

        if (activatedConcepts.size === 0) {
          filtered = filtered.filter(p => {
            const text = [p.name, p.description, p.sku, p.category, p.subcategory, p.color]
              .filter(Boolean).join(' ').toLowerCase();
            return tokens.every(t => text.includes(t));
          });
        } else {
          filtered = scored.sort((a, b) => b.score - a.score).map(s => s.product);
        }
      } else if (onSale) {
        filtered = filtered.filter(p => p.onSale === true);
      } else if (category) {
        const catLower = category.toLowerCase();
        filtered = filtered.filter(p => {
          if (p.category?.toLowerCase() === catLower) return true;
          const addCats: Array<{ category: string; subcategory: string; subSubcategory?: string }> = (p as any).additionalCategories || [];
          return addCats.some(ac => ac.category?.toLowerCase() === catLower);
        });
        if (subcategory) {
          const normalize = (s: string) => s.toLowerCase().trim().replace(/\s+/g, ' ');
          const decodedSub = normalize(decodeURIComponent(subcategory));
          const rawSub = normalize(subcategory);
          
          filtered = filtered.filter(p => {
            if (p.category?.toLowerCase() === catLower && p.subcategory) {
              const pSub = normalize(p.subcategory);
              if (pSub === decodedSub || pSub === rawSub) return true;
            }
            const addCats: Array<{ category: string; subcategory: string; subSubcategory?: string }> = (p as any).additionalCategories || [];
            return addCats.some(ac => {
              if (ac.category?.toLowerCase() !== catLower) return false;
              const ns = normalize(ac.subcategory || '');
              return ns === decodedSub || ns === rawSub;
            });
          });

          if (subSubcategory) {
            const decodedSubSub = normalize(decodeURIComponent(subSubcategory));
            const rawSubSub = normalize(subSubcategory);
            // Единый резолвер (shared/schema.ts) — матчим под-подкатегорию по
            // каноническому slug'у (как в sitemap.xml и bot-SSR), а не по сырой
            // строке названия. Конфиг категорий берём из кэша настроек.
            let subSubIndex: ReturnType<typeof buildCategoryIndex> | null = null;
            try {
              const cfg = await storage.getPageSettings("site_config");
              if (cfg?.categories_data) {
                const parsed = typeof cfg.categories_data === "string"
                  ? JSON.parse(cfg.categories_data)
                  : cfg.categories_data;
                subSubIndex = buildCategoryIndex(normalizeCategories(parsed));
              }
            } catch { /* конфиг недоступен — fallback ниже */ }
            const matchesSubSub = (p: any) => {
              if (subSubIndex) {
                return resolveProductCategoryPaths(p, subSubIndex).some((path) => {
                  const name = normalize(path.subSubcategoryName || '');
                  const slug = normalize(path.subSubcategorySlug || '');
                  return (name && (name === decodedSubSub || name === rawSubSub))
                    || (slug && (slug === decodedSubSub || slug === rawSubSub));
                });
              }
              // fallback: точное совпадение по названию (прежнее поведение)
              const pss = normalize((p as any).subSubcategory || '');
              if (pss && (pss === decodedSubSub || pss === rawSubSub)) return true;
              const addCats: Array<{ category: string; subcategory: string; subSubcategory?: string }> =
                (p as any).additionalCategories || [];
              return addCats.some((ac: any) => {
                const acss = normalize(ac?.subSubcategory || '');
                return acss && (acss === decodedSubSub || acss === rawSubSub);
              });
            };
            filtered = filtered.filter(p => matchesSubSub(p));
          }
        }
      }
      
      // Price range filter
      if (minPrice !== undefined && !isNaN(minPrice)) {
        filtered = filtered.filter(p => p.price && p.price >= minPrice);
      }
      if (maxPrice !== undefined && !isNaN(maxPrice)) {
        filtered = filtered.filter(p => p.price && p.price <= maxPrice);
      }
      
      // Size filter
      if (sizeFilter) {
        const sizes = sizeFilter.split(",").map(s => s.trim().toLowerCase());
        filtered = filtered.filter(p => {
          if (!p.sizes || p.sizes.length === 0) return false;
          return p.sizes.some(ps => sizes.includes(ps.toLowerCase()));
        });
      }

      // Artist filter
      if (artistSlugFilter) {
        filtered = filtered.filter(p => (p as any).artistSlug === artistSlugFilter);
      }
      
      // Sorting (default: newest first by id)
      switch (sortBy) {
        case "price_asc":
          filtered.sort((a, b) => (a.price || 0) - (b.price || 0));
          break;
        case "price_desc":
          filtered.sort((a, b) => (b.price || 0) - (a.price || 0));
          break;
        case "name_asc":
          filtered.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ru"));
          break;
        case "name_desc":
          filtered.sort((a, b) => (b.name || "").localeCompare(a.name || "", "ru"));
          break;
        default:
          filtered.sort((a, b) => (b.id || 0) - (a.id || 0));
          break;
      }

      const total = filtered.length;
    const totalPages = Math.ceil(total / limit);
    const offset = (page - 1) * limit;
    const products = filtered.slice(offset, offset + limit);
    
    res.set('Cache-Control', 'no-cache, no-store');
    
    res.json({
      products,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasMore: page < totalPages
      }
    });
  });

  app.get("/api/products/by-artist/:slug", async (req, res) => {
    try {
      const { slug } = req.params;
      if (!slug) return res.json([]);
      const products = await storage.getArtistProductsBySlug(slug);
      res.set("Cache-Control", "public, max-age=60");
      res.json(products);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Artists / tracks API (server/routes/artists.ts)
  registerArtistsRoutes(app, requireAdminOrApiKey);

  app.get("/api/products/by-ids", async (req, res) => {
    try {
      const idsParam = req.query.ids as string;
      if (!idsParam) {
        return res.json([]);
      }
      const ids = idsParam.split(",").map(Number).filter(n => !isNaN(n) && n > 0);
      const results = [];
      for (const id of ids) {
        const p = await storage.getProduct(id);
        if (p) {
          results.push({
            id: p.id,
            name: p.name,
            price: p.price,
            wholesalePrice: p.wholesalePrice,
            imageUrl: p.imageUrl,
            thumbnailUrl: p.thumbnailUrl,
            hoverThumbnailUrl: p.hoverThumbnailUrl,
            category: p.category,
            subcategory: p.subcategory,
            sizes: p.sizes,
            colors: p.colors,
            color: (p as any).color,
            isNew: p.isNew,
            badgeText: typeof (p as any).badgeText === 'string' ? (p as any).badgeText : null,
            stock: p.stock,
            images: p.images,
            artistSlug: (p as any).artistSlug || null,
            slug: p.slug,
            noSize: (p as any).noSize || false,
            sizeStock: (p as any).sizeStock || null,
            discountPercent: (p as any).discountPercent || null,
            fixedPrice: (p as any).fixedPrice || null,
            preorderEnabled: (p as any).preorderEnabled || false,
            preorderStatus: (p as any).preorderStatus || null,
            preorderShippingDate: (p as any).preorderShippingDate || null,
            wholesaleDiscountPercent: (p as any).wholesaleDiscountPercent || null,
          });
        }
      }
      res.set('Cache-Control', 'no-cache, no-store');
      res.json(results);
    } catch (error) {
      logError("[API] Error getting products by ids:", error);
      res.status(500).json({ message: "Failed to get products by ids" });
    }
  });

  app.get("/api/products/by-slug/:slug", async (req, res) => {
    const product = await storage.getProductBySlug(req.params.slug);
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    res.set('Cache-Control', 'no-cache, no-store');
    res.json(product);
  });

  app.get(api.products.get.path, async (req, res) => {
    const product = await storage.getProduct(Number(req.params.id));
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    res.set('Cache-Control', 'no-cache, no-store');
    res.json(product);
  });

  // Extract base model name from product name (without color/size info)
  // E.g. "Куртка Cosmonaut Long 101 (Черный)" -> "cosmonaut long"
  // E.g. "Куртка Cosmonaut 102 (Шоколад)" -> "cosmonaut"
  function extractBaseModel(name: string): string {
    // Remove common prefixes
    let cleaned = name.toLowerCase()
      .replace(/куртка\s*/gi, '')
      .replace(/["«»"]/g, '')
      .replace(/puffer\/aw-\d+/gi, '')
      .replace(/\([^)]*\)\s*$/g, '') // Remove trailing parentheses (color)
      .replace(/\d{3,}\s*$/g, '') // Remove trailing 3+ digit numbers (model codes like 101, 102)
      .replace(/\s+/g, ' ')
      .trim();
    
    // Extract key model identifier (e.g., "cosmonaut long" or "cosmonaut")
    const modelMatch = cleaned.match(/([a-zа-яё\s]+)/i);
    return modelMatch ? modelMatch[1].trim() : cleaned;
  }

  // Known colors list for detecting if parentheses contain color (not model)
  const KNOWN_COLORS = new Set([
    'черный', 'черные', 'черная', 'чёрный', 'чёрная', 'чёрные',
    'белый', 'белые', 'белая', 'серый', 'серые', 'серая',
    'красный', 'красные', 'красная', 'синий', 'синие', 'синяя', 'голубой', 'голубые', 'голубая',
    'зеленый', 'зеленые', 'зеленая', 'зелёный', 'зелёная', 'зелёные',
    'желтый', 'желтые', 'желтая', 'жёлтый', 'жёлтая', 'жёлтые',
    'оранжевый', 'оранжевые', 'оранжевая',
    'фиолетовый', 'фиолетовые', 'фиолетовая', 'розовый', 'розовые', 'розовая',
    'коричневый', 'коричневые', 'коричневая',
    'тёмно-коричневый', 'тёмно-коричневая', 'тёмно-коричневые',
    'темно-коричневый', 'темно-коричневая', 'темно-коричневые',
    'бежевый', 'бежевые', 'бежевая',
    'хаки', 'бордовый', 'бордовые', 'бордовая', 'песочный', 'песочные', 'песочная',
    'сиреневый', 'сиреневые', 'сиреневая', 'мокко',
    'молочный', 'молочные', 'молочная',
    'кэмел', 'персик', 'персиковый', 'персиковая', 'шоколад', 'шоколадный', 'шоколадная',
    'графит', 'графитовый', 'графитовая',
    'оливковый', 'оливковые', 'оливковая', 'вери пери', 'т.синий', 'темно-синий', 'тёмно-синий',
    'горчичный', 'горчичные', 'горчичная', 'лайм', 'лаймовый', 'лаймовая',
    'айсберг', 'камо', 'бодовый',
    'т.серый', 'т.серая', 'т.серые'
  ]);
  
  function isKnownColor(text: string): boolean {
    const normalized = text.toLowerCase().trim();
    if (KNOWN_COLORS.has(normalized)) return true;
    if (normalized.includes('/')) {
      const base = normalized.split('/')[0].trim();
      if (KNOWN_COLORS.has(base)) return true;
    }
    if (normalized.startsWith('тёмно-') || normalized.startsWith('темно-')) {
      return true;
    }
    return false;
  }

  // Extract model name from product name for variant matching
  // Supports multiple formats:
  // 1. "(Модель)" - parentheses (socks, sweatshirts)
  // 2. "«Модель»" - angle quotes (shorts)
  // 3. '"Модель"' - double quotes (pants, hoodies)
  // E.g. "Носки BOOOMERANGS (Туалетная Бумага N024) Белый" -> "туалетная бумага"
  // E.g. 'Брюки BMGBRAND "Sport" 101 (Черный)' -> "sport"
  // E.g. "Шорты BMGBRAND «ShortYou» SH024 (Голубой)" -> "shortyou"
  function extractModelName(name: string): string | null {
    // Strategy 1: Check quotes first "" and «» (jackets, pants, hoodies, shorts)
    // For products with MULTIPLE quoted parts, combine them all as model name
    // E.g. Куртка "puffer/AW-24" "Cosmonaut" 106 (Хаки) -> "puffer/aw-24 cosmonaut"
    const allDoubleQuotes: string[] = [];
    const dqRegex = /"([^"]+)"/g;
    let dqMatch;
    while ((dqMatch = dqRegex.exec(name)) !== null) {
      allDoubleQuotes.push(dqMatch[1]);
    }
    
    const allAngleQuotes: string[] = [];
    const aqRegex = /«([^»]+)»/g;
    let aqMatch;
    while ((aqMatch = aqRegex.exec(name)) !== null) {
      allAngleQuotes.push(aqMatch[1]);
    }
    
    const quotedParts = allDoubleQuotes.length > 0 ? allDoubleQuotes : allAngleQuotes;
    if (quotedParts.length > 0) {
      let model = quotedParts.map(p => p.toLowerCase().replace(/[&%]/g, '').trim()).join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (model && model.length >= 2) {
        // Include text modifiers from suffix after last quote (e.g. RFT, Softshel)
        // "Sport" 301 Softshel (Черный) -> suffix "301 Softshel" -> text mod "softshel"
        // "Sport" RFT 101 (Черный) -> suffix "RFT 101" -> text mod "rft"
        let lastQuoteEnd = -1;
        const dqr2 = /"([^"]+)"/g;
        let m2;
        while ((m2 = dqr2.exec(name)) !== null) lastQuoteEnd = m2.index + m2[0].length;
        const aqr2 = /«([^»]+)»/g;
        while ((m2 = aqr2.exec(name)) !== null) lastQuoteEnd = m2.index + m2[0].length;
        
        if (lastQuoteEnd > 0) {
          const rest = name.substring(lastQuoteEnd);
          const parenMatch = rest.match(/^([^(]*)\(/);
          const rawSuffix = (parenMatch ? parenMatch[1] : rest).replace(/["«»]/g, '').trim();
          if (rawSuffix) {
            const suffixWords = rawSuffix.split(/\s+/).filter(w => w.length > 0);
            const textMods = suffixWords.filter(w => !/\d/.test(w) && !isKnownColor(w));
            if (textMods.length > 0) {
              model = model + ' ' + textMods.join(' ').toLowerCase();
            }
          }
        }
        return model;
      }
    }
    
    // Strategy 2: Check underscore pattern (hats, bags)
    // Capture segments between BMGBRAND_ and color, keep only text segments (no digits)
    // E.g. "Шапка BMGBRAND_Бини_AW24 (Черный)" -> model "бини"
    // E.g. "Шапка BMGBRAND_Бини_Детская_B01-1 (Черный)" -> model "бини_детская"
    // E.g. "Шапка BMGBRAND_Классическая_CS01-1 (Черный)" -> model "классическая"
    const underscoreFullMatch = name.match(/BMGBRAND_(.+?)[\s(]/i);
    if (underscoreFullMatch) {
      const segments = underscoreFullMatch[1].split('_').filter(s => s.length > 0);
      const modelSegments = segments.filter(s => !/\d/.test(s));
      let model = modelSegments.join('_').toLowerCase().trim();
      if (model && model.length >= 2) {
        return model;
      }
    }
    
    // Strategy 3: Extract model from text before color parentheses (jacket pattern)
    // Only when the text contains Latin characters (SSH, SoftShell, VEL, Pilot, etc.)
    // E.g. "Куртка SoftShell SSH 2.0 (Черный) Б/П" -> "softshell ssh 2.0"
    // E.g. "Куртка BMGBRAND SSH 01 (черный)" -> "ssh 01"  
    // E.g. "Куртка Бомбер SoftShell SS/23 Pilot (Черный)" -> "бомбер softshell ss/23 pilot"
    // E.g. "Куртка Бомбер SS/25 Pilot Вельвет (Черный)" -> "бомбер ss/25 pilot вельвет"
    // Does NOT match: "Брюки BMGBRAND 90-е (Черные)" - no Latin model name after brand
    const firstParen = name.indexOf('(');
    if (firstParen > 0) {
      const beforeParen = name.substring(0, firstParen).trim();
      let modelPart = beforeParen
        .replace(/^(куртка|анорак|жилет|ветровка|футболка|свитшот|брюки|шорты|толстовка|носки|худи|лонгслив|поло|майка|рубашка|кепка|бейсболка|панама|свитер)\s+/i, '')
        .replace(/^(BMGBRAND|BOOOMERANGS|BMG)\s*/i, '')
        .replace(/(BMGBRAND|BOOOMERANGS|BMG)\s*/gi, '')
        .replace(/^(coach\s+jacket)\s*/i, '')
        .trim();
      
      if (modelPart && modelPart.length >= 3 && /[a-zA-Z]{2,}/.test(modelPart)) {
        let model = modelPart.toLowerCase()
          .replace(/[&%]/g, '')
          .replace(/\s+/g, ' ')
          .replace(/([a-z])(\d)/gi, '$1 $2')
          .replace(/(\d)([a-z])/gi, '$1 $2')
          .replace(/\s+/g, ' ')
          .trim();
        if (model && model.length >= 3) {
          const allParens = [...name.matchAll(/\(([^)]+)\)/g)];
          for (const pm of allParens) {
            const content = pm[1].trim();
            if (!isKnownColor(content) && content.length >= 2) {
              model = model + ' ' + content.toLowerCase();
            }
          }
          return model;
        }
      }
    }
    
    // Strategy 4a: Check nested parentheses first
    // E.g. "Футболка BMGBRAND (JDM (Subaru)) Oversize 2-х нитка Черный" -> "jdm (subaru)"
    // E.g. "Футболка BMGBRAND (JDM (Nissan 350Z )) Oversize 2-х нитка Черный" -> "jdm (nissan 350z)"
    // E.g. "Футболка BMGBRAND (JDM (GTR 33)) Oversize 2-х нитка Черный" -> "jdm (gtr 33)"
    const nestedParenMatch = name.match(/\(([^()]*\([^)]*\)[^)]*)\)/);
    if (nestedParenMatch) {
      const content = nestedParenMatch[1].trim();
      if (!isKnownColor(content)) {
        let model = content.toLowerCase()
          .replace(/\s+/g, ' ')
          .trim();
        if (model && model.length >= 2) {
          return model;
        }
      }
    }
    
    // Strategy 4: Check parentheses (socks pattern)
    const parenMatch = name.match(/\(([^)]+)\)/);
    if (parenMatch) {
      const content = parenMatch[1];
      
      if (isKnownColor(content)) {
        return null;
      }
      
      let model = content.toLowerCase()
        .replace(/[&%]/g, '')
        .replace(/№\s*(nk|gk|gr|n|g|r)?\s*0*\d+/gi, '')
        .replace(/\b(nk|gk|gr|n|g|r)\s*0*\d+\b/gi, '')
        .replace(/\bkids\s*\d*\b/gi, '')
        .replace(/v\.\d+/gi, '')
        .replace(/\b[a-z]\s+$/gi, '')
        .replace(/\bonesize\b/gi, '')
        .trim()
        .replace(/\s+/g, ' ');
      
      if (model && model.length >= 2) {
        // Check for print/design name AFTER closing parenthesis
        // E.g. "Футболка BMGBRAND (Oversize UR) Человечки Хаки" -> print = "Человечки"
        // The text after paren may have: <print_name> <color>
        // We need to include non-color words as part of the model
        const closingParenIdx = name.indexOf(')');
        if (closingParenIdx >= 0) {
          const afterParen = name.substring(closingParenIdx + 1).trim();
          if (afterParen) {
            // Remove stripe markers (Б/П, К/П, etc.) and parenthesized color groups like (черные) (Графит)
            const cleanAfter = afterParen
              .replace(/[БбКкЧчСсЗз]\/[ПпНн]/g, '')
              .replace(/\([^)]*\)/g, '')
              .trim();
            // Split into words, filter out known colors and size ranges to get print name
            const words = cleanAfter.split(/\s+/).filter(w => w.length > 0);
            const printWords = words.filter(w => {
              const stripped = w.replace(/[()]/g, '');
              if (isKnownColor(stripped)) return false;
              if (isKnownColor(w)) return false;
              if (/^\(?\d{2}[-\/]\d{2}\)?$/.test(w)) return false;
              if (/^\d+$/.test(w)) return false;
              if (/^[ОO]\/S$/i.test(w)) return false;
              return true;
            });
            if (printWords.length > 0) {
              const printName = printWords.join(' ').toLowerCase().trim();
              model = model + ' ' + printName;
            }
          }
        }
        return model;
      }
    }
    
    return null;
  }
  
  // Extract article/SKU pattern from name for matching variants
  // E.g. "Куртка BMGBRAND вельветовая VEL/01 (Песочный)" -> "VEL/01"
  // E.g. "Брюки BMGBRAND "Sport" 101 (Черный)" -> "101"
  // E.g. "Шорты BMGBRAND «ShortYou» SH024 (Голубой)" -> "SH024"
  // E.g. "Шапка BMGBRAND_Бини_AW24 (Черный)" -> "AW24"
  // E.g. "Шапка BMGBRAND_Классическая_CS01-1 (Черный)" -> "CS01" (base without color suffix)
  function extractArticleCode(name: string): string | null {
    // Check if product has multiple quoted parts (e.g. "puffer/AW-24" "Cosmonaut" 106)
    // In that case, the trailing number is a color code, not an article
    const dqCount = (name.match(/"[^"]+"/g) || []).length;
    const aqCount = (name.match(/«[^»]+»/g) || []).length;
    const hasMultipleQuotedParts = dqCount > 1 || aqCount > 1;
    
    // Pattern 1: Underscore format - extract from BRAND_Model_Article pattern
    // E.g. "Шапка BMGBRAND_Бини_AW24 (Черный)" -> "AW24"
    // E.g. "Шапка BMGBRAND_Классическая_CS01-1 (Черный)" -> "CS01" (strip -1, -2 suffix)
    const underscoreMatch = name.match(/BMGBRAND_[^_]+_([A-Z0-9][\w\-]*)/i);
    if (underscoreMatch) {
      let articlePart = underscoreMatch[1].split(/\s+/)[0];
      articlePart = articlePart.replace(/-\d+$/, '');
      return articlePart.toUpperCase();
    }
    
    // Pattern 2: VEL/01, SS/25 etc (with slash, OUTSIDE quotes only)
    // Skip if inside quotes to avoid matching "puffer/AW-24" as article
    const nameWithoutQuotes = name.replace(/"[^"]*"/g, '').replace(/«[^»]*»/g, '');
    const slashPattern = nameWithoutQuotes.match(/\b([A-Z]{2,}[\/]\d+)\b/i);
    if (slashPattern) return slashPattern[1].toUpperCase();
    
    // Pattern 3: N024, G024 etc after parentheses or standalone
    // E.g. "Панама BMGBRAND (Тактик) N024 Черная" -> "N024"
    const parenArticleMatch = name.match(/\)\s*([A-Z]\d{2,3})\b/i);
    if (parenArticleMatch) return parenArticleMatch[1].toUpperCase();
    
    // Pattern 4: SH024, BN201 etc (letters + numbers, at least 2 letters, OUTSIDE quotes)
    const letterNumPattern = nameWithoutQuotes.match(/\b([A-Z]{2,}\d{2,})\b/i);
    if (letterNumPattern) return letterNumPattern[1].toUpperCase();
    
    // Pattern 5: Standalone number after model name "Sport" 101 -> 101
    // Also handles "Sport" RFT 101 or "Sport" 301 Softshel
    // Skip for products with multiple quoted parts (number is color code, not article)
    if (!hasMultipleQuotedParts) {
      // First try: number right after quote
      const numPattern = name.match(/[»"]\s*(\d{2,3})\s*(?:\(|$)/);
      if (numPattern) return numPattern[1];
      // Second try: number after quote with text in between (e.g. "Sport" RFT 101 (...))
      const numAfterTextPattern = name.match(/[»"]\s+[A-Za-z]+\s+(\d{2,3})\b/);
      if (numAfterTextPattern) return numAfterTextPattern[1];
      // Third try: number right after quote, followed by text then parenthesis
      const numBeforeTextPattern = name.match(/[»"]\s*(\d{2,3})\s+\S+\s*\(/);
      if (numBeforeTextPattern) return numBeforeTextPattern[1];
    }
    
    return null;
  }
  
  // Extract brand and category for additional matching
  // E.g. "Носки BOOOMERANGS (Осень)" -> "носки booomerangs"
  // E.g. "Куртка BMGBRAND вельветовая VEL/01" -> "куртка bmgbrand"
  function extractBrandPrefix(name: string): string {
    // For underscore pattern (BMGBRAND_Model_Article), stop at first underscore after BMGBRAND
    const underscoreMatch = name.match(/^([^_]+_?BMGBRAND)/i);
    if (underscoreMatch) {
      // Return category + BMGBRAND only (e.g. "шапка bmgbrand")
      const prefix = underscoreMatch[0].replace(/_/g, ' ').toLowerCase().trim();
      const words = prefix.split(/\s+/);
      return words.slice(0, 2).join(' ').trim();
    }
    
    // Get text before any quotes, parentheses
    const match = name.match(/^([^("«(]+)/);
    if (!match) return '';
    // Keep only first 2-3 words (category + brand)
    const words = match[1].toLowerCase().replace(/[&%]/g, '').trim().split(/\s+/);
    return words.slice(0, 2).join(' ').trim();
  }

  // Parse SKU to extract style group and number
  // Style groups:
  // - classic: N, №, G (classic 40-45 = N/№, classic 34-39 = G)
  // - sport: R, GR (sport 40-45 = R, sport 34-39 = GR)
  // - short: NK, GK (short 40-45 = NK, short 34-39 = GK)
  // - kids: Kids
  // N138 and G138 are variants (same design, different sizes)
  // N138 and R138 are NOT variants (different styles)
  function parseSkuForVariants(sku: string): { styleGroup: string; number: string } | null {
    // Normalize: lowercase, remove spaces
    let s = sku.toLowerCase().replace(/\s+/g, '').trim();
    // Handle "№G003" format - remove № if followed by letter (it's just a prefix marker)
    s = s.replace(/№([a-z])/i, '$1');
    // Replace remaining № with n (for cases like "№003" = "n003")
    s = s.replace(/№/g, 'n');
    
    // Order matters - check longer prefixes first!
    // Short: NK, GK
    let match = s.match(/^(nk|gk)0*(\d+)$/i);
    if (match) {
      return { styleGroup: 'short', number: match[2] };
    }
    
    // Sport: GR, R (check GR before single letters)
    match = s.match(/^(gr)0*(\d+)$/i);
    if (match) {
      return { styleGroup: 'sport', number: match[2] };
    }
    match = s.match(/^(r)0*(\d+)$/i);
    if (match) {
      return { styleGroup: 'sport', number: match[2] };
    }
    
    // Classic: N, G (check after GR/GK to avoid conflicts)
    match = s.match(/^(n|g)0*(\d+)$/i);
    if (match) {
      return { styleGroup: 'classic', number: match[2] };
    }
    
    // Kids
    match = s.match(/^kids\s*0*(\d+)$/i);
    if (match) {
      return { styleGroup: 'kids', number: match[1] };
    }
    
    // SC and other special prefixes - each is its own group
    match = s.match(/^([a-z]+)0*(\d+)$/i);
    if (match) {
      return { styleGroup: match[1], number: match[2] };
    }
    
    return null;
  }
  
  // Extract SKU from product name (in parentheses) as fallback
  // E.g. "Носки BOOOMERANGS (Туалетная Бумага N024) Белый" -> "N024"
  // E.g. "Носки BOOOMERANGS (Курлык №003) Белый (40-45)" -> "N003"
  // E.g. "Носки BOOOMERANGS (Курлык №G003) Белый (34-39)" -> "G003"
  function extractSkuFromName(name: string): string | null {
    const match = name.match(/\(([^)]+)\)/);
    if (!match) return null;
    
    const content = match[1];
    
    // Look for SKU pattern in parentheses
    // Patterns: N024, G138, R024, GR024, NK17, GK17, №0138, №G003
    // Use non-word boundary pattern that works with cyrillic
    
    // First try: "№G003" or "№ G003" format (№ followed by optional space, letter then digits)
    const numSignLetterMatch = content.match(/№\s*(nk|gk|gr|n|g|r)\s*0*(\d+)/i);
    if (numSignLetterMatch) {
      return numSignLetterMatch[1].toUpperCase() + numSignLetterMatch[2];
    }
    
    // Pattern: "№ 070" or "№070" (№ followed by optional space then digits, no letter prefix)
    const numSignOnlyMatch = content.match(/№\s*0*(\d+)/i);
    if (numSignOnlyMatch) {
      return 'N' + numSignOnlyMatch[1];
    }
    
    // Pattern: letter prefix(es) followed by optional spaces and digits
    const skuMatch = content.match(/(?:^|\s)(nk|gk|gr|n|g|r)\s*0*(\d+)(?:\s|$|\))/i);
    if (skuMatch) {
      return skuMatch[1].toUpperCase() + skuMatch[2];
    }
    
    // Also try at end of content (like "Курлык №003" or "Курлык № 003")
    const endMatch = content.match(/(nk|gk|gr|n|g|r|№)\s*0*(\d+)\s*$/i);
    if (endMatch) {
      return endMatch[1].toUpperCase().replace('№', 'N') + endMatch[2];
    }
    
    return null;
  }

  // Get color variants for a product
  // Variants = same style group + same number (e.g. N138 and G138 are variants - classic style, number 138)
  app.get("/api/products/:id/variants", async (req, res) => {
    try {
      const product = await storage.getProduct(Number(req.params.id));
      if (!product) {
        return res.status(404).json({ message: "Product not found" });
      }
      
      // Extract model name and brand for matching
      const productModelName = extractModelName(product.name);
      const productBrandPrefix = extractBrandPrefix(product.name);
      
      // Try to get SKU from product field first, then from name as fallback
      const skuFromField = product.sku ? parseSkuForVariants(product.sku) : null;
      const skuFromName = extractSkuFromName(product.name);
      const skuFromNameParsed = skuFromName ? parseSkuForVariants(skuFromName) : null;
      
      // Prefer SKU from name if available (more reliable than field which may have errors)
      const productSkuParsed = skuFromNameParsed || skuFromField;
      // Debug logging (can be enabled for troubleshooting)
      // logInfo(`[Variants] Product: "${product.name}" -> model: "${productModelName}", brand: "${productBrandPrefix}", skuParsed: ${JSON.stringify(productSkuParsed)}`);
      
      // Get all products
      const allProducts = await storage.getProducts();
      
      let variants: typeof product[] = [];
      const variantIds = new Set<number>();
      
      // Extract article code from name (for shorts, jackets, pants - not socks)
      const productArticle = extractArticleCode(product.name);
      
      // Check if model was extracted from quotes (not socks format)
      const hasQuotedModel = product.name.match(/["«]/) !== null;
      
      // Check if model was extracted from underscore pattern (hats, bags)
      // E.g. "Шапка BMGBRAND_Бини_AW24 (Черный)"
      const hasUnderscoreModel = product.name.match(/BMGBRAND_[^_]+_/i) !== null;
      
      // For products with quoted model AND article in name - use article-based matching first
      // This handles shorts like «ShortYou» SH024, pants like "Sport" 101
      if ((hasQuotedModel || hasUnderscoreModel) && productArticle && productModelName) {
        const articleVariants = allProducts.filter(p => {
          const pBrandPrefix = extractBrandPrefix(p.name);
          if (pBrandPrefix !== productBrandPrefix) return false;
          
          const pModelName = extractModelName(p.name);
          if (!pModelName || pModelName !== productModelName) return false;
          
          const pArticle = extractArticleCode(p.name);
          return pArticle === productArticle;
        });
        logInfo(`[Variants] Found ${articleVariants.length} variants by quoted model "${productModelName}" + article "${productArticle}"`);
        articleVariants.forEach(v => {
          if (!variantIds.has(v.id)) {
            variants.push(v);
            variantIds.add(v.id);
          }
        });
      }
      
      // Find variants by: same style group + same number + same model name (SOCKS pattern)
      // Example: "Туалетная Бумага N024" and "Туалетная Бумага G024" are variants
      // But "Туалетная Бумага N024" and "LOVE G024" are NOT variants (different model names)
      // Only use this for socks-style SKU patterns (not for quoted model or underscore products)
      if (variants.length <= 1 && productSkuParsed && productModelName && !hasQuotedModel && !hasUnderscoreModel) {
        const skuVariants = allProducts.filter(p => {
          // Check model name first (must match)
          const pModelName = extractModelName(p.name);
          if (!pModelName || pModelName !== productModelName) return false;
          
          // Check brand
          const pBrandPrefix = extractBrandPrefix(p.name);
          if (pBrandPrefix !== productBrandPrefix) return false;
          
          // Check SKU style group and number
          const pSkuFromName = extractSkuFromName(p.name);
          const pSkuParsed = pSkuFromName ? parseSkuForVariants(pSkuFromName) : (p.sku ? parseSkuForVariants(p.sku) : null);
          if (!pSkuParsed) return false;
          
          // Must match style group AND number
          return pSkuParsed.styleGroup === productSkuParsed.styleGroup && 
                 pSkuParsed.number === productSkuParsed.number;
        });
        logInfo(`[Variants] Found ${skuVariants.length} variants by socks model "${productModelName}" + style "${productSkuParsed.styleGroup}" + number "${productSkuParsed.number}"`);
        skuVariants.forEach(v => {
          if (!variantIds.has(v.id)) {
            variants.push(v);
            variantIds.add(v.id);
          }
        });
      }
      
      // Fallback 1: Model + Article combined (for pants/hoodies with "Sport" 101)
      // This is more specific - requires BOTH model AND article to match
      if (variants.length <= 1 && productModelName && productArticle) {
        const combinedVariants = allProducts.filter(p => {
          const pBrandPrefix = extractBrandPrefix(p.name);
          if (pBrandPrefix !== productBrandPrefix) return false;
          
          const pModelName = extractModelName(p.name);
          const pArticle = extractArticleCode(p.name);
          
          // Must match model AND article
          return pModelName === productModelName && pArticle === productArticle;
        });
        logInfo(`[Variants] Fallback 1: Found ${combinedVariants.length} variants by model "${productModelName}" + article "${productArticle}"`);
        combinedVariants.forEach(v => {
          if (!variantIds.has(v.id)) {
            variants.push(v);
            variantIds.add(v.id);
          }
        });
      }
      
      // Fallback 2: Article code only (for jackets without model in quotes)
      // E.g. "Куртка BMGBRAND вельветовая VEL/01 (Песочный)" matches "VEL/01 (Хаки)"
      if (variants.length <= 1 && productArticle && !productModelName) {
        const articleVariants = allProducts.filter(p => {
          const pBrandPrefix = extractBrandPrefix(p.name);
          if (pBrandPrefix !== productBrandPrefix) return false;
          
          const pArticle = extractArticleCode(p.name);
          return pArticle === productArticle;
        });
        logInfo(`[Variants] Fallback 2: Found ${articleVariants.length} variants by article "${productArticle}"`);
        articleVariants.forEach(v => {
          if (!variantIds.has(v.id)) {
            variants.push(v);
            variantIds.add(v.id);
          }
        });
      }
      
      // Fallback 3: Model name only (for products without article codes AND without SKU - sweatshirts, etc)
      if (variants.length <= 1 && productModelName && productModelName.length >= 2 && !productArticle && !productSkuParsed) {
        const nameVariants = allProducts.filter(p => {
          const pModelName = extractModelName(p.name);
          const pBrandPrefix = extractBrandPrefix(p.name);
          
          if (!pModelName) return false;
          if (pBrandPrefix !== productBrandPrefix) return false;
          
          return pModelName === productModelName;
        });
        logInfo(`[Variants] Fallback 3: Found ${nameVariants.length} variants by model name "${productModelName}"`);
        nameVariants.forEach(v => {
          if (!variantIds.has(v.id)) {
            variants.push(v);
            variantIds.add(v.id);
          }
        });
      }
      
      // Fallback 4: Base name matching (for products that differ only by color in parentheses)
      // E.g. "Мантия BMGBRAND 3-х нитка (Черная)" and "Мантия BMGBRAND 3-х нитка (Графит)"
      // Strip the color parenthesis and compare base names
      if (variants.length <= 1 && !productModelName && !productArticle && !productSkuParsed) {
        const productColorMatch = product.name.match(/\(([^)]+)\)/);
        if (productColorMatch && isKnownColor(productColorMatch[1])) {
          const productBaseName = product.name.replace(/\s*\([^)]+\)\s*/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
          
          if (productBaseName.length >= 5) {
            const baseNameVariants = allProducts.filter(p => {
              if (p.id === product.id) return false;
              const pColorMatch = p.name.match(/\(([^)]+)\)/);
              if (!pColorMatch || !isKnownColor(pColorMatch[1])) return false;
              const pBaseName = p.name.replace(/\s*\([^)]+\)\s*/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
              return pBaseName === productBaseName;
            });
            logInfo(`[Variants] Fallback 4: Found ${baseNameVariants.length} variants by base name "${productBaseName}"`);
            baseNameVariants.forEach(v => {
              if (!variantIds.has(v.id)) {
                variants.push(v);
                variantIds.add(v.id);
              }
            });
          }
        }
      }
      
      // Fallback 5: Smart base name matching (for products with color outside parentheses)
      // E.g. "Худи BMGBRAND (oneSize) Молочный" and "Худи BMGBRAND (oneSize) Розовый"
      // Keeps non-color parenthetical content, strips color parens and trailing color words
      if (variants.length <= 1 && !productModelName && !productArticle && !productSkuParsed) {
        function stripColorsFromName(n: string): string {
          let result = n;
          const allParens = [...result.matchAll(/\(([^)]+)\)/g)];
          for (const m of allParens) {
            if (isKnownColor(m[1])) {
              result = result.replace(m[0], ' ');
            }
          }
          const words = result.trim().split(/\s+/);
          while (words.length > 0 && isKnownColor(words[words.length - 1])) {
            words.pop();
          }
          return words.join(' ').replace(/\s+/g, ' ').trim().toLowerCase();
        }
        
        const productStripped = stripColorsFromName(product.name);
        if (productStripped.length >= 10) {
          const strippedVariants = allProducts.filter(p => {
            if (p.id === product.id) return false;
            const pStripped = stripColorsFromName(p.name);
            return pStripped === productStripped;
          });
          logInfo(`[Variants] Fallback 5: Found ${strippedVariants.length} variants by stripped name "${productStripped}"`);
          strippedVariants.forEach(v => {
            if (!variantIds.has(v.id)) {
              variants.push(v);
              variantIds.add(v.id);
            }
          });
        }
      }
      
      // Ensure current product is included
      if (!variants.some(v => v.id === product.id)) {
        variants = [product, ...variants];
      }
      
      // Extract size range from product name (40-45, 34-39, etc.)
      function extractSizeRange(name: string): string | null {
        const match = name.match(/\b(40[-\/]45|34[-\/]39|29[-\/]33)\b/i);
        return match ? match[1].replace('/', '-') : null;
      }
      
      // Filter out variants that shouldn't be displayed:
      // - hidden products
      // - no price or zero price
      // - no real product image (must be from cloud storage, not a local placeholder)
      // Note: we keep sold-out variants (stock=0) so users can see all available colors/sizes
      variants = variants.filter(v => {
        if ((v as any).isHidden) return false;
        if (!v.price || v.price <= 0) return false;
        if (!v.imageUrl || !v.imageUrl.startsWith('http')) return false;
        return true;
      });
      
      // Return simplified variant info for color picker with size grouping
      // Re-extract color from name for accurate color display
      const colorVariants = variants.map(v => {
        const extractedColor = extractColorFromName(v.name);
        return {
          id: v.id,
          slug: v.slug || '',
          color: extractedColor || (v as any).color || v.colors?.[0] || 'Default',
          name: v.name,
          imageUrl: v.imageUrl,
          thumbnailUrl: v.thumbnailUrl,
          price: v.price,
          stock: v.stock || 0,
          sizeRange: extractSizeRange(v.name)
        };
      });
      
      // Deduplicate by (color + sizeRange) — keep the one with highest stock
      const seenColorSize = new Map<string, typeof colorVariants[0]>();
      for (const cv of colorVariants) {
        const key = `${cv.color.toLowerCase()}|${cv.sizeRange || ''}`;
        const existing = seenColorSize.get(key);
        if (!existing || cv.stock > existing.stock) {
          seenColorSize.set(key, cv);
        }
      }
      const dedupedVariants = [...seenColorSize.values()];

      res.set('Cache-Control', 'public, max-age=60');
      res.json(dedupedVariants);
    } catch (error) {
      logError("[API] Error getting color variants:", error);
      res.status(500).json({ message: "Failed to get variants" });
    }
  });

  app.get("/api/products/:id/look", async (req, res) => {
    try {
      const product = await storage.getProduct(Number(req.params.id));
      if (!product) {
        return res.status(404).json({ message: "Product not found" });
      }
      
      const lookIds = (product as any).lookProducts || [];
      const lookCategory = (product as any).lookCategory || null;
      const lookSubcategory = (product as any).lookSubcategory || null;
      
      const lookProducts = [];
      const addedIds = new Set<number>([product.id]);
      
      for (const pid of lookIds) {
        const p = await storage.getProduct(pid);
        if (p && !p.isHidden && !addedIds.has(p.id)) {
          addedIds.add(p.id);
          lookProducts.push({
            id: p.id,
            name: p.name,
            price: p.price,
            wholesalePrice: p.wholesalePrice,
            imageUrl: p.imageUrl,
            thumbnailUrl: p.thumbnailUrl,
            hoverThumbnailUrl: p.hoverThumbnailUrl,
            category: p.category,
            subcategory: p.subcategory,
            sizes: p.sizes,
            colors: p.colors,
            color: (p as any).color,
            isNew: p.isNew,
            badgeText: typeof (p as any).badgeText === 'string' ? (p as any).badgeText : null,
            stock: p.stock,
            images: p.images,
          });
        }
      }
      
      let categoryProducts: any[] = [];
      if (lookCategory) {
        const allProducts = await storage.getProducts();
        logInfo(`[Look] Product ${product.id}: lookCategory=${lookCategory}, lookSubcategory=${lookSubcategory}`);
        const matchingAll = allProducts.filter((p: any) => p.category === lookCategory && !p.isHidden && !addedIds.has(p.id) && p.stock > 0);
        logInfo(`[Look] Products in category "${lookCategory}": ${matchingAll.length}`);
        if (lookSubcategory) {
          const matchingSub = matchingAll.filter((p: any) => p.subcategory === lookSubcategory);
          logInfo(`[Look] Products with subcategory "${lookSubcategory}": ${matchingSub.length}`);
          if (matchingSub.length > 0) {
            logInfo(`[Look] Sample subcategories: ${matchingAll.slice(0, 5).map((p: any) => `"${p.subcategory}"`).join(', ')}`);
          } else {
            logInfo(`[Look] Available subcategories in category: ${[...new Set(matchingAll.map((p: any) => p.subcategory))].join(', ')}`);
          }
        }
        const catProds = allProducts
          .filter((p: any) => {
            if (p.category !== lookCategory) return false;
            if (p.isHidden || addedIds.has(p.id) || p.stock <= 0) return false;
            if (lookSubcategory && p.subcategory !== lookSubcategory) return false;
            return true;
          })
          .slice(0, 4);
        for (const p of catProds) {
          categoryProducts.push({
            id: p.id,
            name: p.name,
            price: p.price,
            wholesalePrice: p.wholesalePrice,
            imageUrl: p.imageUrl,
            thumbnailUrl: p.thumbnailUrl,
            hoverThumbnailUrl: p.hoverThumbnailUrl,
            category: p.category,
            subcategory: p.subcategory,
            sizes: p.sizes,
            colors: p.colors,
            color: (p as any).color,
            isNew: p.isNew,
            badgeText: typeof (p as any).badgeText === 'string' ? (p as any).badgeText : null,
            stock: p.stock,
            images: p.images,
          });
        }
      }
      
      res.set('Cache-Control', 'public, max-age=60');
      res.json({
        products: lookProducts,
        categoryProducts,
        lookCategory,
        lookSubcategory,
      });
    } catch (error) {
      logError("[API] Error getting look products:", error);
      res.status(500).json({ message: "Failed to get look products" });
    }
  });

  app.get("/api/products/:id/recommendations", async (req, res) => {
    try {
      const productId = Number(req.params.id);
      if (isNaN(productId) || productId <= 0) {
        return res.status(400).json({ message: "Invalid product id" });
      }
      const count = Math.min(Number(req.query.count) || 6, 12);
      const excludeParam = req.query.exclude as string | undefined;
      const excludeIds = excludeParam
        ? excludeParam.split(",").map(Number).filter((n) => !isNaN(n) && n > 0)
        : [];
      const products = await getRecommendations(productId, storage, count, excludeIds);
      res.set("Cache-Control", "public, max-age=120");
      res.json(products);
    } catch (err: any) {
      logError("[API] Recommendations error:", err?.message);
      res.status(500).json({ message: "Failed to get recommendations" });
    }
  });

  // 1C Sync API
  app.post("/api/sync/products", async (req, res) => {
    const expectedKey = process.env.SYNC_API_KEY;
    if (!expectedKey) {
      logError("[Sync] SYNC_API_KEY not configured");
      return res.status(503).json({ message: "Service misconfigured: SYNC_API_KEY required" });
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    try {
      const items = z.array(z.object({
        externalId: z.string(),
        sku: z.string().optional(),
        name: z.string(),
        description: z.string(),
        price: z.number(),
        imageUrl: z.string(),
        category: z.string(),
        sizes: z.array(z.string()),
        colors: z.array(z.string()),
        isNew: z.boolean().optional()
      })).parse(req.body);

      const results = [];
      for (const item of items) {
        const existing = await storage.getProductByExternalId(item.externalId);
        if (existing) {
          // Ручные остатки: sizes из 1С не применяем, остальные поля — как раньше.
          const patch = isStockSyncDisabled(existing) ? { ...item, sizes: undefined } : item;
          const updated = await storage.updateProduct(existing.id, patch);
          results.push({ id: updated.id, status: "updated" });
        } else {
          const created = await storage.createProduct(item as any);
          enqueueNewProduct(created.id).catch(() => {});
          results.push({ id: created.id, status: "created" });
        }
      }

      res.json({ success: true, results });
    } catch (err) {
      res.status(400).json({ message: "Invalid data format" });
    }
  });

  app.get("/api/sync/orders", async (req, res) => {
    const expectedKey = process.env.SYNC_API_KEY;
    if (!expectedKey) {
      logError("[Sync] SYNC_API_KEY not configured");
      return res.status(503).json({ message: "Service misconfigured: SYNC_API_KEY required" });
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const orders = await storage.getOrdersByStatus("pending");
    res.json(orders);
  });

  app.patch("/api/sync/orders/:id", async (req, res) => {
    const expectedKey = process.env.SYNC_API_KEY;
    if (!expectedKey) {
      logError("[Sync] SYNC_API_KEY not configured");
      return res.status(503).json({ message: "Service misconfigured: SYNC_API_KEY required" });
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    try {
      const { status } = z.object({ status: z.string() }).parse(req.body);
      const orderId = Number(req.params.id);
      const prevOrder = await storage.getOrder(orderId);
      const order = await storage.updateOrderStatus(orderId, status);

      // Лояльность: списываем total_spent при возврате/отмене оплаченного заказа
      if ((status === "cancelled" || status === "refunded") && prevOrder && isLoyaltyCountedStatus(prevOrder.status)) {
        storage.revokeOrderLoyalty(orderId).then(r => {
          if (r.revoked) logInfo(`[Sync] Loyalty revoked for order ${orderId} (${status}), discount: ${r.discount}%`);
        }).catch(err => logError(`[Sync] Loyalty revoke failed for order ${orderId}:`, err?.message));
      }

      storage.getOrderBitrixDealId(orderId).then(dealId => {
        if (!dealId) return;
        syncOrderStatusToBitrix(orderId, status, dealId).catch(err =>
          logError(`[Order Status] Bitrix sync failed for order ${orderId}:`, err?.message || err)
        );
      }).catch(err =>
        logError(`[Order Status] getOrderBitrixDealId failed for order ${orderId}:`, err?.message || err)
      );

      // Partner commission status sync: delivered → confirmed; cancelled/refunded → cancelled
      // After cancellation, monthly progressive scale is recalculated downward for ref-partners.
      if (status === "delivered" || status === "cancelled" || status === "refunded") {
        storage.getCommissionByOrderId(orderId).then(async (commission) => {
          if (!commission) return;
          if (status === "delivered" && commission.status === "pending") {
            await storage.updateCommissionStatus(commission.id, "confirmed");
            logInfo(`[Partner] Commission ${commission.id} confirmed (order ${orderId} delivered)`);
          } else if ((status === "cancelled" || status === "refunded") && commission.status !== "cancelled" && commission.status !== "paid") {
            await storage.updateCommissionStatus(commission.id, "cancelled");
            logInfo(`[Partner] Commission ${commission.id} cancelled (order ${orderId} ${status})`);

            // Пересчёт месячной шкалы вниз для обычных реф-партнёров
            try {
              const partner = await storage.getPartnerById(commission.partnerId);
              if (partner && !partner.isArtist && partner.commissionOverride == null) {
                const commCreatedAt = commission.createdAt ?? new Date();
                const commYear = commCreatedAt.getUTCFullYear();
                const commMonth = commCreatedAt.getUTCMonth() + 1;
                const remaining = await storage.getMonthlyRefCommissions(commission.partnerId, commYear, commMonth);
                const monthlyTotal = remaining.reduce((s, c) => s + c.orderItemsTotal, 0);
                const newPercent = getProgressiveCommissionRate(monthlyTotal);
                await storage.recalcMonthlyCommissions(commission.partnerId, commYear, commMonth, newPercent);
                logInfo(`[Partner] Monthly recalc after cancel: partner=${commission.partnerId} remainingTotal=${monthlyTotal/100}₽ newPercent=${newPercent}%`);
              }
            } catch (recalcErr: any) {
              logError('[Partner] Monthly recalc failed after cancel:', recalcErr?.message);
            }
          }
        }).catch(err => logError(`[Partner] Commission sync failed for order ${orderId}:`, err.message));
      }

      if (status === "paid") {
        createCdekWaybillForOrder(orderId).catch(err => 
          logError(`[Sync] CDEK waybill error for order ${orderId}:`, err.message)
        );
      }

      res.json(order);
    } catch (err) {
      res.status(400).json({ message: "Invalid data" });
    }
  });

  // 1C Inventory Sync API (Update stock only)
  app.post("/api/sync/inventory", async (req, res) => {
    const expectedKey = process.env.SYNC_API_KEY;
    if (!expectedKey) {
      logError("[Sync] SYNC_API_KEY not configured");
      return res.status(503).json({ message: "Service misconfigured: SYNC_API_KEY required" });
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    try {
      const updates = z.array(z.object({
        externalId: z.string(),
        price: z.number().optional(),
        sizes: z.array(z.string()).optional()
      })).parse(req.body);

      const results = [];
      for (const update of updates) {
        const existing = await storage.getProductByExternalId(update.externalId);
        if (existing) {
          // Ручные остатки: состав размеров из 1С не применяем (цену применяем как раньше).
          const patch = isStockSyncDisabled(existing) ? { ...update, sizes: undefined } : update;
          const updated = await storage.updateProduct(existing.id, patch);
          results.push({ id: updated.id, status: "updated" });
        } else {
          results.push({ externalId: update.externalId, status: "not_found" });
        }
      }

      res.json({ success: true, results });
    } catch (err) {
      res.status(400).json({ message: "Invalid data format" });
    }
  });

  app.post(api.products.create.path, async (req, res) => {
    try {
      const input = api.products.create.input.parse(req.body);
      const product = await storage.createProduct(input);
      enqueueNewProduct(product.id).catch(() => {});
      res.status(201).json(product);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join('.'),
        });
      }
      throw err;
    }
  });

  // Cart
  app.get(api.cart.list.path, async (req, res) => {
    const items = await storage.getCartItems(req.params.sessionId);
    res.json(items);
  });

  app.post(api.cart.addItem.path, async (req, res) => {
    try {
      const input = api.cart.addItem.input.parse(req.body);
      
      const product = await storage.getProduct(input.productId);
      if (!product) {
        return res.status(404).json({ message: "Товар не найден" });
      }
      
      const sizeStr = input.size || "One Size";
      const sizeStock = (product as any).sizeStock as Record<string, number> | null;
      let availableStock: number;
      if (input.size && sizeStock) {
        availableStock = resolveSizeStock(sizeStock, input.size) ?? (product.stock ?? 999);
      } else if (product.stock !== undefined && product.stock !== null) {
        availableStock = product.stock;
      } else {
        availableStock = 999;
      }
      
      // Оптовики не могут добавить носки в количестве меньше 2 на позицию
      const cartUser = (req as any).user;
      if (cartUser?.role === 'wholesale' && (product as any).category === 'socks') {
        const requestedQtyCheck = input.quantity || 1;
        if (requestedQtyCheck < 2) {
          return res.status(400).json({ message: "Носки заказываются минимум по 2 пары", code: "WHOLESALE_SOCK_MIN" });
        }
      }

      const existingCartItems = await storage.getCartItems(input.sessionId ?? '');
      const existingItem = existingCartItems.find(
        ci => ci.productId === input.productId &&
          (ci.size || "One Size") === sizeStr &&
          (ci.color || "Default") === (input.color || "Default")
      );
      const currentInCart = existingItem?.quantity || 0;
      const requestedQty = input.quantity || 1;
      const totalAfterAdd = currentInCart + requestedQty;
      
      if (totalAfterAdd > availableStock) {
        const canAdd = Math.max(0, availableStock - currentInCart);
        if (canAdd <= 0) {
          return res.status(400).json({ 
            message: `Товар уже в корзине в максимальном количестве (${availableStock} шт.)`,
            code: "STOCK_LIMIT",
            availableStock,
            currentInCart,
          });
        }
        const limitedInput = { ...input, quantity: canAdd };
        const item = await storage.addToCart(limitedInput);
        return res.json({ 
          ...item, 
          stockLimited: true, 
          availableStock,
          message: `Добавлено ${canAdd} шт. (максимум ${availableStock} шт.)` 
        });
      }
      
      const item = await storage.addToCart(input);
      res.json(item);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join('.'),
        });
      }
      throw err;
    }
  });

  app.patch(api.cart.updateQuantity.path, async (req, res) => {
    try {
      const { quantity } = api.cart.updateQuantity.input.parse(req.body);
      const { sessionId, productId, size, color } = req.query;
      
      const product = await storage.getProduct(Number(productId));
      if (!product) {
        return res.status(404).json({ message: "Товар не найден" });
      }
      
      const sizeStr = (size as string) || "One Size";
      const sizeStock = (product as any).sizeStock as Record<string, number> | null;
      let availableStock: number;
      if (sizeStock) {
        availableStock = resolveSizeStock(sizeStock, sizeStr) ?? (product.stock ?? 999);
      } else if (product.stock !== undefined && product.stock !== null) {
        availableStock = product.stock;
      } else {
        availableStock = 999;
      }
      
      if (quantity > availableStock) {
        return res.status(400).json({ 
          message: `Максимум ${availableStock} шт. в наличии`,
          code: "STOCK_LIMIT",
          availableStock,
        });
      }

      // Оптовики: носки минимум 2 пары
      const updateUser = (req as any).user;
      if (updateUser?.role === 'wholesale' && (product as any).category === 'socks' && quantity < 2) {
        return res.status(400).json({ message: "Носки заказываются минимум по 2 пары", code: "WHOLESALE_SOCK_MIN" });
      }
      
      const result = await storage.updateCartItemQuantity(
        Number(req.params.id),
        quantity,
        sessionId as string,
        Number(productId),
        size as string,
        color as string
      );
      if (!result) return res.status(404).json({ message: "Cart item not found" });
      res.json(result);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid quantity" });
      }
      // Инфраструктурные сбои YDB не маскируем под «неверное количество»:
      // уходят в единый error-middleware (503 + code RETRY_LATER).
      throw err;
    }
  });

  app.delete(api.cart.removeItem.path, async (req, res) => {
    // For YDB we need composite key: sessionId, productId, size, color
    const { sessionId, productId, size, color } = req.query;
    await storage.removeFromCart(
      Number(req.params.id),
      sessionId as string,
      Number(productId),
      size as string,
      color as string
    );
    res.status(200).send();
  });
  
  app.delete(api.cart.clear.path, async (req, res) => {
      await storage.clearCart(req.params.sessionId);
      res.status(200).send();
  });

  // Validate cart stock before checkout (read-only, no side effects)
  app.get("/api/cart/:sessionId/validate", async (req, res) => {
    try {
      const { sessionId } = req.params;
      const cartItems = await storage.getCartItems(sessionId);
      const issues: { productName: string; size?: string; requested: number; available: number }[] = [];
      for (const ci of cartItems) {
        const sizeStr = ci.size || "One Size";
        const ciSizeStock = (ci.product as any).sizeStock as Record<string, number> | null;
        let avail: number;
        if (ciSizeStock && Object.keys(ciSizeStock).length > 0) {
          avail = resolveSizeStock(ciSizeStock, sizeStr) ?? (ci.product.stock ?? 999);
        } else if (ci.product.stock !== undefined && ci.product.stock !== null) {
          avail = ci.product.stock;
        } else {
          avail = 999;
        }
        if (ci.quantity > avail) {
          issues.push({
            productName: ci.product.name,
            size: sizeStr !== "One Size" ? sizeStr : undefined,
            requested: ci.quantity,
            available: avail,
          });
        }
      }
      res.json({ valid: issues.length === 0, issues });
    } catch (err) {
      res.json({ valid: true, issues: [] });
    }
  });

  app.post("/api/cart/merge", authMiddleware, async (req: any, res) => {
    try {
      const user = req.user;
      if (!user?.id) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      const { fromSessionId } = req.body;
      const toSessionId = `user_${user.id}`;
      if (!fromSessionId || fromSessionId === toSessionId) {
        return res.status(200).json({ merged: 0 });
      }
      if (fromSessionId.startsWith("user_")) {
        return res.status(200).json({ merged: 0 });
      }
      const guestItems = await storage.getCartItems(fromSessionId);
      if (guestItems.length === 0) {
        return res.status(200).json({ merged: 0 });
      }
      const userItems = await storage.getCartItems(toSessionId);
      let merged = 0;
      for (const guestItem of guestItems) {
        const existing = userItems.find(
          (ui) => ui.productId === guestItem.productId && ui.size === guestItem.size && ui.color === guestItem.color
        );
        if (existing) {
          const newQty = existing.quantity + guestItem.quantity;
          await storage.updateCartItemQuantity(
            existing.id, newQty,
            toSessionId, existing.productId, existing.size || undefined, existing.color || undefined
          );
          merged++;
        } else {
          await storage.addToCart({
            sessionId: toSessionId,
            productId: guestItem.productId,
            quantity: guestItem.quantity,
            size: guestItem.size,
            color: guestItem.color,
          });
          merged++;
        }
      }
      await storage.clearCart(fromSessionId);
      logInfo(`[Cart] Merged ${merged} items from guest ${fromSessionId} to user ${toSessionId}`);
      res.status(200).json({ merged });
    } catch (err: any) {
      logError("[Cart] Merge error:", err.message);
      res.status(500).json({ error: "Failed to merge carts" });
    }
  });

  // Orders
  app.post(api.orders.create.path, authMiddleware, async (req: any, res) => {
    try {
      const input = api.orders.create.input.parse(req.body);
      const paymentMethod = req.body.paymentMethod || "tbank";
      const transportCompany = req.body.transportCompany;
      const giftCardCode = req.body.giftCardCode;
      const giftCardAmount = Number(req.body.giftCardAmount) || 0;
      const userId = req.user?.id;
      
      const cdekPointCode = req.body.cdekPointCode || undefined;
      const cdekCityCode = req.body.cdekCityCode ? Number(req.body.cdekCityCode) : undefined;
      const cdekTariffCode = req.body.cdekTariffCode ? Number(req.body.cdekTariffCode) : undefined;
      const cdekDeliveryType = req.body.cdekDeliveryType || "pickup";
      const cdekDoorAddress = req.body.cdekDoorAddress || undefined;
      const ozonPvzId = req.body.ozonPvzId || undefined;
      const ozonPvzAddress = req.body.ozonPvzAddress || undefined;
      const requestedOzonShipmentMethodId = req.body.ozonShipmentMethodId || undefined;
      
      const deliveryService: "cdek" | "ozon" | "pickup" = req.body.deliveryService === "ozon" ? "ozon" : req.body.deliveryService === "pickup" ? "pickup" : "cdek";

      // Security: isWholesale arrives from the client, but wholesale pricing and
      // the pending/notify-immediately wholesale flow may only be used by an
      // APPROVED wholesale account. Guests/retail users sending isWholesale:true
      // (price-tampering / wholesale bypass attempts) are rejected here.
      const isWholesaleRequested = req.body.isWholesale === true;
      if (isWholesaleRequested && !isApprovedWholesaleUser(req.user)) {
        logWarn(`[Order] Rejected wholesale request for non-approved user: email=${input.customerEmail}, sessionId=${input.sessionId}, userId=${userId ?? 'guest'}`);
        return res.status(403).json({
          message: "Оптовый заказ доступен только одобренным оптовым покупателям. Войдите в оптовый аккаунт или оформите розничный заказ.",
          code: "WHOLESALE_FORBIDDEN",
        });
      }
      const isWholesale = isWholesaleRequested;
      const clientDeliveryCost = Number(req.body.deliveryCost) || 0;
      logInfo(`[Order] Creating order, isWholesale: ${isWholesale}, transportCompany: ${transportCompany}, userId: ${userId}, cdekPoint: ${cdekPointCode}, cdekTariff: ${cdekTariffCode}, deliveryService: ${deliveryService}, clientDeliveryCost: ${clientDeliveryCost/100}`);
      
      // Calculate total and get items from cart
      const cartItems = await storage.getCartItems(input.sessionId);
      if (cartItems.length === 0) {
        return res.status(400).json({ message: "Cart is empty" });
      }

      const stockIssues: { productName: string; requested: number; available: number; size?: string }[] = [];
      for (const ci of cartItems) {
        const sizeStr = ci.size || "One Size";
        const ciSizeStock = (ci.product as any).sizeStock as Record<string, number> | null;
        let avail: number;
        if (ciSizeStock && Object.keys(ciSizeStock).length > 0) {
          avail = resolveSizeStock(ciSizeStock, sizeStr) ?? (ci.product.stock ?? 999);
        } else if (ci.product.stock !== undefined && ci.product.stock !== null) {
          avail = ci.product.stock;
        } else {
          avail = 999;
        }
        if (ci.quantity > avail) {
          stockIssues.push({
            productName: ci.product.name,
            requested: ci.quantity,
            available: avail,
            size: sizeStr !== "One Size" ? sizeStr : undefined,
          });
        }
      }
      if (stockIssues.length > 0) {
        const details = stockIssues.map(si => 
          `${si.productName}${si.size ? ` (${si.size})` : ''}: запрошено ${si.requested}, в наличии ${si.available}`
        ).join('; ');
        return res.status(400).json({ 
          message: `Недостаточно товара на складе: ${details}`,
          code: "STOCK_INSUFFICIENT",
          stockIssues,
        });
      }

      // Оптовики: носки минимум 2 пары на каждую позицию
      if (isWholesale) {
        const sockIssues = cartItems.filter(ci => (ci.product as any).category === 'socks' && ci.quantity < 2);
        if (sockIssues.length > 0) {
          const names = sockIssues.map(ci => ci.product.name).join(', ');
          return res.status(400).json({ message: `Носки заказываются минимум по 2 пары: ${names}`, code: "WHOLESALE_SOCK_MIN" });
        }
      }

      const total = cartItems.reduce((sum, item) => sum + (item.product.price * item.quantity), 0);
      
      // Use wholesale prices for wholesale orders
      // Track wholesale per-item discount amount separately for notifications/invoice display
      let wholesaleItemDiscountTotal = 0;
      const orderItems = cartItems.map(item => {
          const { price, wholesaleDiscountPerUnit } = resolveItemPrice(item.product as any, {
            isWholesale,
            size: item.size,
            userWholesaleDiscount: ((req.user as any)?.wholesaleDiscount ?? 0) - ((req.user as any)?.wholesaleMarkup ?? 0),
          });
          wholesaleItemDiscountTotal += wholesaleDiscountPerUnit * item.quantity;
          // Размер от покупателя может быть "(40-45)"/"one size", а ключи GUID канонизированы —
          // ищем нормализованно, а не по точному ключу (иначе характеристика теряется).
          const sizeCharGuid = resolveSizeCharacteristicId((item.product as any).sizeCharacteristicIds, item.size);
          return {
            productId: item.productId,
            productExternalId: item.product.externalId || item.productId.toString(),
            productName: item.product.name,
            sku: item.product.sku,
            quantity: item.quantity,
            price,
            size: item.size,
            color: item.color,
            sizeCharacteristicId: sizeCharGuid,
            imageUrl: item.product.thumbnailUrl || (item.product.images && item.product.images[0]) || null,
          };
      });

      // Recalculate subtotal with correct prices (items only, no delivery)
      const orderSubtotal = orderItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);

      const isCourierDelivery = deliveryService === "cdek" && cdekDeliveryType === "door";
      const useNewOzonDelivery =
        deliveryService === "ozon" &&
        (await isOzonDeliveryApiPublicEnabled());
      if (
        deliveryService === "ozon" &&
        !useNewOzonDelivery &&
        !ozonDeliveryService.isEnabled()
      ) {
        return res.status(400).json({
          message: "Ozon доставка недоступна. Выберите другой способ доставки.",
          code: "OZON_DELIVERY_UNAVAILABLE",
        });
      }
      let confirmedOzonShipmentMethodId: string | undefined;

      // ── Скидки на товары (считаются ДО решения о доставке) ──────────────────
      // Порог бесплатной доставки считается по сумме ПОСЛЕ скидок: промокод или
      // персональная скидка лояльности могут увести заказ ниже порога — тогда
      // доставка снова становится платной. Сертификат не учитывается.
      // Apply promo code discount (applied to subtotal only, not delivery)
      let promoDiscount = 0;
      const promoCode = req.body.promoCode;
      let appliedPromo: any = null;
      // Позиции, на которые реально ложится промокод: уведомление в ВК показывает
      // их отдельным списком, чтобы сумма скидки не выглядела ошибкой.
      const promoEligibleItems: Array<{ productName: string; size?: string | null; color?: string | null; quantity: number; price: number }> = [];
      if (promoCode) {
        appliedPromo = await storage.getPromoCodeByCode(promoCode);
        if (appliedPromo && appliedPromo.isActive) {
          // Safety net: block wholesale users from using non-wholesale promo codes
          if (isWholesale && !appliedPromo.allowForWholesale) {
            logWarn(`[Order] Promo ${promoCode} blocked — not allowed for wholesale user ${input.customerEmail}`);
            appliedPromo = null;
          }
          // Safety net: код «только для розничных предзаказов» в обычном заказе не действует.
          if (appliedPromo && (appliedPromo as any).preorderOnly) {
            logWarn(`[Order] Promo ${promoCode} blocked — preorder-only code`);
            appliedPromo = null;
          }
          // Safety net: block reuse of promo by the same email
          const promoAlreadyUsed = appliedPromo ? await storage.isPromoUsedByEmail(input.customerEmail, promoCode) : false;
          if (promoAlreadyUsed) {
            logWarn(`[Order] Promo ${promoCode} blocked — already used by ${input.customerEmail}`);
            appliedPromo = null;
          } else if (appliedPromo) {
            // Determine eligible subtotal: items matching category (if restricted) AND without a product-level discount
            let promoApplicableCategories: string[] | null = null;
            if (appliedPromo.applicableCategories) {
              try {
                promoApplicableCategories = typeof appliedPromo.applicableCategories === 'string'
                  ? JSON.parse(appliedPromo.applicableCategories)
                  : appliedPromo.applicableCategories;
              } catch { promoApplicableCategories = null; }
            }
            const promoCats = promoApplicableCategories ? promoApplicableCategories.map((c: string) => c.toLowerCase().trim()) : null;
            let eligibleSubtotal = orderItems.reduce((sum, item, idx) => {
              const product = cartItems[idx]?.product;
              // Category filter (only if promo is restricted to specific categories)
              if (promoCats && promoCats.length > 0) {
                const cat = (product?.category || '').toLowerCase().trim();
                const sub = (product?.subcategory || '').toLowerCase().trim();
                const addlCats = (product?.additionalCategories || []) as Array<{ category: string; subcategory: string; subSubcategory?: string }>;
                const addlMatch = addlCats.some((ac: any) =>
                  promoCats.includes((ac.category || '').toLowerCase().trim()) ||
                  promoCats.includes((ac.subcategory || '').toLowerCase().trim())
                );
                if (!promoCats.includes(cat) && !promoCats.includes(sub) && !addlMatch) return sum;
              }
              // Exclude items that already have a product-level discount (promo does not stack with sale prices)
              const itemSalePrice = (product as any)?.salePrice;
              const hasProductDiscount =
                (itemSalePrice && itemSalePrice > 0 && itemSalePrice < (product?.price || 0)) ||
                ((product as any)?.discountPercent > 0) ||
                (item.size != null && (product as any)?.sizeDiscounts?.[item.size] > 0);
              if (hasProductDiscount) return sum;
              promoEligibleItems.push({
                productName: item.productName,
                size: item.size ?? null,
                color: item.color ?? null,
                quantity: item.quantity,
                price: item.price,
              });
              return sum + (item.price * item.quantity);
            }, 0);
            if (promoApplicableCategories && promoApplicableCategories.length > 0) {
              logInfo(`[Order] Promo ${promoCode} restricted to categories [${promoApplicableCategories.join(', ')}]: eligibleSubtotal=${eligibleSubtotal/100} RUB`);
            }
            logInfo(`[Order] Promo ${promoCode}: eligibleSubtotal after excluding sale items=${eligibleSubtotal/100} RUB`);
            // Процент и фиксированная сумма считаются только от суммы товаров
            // БЕЗ своей скидки: фикс-сумма не может выйти за её пределы (иначе
            // она «съедала» бы деньги за товары со скидкой). Хелпер общий с
            // предзаказами — server/lib/checkout.ts.
            promoDiscount = computePromoDiscount(appliedPromo, eligibleSubtotal);
            logInfo(`[Order] Applied promo ${promoCode}: -${promoDiscount / 100} RUB`);
          }
        }
      }

      // Apply loyalty discount (only for retail, non-wholesale, applied to subtotal only)
      let loyaltyDiscountApplied = 0;
      let loyaltyPercentApplied = 0;
      if (!isWholesale && userId) {
        const user = await authStorage.getUserById(userId);
        const loyaltyPercent = user?.loyaltyDiscount || 0;
        if (loyaltyPercent > 0) {
          const canApplyLoyalty = !appliedPromo || appliedPromo.canCombineWithLoyalty !== false;
          if (canApplyLoyalty) {
            loyaltyDiscountApplied = Math.round(orderSubtotal * (loyaltyPercent / 100));
            loyaltyPercentApplied = loyaltyPercent;
            logInfo(`[Order] Applied loyalty discount: ${loyaltyPercent}% = -${loyaltyDiscountApplied / 100} RUB`);
          } else {
            logInfo(`[Order] Loyalty discount skipped - promo code does not allow combination`);
          }
        }
      }

      // Пороги бесплатной доставки (розница) — из админки: page_settings "checkout" -> checkout_data.
      // ПВЗ / Ozon / самовывоз — от 5 000 ₽, курьер СДЭК «до двери» — только от 15 000 ₽.
      const freeShippingThresholds = await getCheckoutFreeShippingThresholds();
      const freeShippingThreshold = getFreeShippingThreshold(freeShippingThresholds, isCourierDelivery);
      // Порог считается по сумме ТОВАРОВ ПОСЛЕ скидок (промокод + лояльность), без доставки.
      // Подарочный сертификат не учитывается — это способ оплаты, а не скидка.
      // Оптовые заказы в правило не входят.
      const freeShippingOrder = qualifiesForFreeShipping({
        subtotal: orderSubtotal,
        discountAmount: promoDiscount + loyaltyDiscountApplied,
        thresholds: freeShippingThresholds,
        isWholesale,
        isCourierDelivery,
      });

      // Verify delivery cost on the server side for non-wholesale orders.
      // clientDeliveryCost === 0, а доставка платная (например, промокод увёл сумму ниже порога,
      // и клиент прислал 0): сервер обязан посчитать тариф сам, иначе заказ уйдёт
      // с бесплатной доставкой. Не смогли посчитать — заказ НЕ создаём.
      // Если заказ подпадает под бесплатную доставку — тариф не нужен, СДЭК не дёргаем.
      let verifiedDeliveryCost = 0;
      const requiresCdekServerCost = !isWholesale && !freeShippingOrder && clientDeliveryCost <= 0 && deliveryService === "cdek";
      const needsOzonServerCost = !isWholesale && !freeShippingOrder && clientDeliveryCost <= 0 && deliveryService === "ozon";
      if (requiresCdekServerCost && !cdekCityCode) {
        logWarn(`[Order] CDEK delivery rejected: client sent deliveryCost=0 and cdekCityCode is missing (email=${input.customerEmail}, sessionId=${input.sessionId})`);
        return res.status(400).json({
          message: "Не удалось рассчитать стоимость доставки. Попробуйте ещё раз или выберите другой способ.",
          code: "DELIVERY_CALC_FAILED",
        });
      }
      if (!isWholesale && (clientDeliveryCost > 0 || requiresCdekServerCost) && cdekCityCode) {
        try {
          const totalItemCount = orderItems.reduce((sum, item) => sum + item.quantity, 0);
          const packageWeight = Math.max(500, totalItemCount * CDEK_ITEM_WEIGHT_GRAMS);
          const calcRequest = {
            from_location: { code: CDEK_SENDER_CITY_CODE },
            to_location: { code: cdekCityCode },
            packages: [{
              weight: packageWeight,
              length: CDEK_DEFAULT_PACKAGE.length,
              width: CDEK_DEFAULT_PACKAGE.width,
              height: CDEK_DEFAULT_PACKAGE.height,
            }],
          };
          const tariffs = await cdekService.calculateTariffs(calcRequest);
          if (tariffs && tariffs.length > 0) {
            const matchingTariff = cdekTariffCode 
              ? tariffs.find(t => t.tariff_code === cdekTariffCode) 
              : null;
            const cheapest = tariffs.reduce((min, t) => t.delivery_sum < min.delivery_sum ? t : min, tariffs[0]);
            // Клиент прислал 0 (подмена запроса или устаревший кеш), а доставка платная:
            // считаем строго по нужному типу тарифа — курьер («до двери») только дверные,
            // ПВЗ — только не-дверные. Иначе cheapest может оказаться чужим тарифом
            // и стоимость доставки будет занижена.
            let serverPickedTariff: { delivery_sum: number } | null = null;
            if (requiresCdekServerCost) {
              const wantedTariffs = isCourierDelivery
                ? tariffs.filter(t => CDEK_DOOR_TARIFFS.includes(t.tariff_code))
                : tariffs.filter(t => !CDEK_DOOR_TARIFFS.includes(t.tariff_code));
              serverPickedTariff = wantedTariffs.length > 0
                ? (wantedTariffs.find(t => t.tariff_code === cdekTariffCode)
                  || wantedTariffs.reduce((min, t) => (t.delivery_sum < min.delivery_sum ? t : min), wantedTariffs[0]))
                : null;
              if (!serverPickedTariff) {
                logWarn(`[Order] CDEK delivery rejected: no ${isCourierDelivery ? "door" : "pickup"} tariff (city=${cdekCityCode}, email=${input.customerEmail}, sessionId=${input.sessionId})`);
                return res.status(400).json({
                  message: "Не удалось рассчитать стоимость доставки. Попробуйте ещё раз или выберите другой способ.",
                  code: "DELIVERY_CALC_FAILED",
                });
              }
            }
            const serverDeliveryCost = ((serverPickedTariff || matchingTariff)?.delivery_sum || cheapest.delivery_sum) * 100;
            const tolerance = Math.round(serverDeliveryCost * 0.20);
            if (requiresCdekServerCost) {
              // Клиентский 0 недействителен (доставка платная) — используем серверный расчёт.
              verifiedDeliveryCost = serverDeliveryCost;
            } else if (Math.abs(clientDeliveryCost - serverDeliveryCost) <= tolerance) {
              verifiedDeliveryCost = clientDeliveryCost;
            } else {
              verifiedDeliveryCost = serverDeliveryCost;
              logWarn(`[Order] CDEK delivery cost mismatch beyond 20% tolerance! client=${clientDeliveryCost/100}, server=${serverDeliveryCost/100}. Using server value.`);
            }
            logInfo(`[Order] CDEK delivery cost verified: client=${clientDeliveryCost/100}, server=${serverDeliveryCost/100}, used=${verifiedDeliveryCost/100} RUB`);
          } else if (requiresCdekServerCost) {
            logWarn(`[Order] CDEK delivery rejected: no tariffs returned (city=${cdekCityCode}, email=${input.customerEmail}, sessionId=${input.sessionId})`);
            return res.status(400).json({
              message: "Не удалось рассчитать стоимость доставки. Попробуйте ещё раз или выберите другой способ.",
              code: "DELIVERY_CALC_FAILED",
            });
          } else {
            verifiedDeliveryCost = clientDeliveryCost;
            logInfo(`[Order] CDEK tariffs not available, using client delivery cost: ${clientDeliveryCost/100} RUB`);
          }
        } catch (cdekErr: any) {
          if (requiresCdekServerCost) {
            logError(`[Order] CDEK delivery rejected: calculation failed: ${cdekErr.message}`);
            return res.status(400).json({
              message: "Не удалось рассчитать стоимость доставки. Попробуйте ещё раз или выберите другой способ.",
              code: "DELIVERY_CALC_FAILED",
            });
          }
          verifiedDeliveryCost = clientDeliveryCost;
          logInfo(`[Order] CDEK calculation failed, using client delivery cost: ${clientDeliveryCost/100} RUB. Error: ${cdekErr.message}`);
        }
      } else if (!isWholesale && deliveryService === "ozon" && useNewOzonDelivery) {
        // Новый Ozon Delivery API: стоимость считает Ozon, а не клиент и не
        // фиксированный тариф старого Seller-контура.
        const pointId = String(ozonPvzId || "").trim();
        const totalItemCount = orderItems.reduce(
          (sum, item) => sum + Math.max(1, Number(item.quantity) || 1),
          0,
        );
        if (!pointId) {
          return res.status(400).json({
            message: "Выберите ПВЗ Ozon",
            code: "OZON_DELIVERY_UNAVAILABLE",
          });
        }
        if (totalItemCount > OZON_QUOTE_MAX_ITEM_COUNT) {
          return res.status(400).json({
            message: `Ozon Delivery принимает не больше ${OZON_QUOTE_MAX_ITEM_COUNT} товаров в одном заказе`,
            code: "OZON_DELIVERY_UNAVAILABLE",
          });
        }
        if (orderSubtotal > OZON_ORDER_MAX_DECLARED_VALUE_KOPEKS) {
          return res.status(400).json({
            message: "Ozon Delivery принимает объявленную стоимость не больше 500 000 ₽",
            code: "OZON_DELIVERY_UNAVAILABLE",
          });
        }

        try {
          // Повторная проверка перед созданием платежа: клиентская проверка
          // могла быть пропущена или устареть, а Ozon принимает только
          // получателей с аккаунтом Ozon.
          const clientCheck = await ozonDeliveryApi.checkClient(
            input.customerPhone,
          );
          if (!clientCheck.success) {
            logWarn(
              `[Order] Ozon client check failed: ${clientCheck.error || "unknown"}`,
            );
            return res.status(400).json({
              message:
                clientCheck.error ||
                "Не удалось проверить номер в Ozon. Попробуйте позже или выберите другой способ доставки.",
              code: "OZON_PHONE_CHECK_FAILED",
            });
          }
          if (!clientCheck.canBeDelivered) {
            logWarn(
              `[Order] Ozon recipient is not registered: ${clientCheck.phoneNumber || "phone"}`,
            );
            return res.status(400).json({
              message:
                clientCheck.error ||
                "Этот номер не зарегистрирован в Ozon. Для доставки Ozon нужен аккаунт Ozon.",
              code: "OZON_ACCOUNT_REQUIRED",
            });
          }

          const quoteResult = await ozonDeliveryApi.calculateQuote({
            deliveryPointId: pointId,
            phoneNumber: input.customerPhone,
            declaredValueKopeks: orderSubtotal,
            itemCount: totalItemCount,
            shipmentMethodId: requestedOzonShipmentMethodId,
          });
          if (!quoteResult.success || !quoteResult.quote) {
            logWarn(
              `[Order] Ozon Delivery quote rejected: ${quoteResult.error || "unknown"}`,
            );
            return res.status(400).json({
              message: `Не удалось рассчитать доставку Ozon: ${quoteResult.error || "попробуйте позже"}`,
              code: "OZON_DELIVERY_UNAVAILABLE",
            });
          }
          confirmedOzonShipmentMethodId = quoteResult.quote.shipmentMethodId;
          verifiedDeliveryCost = quoteResult.quote.costKopeks;
          logInfo(
            `[Order] Ozon Delivery quote: delivery=${quoteResult.quote.deliveryCostKopeks/100}, insurance=${quoteResult.quote.insuranceCostKopeks/100}, used=${verifiedDeliveryCost/100} RUB`,
          );
        } catch (err: any) {
          logError(`[Order] Ozon Delivery quote failed: ${err?.message}`);
          return res.status(400).json({
            message: "Сервис доставки Ozon временно недоступен. Попробуйте позже или выберите другой способ доставки.",
            code: "OZON_DELIVERY_UNAVAILABLE",
          });
        }
      } else if (!isWholesale && deliveryService === "ozon" && (clientDeliveryCost > 0 || needsOzonServerCost)) {
        // Старый Seller-контур: тариф фиксированный (Ozon не отдаёт расчёт).
        verifiedDeliveryCost = clientDeliveryCost > 0 ? clientDeliveryCost : OZON_FIXED_DELIVERY_COST_KOPEKS;
        logInfo(`[Order] Non-CDEK delivery (${deliveryService}), used delivery cost: ${verifiedDeliveryCost/100} RUB`);
      }

      // Pre-payment Ozon availability check: verify items are deliverable before charging the customer
      if (deliveryService === "ozon" && !useNewOzonDelivery && ozonDeliveryService.isConfigured() && ozonDeliveryService.isEnabled()) {
        try {
          const ozonCheckItems = orderItems.map((item, idx) => {
            const product = cartItems[idx]?.product as any;
            const offerId: string = product?.article || item.sku || String(item.productId);
            return { offerId, quantity: item.quantity, price: item.price, name: item.productName };
          });
          const ozonCheckResult = await ozonDeliveryService.checkoutDelivery({
            items: ozonCheckItems,
            pvzId: ozonPvzId,
            customerPhone: input.customerPhone,
          });
          if (!ozonCheckResult.success) {
            logWarn(`[Order] Ozon pre-payment checkoutDelivery failed: ${ozonCheckResult.error}`);
            return res.status(400).json({
              message: ozonCheckResult.unavailableItems?.length
                ? "Некоторые товары недоступны для доставки Ozon. Выберите другой ПВЗ или способ доставки."
                : `Не удалось подтвердить доставку Ozon: ${ozonCheckResult.error || "Попробуйте позже"}`,
              code: "OZON_DELIVERY_UNAVAILABLE",
              unavailableItems: ozonCheckResult.unavailableItems,
            });
          }
          logInfo(`[Order] Ozon pre-payment checkoutDelivery OK${ozonCheckResult.checkoutId ? `, checkout_id=${ozonCheckResult.checkoutId}` : ""}`);
        } catch (ozonCheckErr: any) {
          // Network/API error during availability check — block order to avoid charging customer when delivery cannot be confirmed
          logError(`[Order] Ozon checkoutDelivery check threw error: ${ozonCheckErr?.message}`);
          return res.status(400).json({
            message: "Сервис доставки Ozon временно недоступен. Попробуйте позже или выберите другой способ доставки.",
            code: "OZON_DELIVERY_UNAVAILABLE",
          });
        }
      }

      // Бесплатная доставка: порог посчитан выше (freeShippingOrder) от суммы ПОСЛЕ скидок.
      // Обнуляем стоимость, если она всё же успела посчитаться (например, устаревший клиент прислал тариф).
      if (freeShippingOrder && verifiedDeliveryCost > 0) {
        logInfo(`[Order] Free shipping applied (${isCourierDelivery ? "courier" : "pickup"}): subtotal=${orderSubtotal/100} − discounts=${(promoDiscount + loyaltyDiscountApplied)/100} >= ${freeShippingThreshold/100} RUB threshold. Delivery cost zeroed (was ${verifiedDeliveryCost/100} RUB)`);
        verifiedDeliveryCost = 0;
      }

      // Handle gift card if provided
      let giftCardApplied = 0;
      if (giftCardCode && giftCardAmount > 0) {
        const giftCard = await storage.getGiftCardByCode(giftCardCode.toUpperCase());
        if (giftCard && giftCard.status === 'active' && giftCard.balance >= giftCardAmount) {
          giftCardApplied = Math.min(giftCardAmount, orderSubtotal + verifiedDeliveryCost - promoDiscount - loyaltyDiscountApplied);
          // Deduct from gift card balance
          const newBalance = giftCard.balance - giftCardApplied;
          const newStatus = newBalance === 0 ? 'used' : 'active';
          await storage.updateGiftCard(giftCard.id, { balance: newBalance, status: newStatus });
          logInfo(`[Order] Applied gift card ${giftCardCode}: -${giftCardApplied/100} RUB, new balance: ${newBalance/100} RUB`);
        } else {
          logInfo(`[Order] Gift card ${giftCardCode} not valid or insufficient balance`);
        }
      }

      // Calculate final amount to pay: subtotal + delivery - all discounts
      const amountToPay = Math.max(0, orderSubtotal + verifiedDeliveryCost - promoDiscount - loyaltyDiscountApplied - giftCardApplied);
      // Save the final total including delivery and discounts for correct display in emails/receipts
      const finalOrderTotal = amountToPay;
      logInfo(`[Order] Payment calculation: subtotal=${orderSubtotal/100}, delivery=${verifiedDeliveryCost/100}, promoDiscount=${promoDiscount/100}, loyaltyDiscount=${loyaltyDiscountApplied/100}, giftCard=${giftCardApplied/100}, amountToPay=${amountToPay/100} RUB`);

      const discountDetails = {
        subtotal: orderSubtotal,
        deliveryCost: verifiedDeliveryCost,
        promoCode: promoDiscount > 0 ? (promoCode || null) : null,
        promoDiscountPercent: promoDiscount > 0 ? (appliedPromo?.discountPercent || null) : null,
        promoDiscountAmount: promoDiscount,
        promoEligibleItems: promoDiscount > 0 ? promoEligibleItems : [],
        loyaltyPercent: loyaltyPercentApplied,
        loyaltyDiscountAmount: loyaltyDiscountApplied,
        giftCardCode: (giftCardApplied > 0 && giftCardCode) ? giftCardCode : null,
        giftCardAmount: giftCardApplied,
        isWholesale: isWholesale || false,
        // Per-item wholesale discount (from wholesaleDiscountPercent on product).
        // subtotal already reflects discounted prices; this field stores the raw saving
        // so notifications/email can show e.g. "Скидка опт: -500 ₽"
        wholesaleItemDiscountAmount: wholesaleItemDiscountTotal,
      };

      const itemsWithDiscounts = [...orderItems, { _discountDetails: discountDetails }];

      // Partner attribution: only for retail orders, only for approved partners,
      // skip self-purchase by partner. See replit.md "Партнёрская платформа".
      //
      // Priority 1 — promo code attribution: if the applied promo code belongs to a partner,
      //   attribute commission to that partner regardless of referral cookie.
      //   One order = one commission (promo code wins over cookie).
      // Priority 2 — last-click referral: req.body.ref > cookie (server-set).
      //   Body fallback covers Safari ITP / iframe widget cookie blocking.
      let attributedPartnerId: number | undefined;
      let attributedPartner: any = null;
      if (!isWholesale) {
        // Priority 1: promo code linked to a partner
        if (appliedPromo && appliedPromo.partnerId) {
          try {
            const promoPartnerId = Number(appliedPromo.partnerId);
            if (Number.isFinite(promoPartnerId) && promoPartnerId > 0) {
              const promoPartner = await storage.getPartnerById(promoPartnerId);
              if (promoPartner && promoPartner.status === 'approved') {
                if (!userId || promoPartner.userId !== userId) {
                  attributedPartnerId = promoPartner.id;
                  attributedPartner = promoPartner;
                  logInfo(`[Order] Partner attribution via promo code: code=${appliedPromo.code} partnerId=${promoPartner.id}`);
                } else {
                  logInfo(`[Order] Skipping promo-code partner attribution: self-purchase by partner ${promoPartner.id}`);
                }
              }
            }
          } catch (e: any) {
            logError('[Order] Partner promo attribution lookup failed:', e?.message);
          }
        }

        // Priority 2: referral cookie / body ref (only if promo code didn't already set attribution)
        if (!attributedPartnerId) {
          try {
            const bodyRefRaw = (req.body && typeof req.body.ref === 'string') ? req.body.ref : '';
            const cookieRefRaw = (req as any).cookies?.[PARTNER_COOKIE_NAME];
            const refSlugRaw = bodyRefRaw || cookieRefRaw;
            if (typeof refSlugRaw === 'string' && /^[a-z0-9-]{3,40}$/.test(refSlugRaw)) {
              // Use cached lookup to avoid YDB fullscan on every order (60s TTL)
              const partner = await getApprovedPartnerCached(refSlugRaw.toLowerCase());
              if (partner) {
                if (!userId || partner.userId !== userId) {
                  attributedPartnerId = partner.id;
                  attributedPartner = partner;
                  logInfo(`[Order] Partner attribution matched: slug=${refSlugRaw} partnerId=${partner.id} source=${bodyRefRaw ? 'body' : 'cookie'}`);
                } else {
                  logInfo(`[Order] Skipping partner attribution: self-purchase by partner ${partner.id}`);
                }
              }
            }
          } catch (e: any) {
            logError('[Order] Partner attribution lookup failed:', e?.message);
          }
        }
      }

      const order = await storage.createOrder({
        ...input,
        // Только если код реально дал скидку: иначе createOrder увеличит
        // used_count и промокод «сгорит» без выгоды для покупателя.
        promoCode: promoDiscount > 0 ? (input.promoCode ?? undefined) : undefined,
        total: finalOrderTotal,
        isWholesale: isWholesale || false,
        paymentMethod: paymentMethod,
        transportCompany: isWholesale ? transportCompany : undefined,
        items: itemsWithDiscounts,
        userId: userId || undefined,
        partnerId: attributedPartnerId,
        cdekPointCode: cdekPointCode,
        cdekCityCode: cdekCityCode,
        cdekTariffCode: cdekTariffCode,
        cdekDeliveryType: cdekDeliveryType,
        cdekDoorAddress: cdekDoorAddress,
        deliveryService: deliveryService,
        ozonPvzId: deliveryService === "ozon" ? ozonPvzId : undefined,
        ozonPvzAddress: deliveryService === "ozon" ? ozonPvzAddress : undefined,
        ozonShipmentMethodId:
          deliveryService === "ozon"
            ? confirmedOzonShipmentMethodId || requestedOzonShipmentMethodId
            : undefined,
      });

      // Create pending commission for partner-attributed orders.
      // Priority for artists: own merch → artistRate, non-own merch → commissionOverride ?? artistRate.
      // Priority for regular partners: commissionOverride > progressive scale (15/20/25%).
      // After creating the commission, ALL commissions for the month are recalculated at the new rate.
      if (attributedPartnerId && attributedPartner) {
        try {
          const commissionBase = Math.max(0, orderSubtotal - promoDiscount - loyaltyDiscountApplied);
          const now = new Date();
          const monthlyYear = now.getUTCFullYear();
          const monthlyMonth = now.getUTCMonth() + 1;

          if (attributedPartner.isArtist) {
            // Артист как реферер: собственные товары — по artistRate, чужие — по commissionOverride ?? artistRate.
            // Скидки масштабируются пропорционально: ownBase / orderSubtotal * commissionBase.
            const globalPercent = await getGlobalPartnerCommissionPercentCached();

            // Считаем сумму собственных товаров артиста в корзине (до скидок)
            let ownRaw = 0;
            for (let i = 0; i < cartItems.length; i++) {
              const itemArtistSlug = (cartItems[i].product as any).artistSlug as string | null | undefined;
              if (itemArtistSlug === attributedPartner.partnerSlug) {
                ownRaw += orderItems[i].price * orderItems[i].quantity;
              }
            }
            // Масштабируем пропорционально с учётом скидок
            const scaledOwnBase = orderSubtotal > 0 ? Math.round(ownRaw * commissionBase / orderSubtotal) : 0;
            const nonOwnBase = Math.max(0, commissionBase - scaledOwnBase);

            // Собственные товары артиста через его реф-ссылку — реф-комиссия НЕ создаётся.
            // Продажа учитывается только в дашборде артиста (getArtistStatsBySlug).

            // Комиссия за чужие товары (commissionOverride ?? artistRate ?? global)
            if (nonOwnBase > 0) {
              const refRate = attributedPartner.commissionOverride ?? attributedPartner.artistRate ?? globalPercent ?? PARTNER_DEFAULT_COMMISSION_PERCENT;
              const refRateSource = attributedPartner.commissionOverride != null ? 'override' : attributedPartner.artistRate != null ? 'artistRate' : 'global';
              const nonOwnAmount = Math.round(nonOwnBase * refRate / 100);
              await storage.createPartnerCommission({
                partnerId: attributedPartnerId,
                orderId: order.id,
                orderItemsTotal: nonOwnBase,
                commissionPercent: refRate,
                commissionAmount: nonOwnAmount,
                commissionType: 'referral',
              });
              logInfo(`[Order] Artist non-own ref commission: order=${order.id} partner=${attributedPartnerId} base=${nonOwnBase/100} percent=${refRate} (${refRateSource}) amount=${nonOwnAmount/100}`);
            }

          } else if (attributedPartner.commissionOverride != null) {
            // Обычный партнёр с индивидуальной ставкой — прогрессивная шкала не применяется
            const commissionAmount = Math.round(commissionBase * attributedPartner.commissionOverride / 100);
            await storage.createPartnerCommission({
              partnerId: attributedPartnerId,
              orderId: order.id,
              orderItemsTotal: commissionBase,
              commissionPercent: attributedPartner.commissionOverride,
              commissionAmount,
              commissionType: 'referral',
            });
            logInfo(`[Order] Partner commission created: order=${order.id} partner=${attributedPartnerId} base=${commissionBase/100} percent=${attributedPartner.commissionOverride} (override) amount=${commissionAmount/100}`);

          } else {
            // Обычный реф-партнёр: прогрессивная накопительная шкала за текущий месяц
            const monthlyCommissions = await storage.getMonthlyRefCommissions(attributedPartnerId, monthlyYear, monthlyMonth);
            const monthlyTotal = monthlyCommissions.reduce((s, c) => s + c.orderItemsTotal, 0) + commissionBase;
            const effectivePercent = getProgressiveCommissionRate(monthlyTotal);
            const percentSource = `progressive(${(monthlyTotal / 100).toFixed(0)}₽)`;
            const commissionAmount = Math.round(commissionBase * effectivePercent / 100);
            await storage.createPartnerCommission({
              partnerId: attributedPartnerId,
              orderId: order.id,
              orderItemsTotal: commissionBase,
              commissionPercent: effectivePercent,
              commissionAmount,
              commissionType: 'referral',
            });
            logInfo(`[Order] Partner commission created: order=${order.id} partner=${attributedPartnerId} base=${commissionBase/100} percent=${effectivePercent} (${percentSource}) amount=${commissionAmount/100}`);
            await storage.recalcMonthlyCommissions(attributedPartnerId, monthlyYear, monthlyMonth, effectivePercent);
          }
        } catch (e: any) {
          logError('[Order] Failed to create partner commission:', e?.message);
        }
      }

      // Artist commissions: automatically attributed per item via artistSlug on the product.
      // Triggered unconditionally (no ref cookie needed) — the artist earns % on every sale
      // of their merch. Exception: if that same artist was already attributed via ref/promo
      // for this order, skip their artist-commission to avoid double-counting.
      if (!isWholesale) {
        try {
          const artistItemsMap = new Map<string, { totalAmount: number }>();
          for (let i = 0; i < cartItems.length; i++) {
            const artistSlug = (cartItems[i].product as any).artistSlug as string | null | undefined;
            if (!artistSlug) continue;
            const itemAmount = orderItems[i].price * orderItems[i].quantity;
            const entry = artistItemsMap.get(artistSlug);
            if (entry) {
              entry.totalAmount += itemAmount;
            } else {
              artistItemsMap.set(artistSlug, { totalAmount: itemAmount });
            }
          }
          for (const [artistSlug, { totalAmount }] of artistItemsMap) {
            if (totalAmount <= 0) continue;
            const artist = await getApprovedPartnerCached(artistSlug);
            if (!artist || !artist.isArtist || artist.artistRate == null) continue;
            const commissionAmount = Math.round(totalAmount * artist.artistRate / 100);
            await storage.createPartnerCommission({
              partnerId: artist.id,
              orderId: order.id,
              orderItemsTotal: totalAmount,
              commissionPercent: artist.artistRate,
              commissionAmount,
              commissionType: 'artist',
            });
            logInfo(`[Order] Artist commission created: order=${order.id} artist=${artistSlug} base=${totalAmount/100} percent=${artist.artistRate} amount=${commissionAmount/100}`);
          }
        } catch (e: any) {
          logError('[Order] Artist commission error:', e?.message);
        }
      }

      if (isWholesale) {
        await storage.updateOrderStatus(order.id, 'pending');
        logInfo(`[Order] Wholesale order #${order.id} status set to 'pending'`);
      }

      // Send invoice email only for wholesale orders with "invoice" payment method
      if (isWholesale && paymentMethod === "invoice") {
        logInfo(`[Order] Sending invoice for wholesale order #${order.id}`);
        
        let vatRate = 5;
        let vatMode: 'included' | 'on_top' = 'included';
        try {
          const vatSetting = await storage.getBonusSetting("invoice_vat_rate");
          if (vatSetting) {
            const parsed = parseFloat(vatSetting);
            if (!isNaN(parsed) && parsed >= 0 && parsed <= 100) vatRate = parsed;
          }
          const modeSetting = await storage.getBonusSetting("invoice_vat_mode");
          if (modeSetting === 'on_top' || modeSetting === 'included') vatMode = modeSetting;
        } catch (e) {}
        
        const invoiceNum = (await storage.allocateInvoiceNumber()) ?? Date.now();
        storage.saveOrderInvoiceNumber(order.id, invoiceNum).catch(err => logError('[Order] Failed to save invoice number:', err));
        sendInvoiceEmail({
          invoiceNumber: invoiceNum,
          date: new Date(),
          customerName: input.customerName,
          customerPhone: input.customerPhone,
          customerEmail: input.customerEmail,
          transportCompany: transportCompany,
          vatRate: vatRate,
          vatMode: vatMode,
          promoCode: promoCode || undefined,
          promoDiscount: promoDiscount > 0 ? promoDiscount : undefined,
          subjectOverride: `Счет на оплату № ${formatInvoiceNumber(invoiceNum)} — оплата после подтверждения менеджером`,
          managerApprovalRequired: true,
          items: orderItems.map(item => ({
            name: item.productName,
            sku: item.sku || '',
            quantity: item.quantity,
            price: item.price,
          })),
        }).catch(err => logError('[Order] Failed to send invoice:', err));
      }

      const bitrixOrderData: any = {
        id: order.id,
        customerName: input.customerName,
        customerEmail: input.customerEmail,
        customerPhone: input.customerPhone,
        address: input.address,
        total: finalOrderTotal,
        items: orderItems,
        status: 'pending',
        isWholesale: isWholesale || false,
        transportCompany: transportCompany,
        promoCode: promoCode,
        cdekPointCode: cdekPointCode,
        deliveryService: deliveryService,
        discountDetails: discountDetails,
      };
      if (isWholesale && req.user) {
        bitrixOrderData.companyName = req.user.companyName || undefined;
        bitrixOrderData.inn = req.user.inn || undefined;
        bitrixOrderData.kpp = req.user.kpp || undefined;
        bitrixOrderData.legalAddress = req.user.legalAddress || undefined;
        bitrixOrderData.contactPerson = req.user.contactPerson || undefined;
        bitrixOrderData.contactPhone = req.user.contactPhone || undefined;
        bitrixOrderData.storeName = req.user.storeName || undefined;
        bitrixOrderData.storeAddress = req.user.storeAddress || undefined;
      }
      // Notify immediately only for wholesale (invoice) or gift-card-covered orders.
      // For online payment (tbank/yookassa), notification fires after payment webhook.
      if (isWholesale || amountToPay === 0) {
        const itemsForNotify = await enrichItemsWithProductColor(orderItems);
        notifyNewOrder({
          orderId: order.id,
          customerName: input.customerName,
          customerEmail: input.customerEmail,
          customerPhone: input.customerPhone,
          address: input.address,
          total: finalOrderTotal,
          items: itemsForNotify,
          paymentMethod: paymentMethod,
          isWholesale: isWholesale || false,
          promoCode: promoCode,
          transportCompany: transportCompany,
          companyName: isWholesale && req.user ? req.user.companyName : undefined,
          inn: isWholesale && req.user ? req.user.inn : undefined,
          deliveryService: deliveryService,
        });
        vkNotifyNewOrder({
          orderId: order.id,
          customerName: input.customerName,
          customerEmail: input.customerEmail,
          customerPhone: input.customerPhone,
          address: input.address,
          total: finalOrderTotal,
          items: itemsForNotify,
          paymentMethod: paymentMethod,
          isWholesale: isWholesale || false,
          promoCode: promoCode,
          transportCompany: transportCompany,
          companyName: isWholesale && req.user ? req.user.companyName : undefined,
          inn: isWholesale && req.user ? req.user.inn : undefined,
          deliveryService: deliveryService,
        });
      }

      sendOrderToBitrix(bitrixOrderData).then(async (result) => {
        if (result.success && result.dealId) {
          try {
            await storage.updateOrderBitrixDealId(order.id, result.dealId);
          } catch (e: any) {
            logWarn(`[Bitrix24] Failed to save deal ID for order #${order.id}:`, e.message);
          }
        }
      }).catch(err => logError(`[Bitrix24] Failed to send order #${order.id}:`, err.message));

      // Create payment if payment method is specified
      let paymentUrl: string | undefined;
      let confirmationToken: string | undefined;
      
      // Skip payment if gift card covers entire order
      if (amountToPay === 0) {
        logInfo(`[Order] Gift card covers entire order, skipping payment`);
        await storage.updateOrderStatus(order.id, 'paid');
        
        setTimeout(() => {
          storage.getOrderBitrixDealId(order.id).then(dealId => {
            if (!dealId) return;
            syncOrderStatusToBitrix(order.id, 'paid', dealId).catch(err =>
              logError(`[Order GiftCard] Bitrix sync failed for order ${order.id}:`, err?.message || err)
            );
          }).catch(err =>
            logError(`[Order GiftCard] getOrderBitrixDealId failed for order ${order.id}:`, err?.message || err)
          );
        }, 5000);

        createCdekWaybillForOrder(order.id).catch(err => 
          logError(`[Order] CDEK waybill error for gift-card order ${order.id}:`, err.message)
        );
      } else if (paymentMethod === "tbank" && paymentService.isTBankEnabled()) {
        const baseUrl = publicBaseUrl(req.get('host'));
        const receiptItems = orderItems.map(item => ({
          name: item.productName,
          quantity: item.quantity,
          price: item.price,
        }));
        if (verifiedDeliveryCost > 0) {
          receiptItems.push({ name: "Доставка", quantity: 1, price: verifiedDeliveryCost });
        }
        const paymentResult = await paymentService.createPayment({
          amount: amountToPay,
          description: `Заказ #${order.id}`,
          orderId: String(order.id),
          returnUrl: `${baseUrl}/order-success/${order.id}`,
          paymentMethod: "tbank",
          receiptEmail: input.customerEmail,
          receiptItems,
        });
        
        if (paymentResult.success && paymentResult.confirmationUrl) {
          paymentUrl = paymentResult.confirmationUrl;
          if (paymentResult.paymentId) {
            await storage.updateOrderPaymentId(order.id, paymentResult.paymentId);
            orderPaymentIds.set(String(order.id), paymentResult.paymentId); // backup in-memory
          }
          logInfo(`[Payment] T-Bank payment created for order ${order.id}: ${paymentUrl}`);
        } else {
          logError(`[Payment] T-Bank payment failed:`, paymentResult.error);
          notifyError('Оплата T-Bank', `Заказ #${order.id} — не удалось создать платёж`, `Клиент: ${input.customerEmail} | Сумма: ${(amountToPay/100).toFixed(0)} ₽ | Ошибка: ${paymentResult.error}`);
        }
      } else if (paymentMethod === "yookassa" && paymentService.isYooKassaEnabled()) {
        const baseUrl = publicBaseUrl(req.get('host'));
        const paymentResult = await paymentService.createPayment({
          amount: amountToPay,
          description: `Заказ #${order.id}`,
          orderId: String(order.id),
          returnUrl: `${baseUrl}/order-success/${order.id}`,
          paymentMethod: "yookassa",
          useWidget: true,
        });
        
        if (paymentResult.success && paymentResult.confirmationToken) {
          confirmationToken = paymentResult.confirmationToken;
          if (paymentResult.paymentId) {
            await storage.updateOrderPaymentId(order.id, paymentResult.paymentId);
          }
          logInfo(`[Payment] YooKassa widget payment created for order ${order.id}`);
        } else if (paymentResult.success && paymentResult.confirmationUrl) {
          paymentUrl = paymentResult.confirmationUrl;
          if (paymentResult.paymentId) {
            await storage.updateOrderPaymentId(order.id, paymentResult.paymentId);
          }
          logInfo(`[Payment] YooKassa redirect payment created for order ${order.id}: ${paymentUrl}`);
        } else {
          logError(`[Payment] YooKassa payment failed:`, paymentResult.error);
          notifyError('Оплата YooKassa', `Заказ #${order.id} — не удалось создать платёж`, `Клиент: ${input.customerEmail} | Сумма: ${(amountToPay/100).toFixed(0)} ₽ | Ошибка: ${paymentResult.error}`);
        }
      }

      if (amountToPay > 0 && !paymentUrl && !confirmationToken && (paymentMethod === "yookassa" || paymentMethod === "tbank")) {
        logError(`[Payment] No payment info generated for order ${order.id}, method: ${paymentMethod}`);
        notifyError('Платёж не создан', `Заказ #${order.id} удалён — платёжный URL не получен`, `Метод: ${paymentMethod} | Клиент: ${input.customerEmail} | Сумма: ${(amountToPay/100).toFixed(0)} ₽`);
        // Delete the created order to avoid orphaned unpaid orders
        try { await storage.deleteOrder(order.id); } catch {}
        return res.status(500).json({ message: "Не удалось создать платёж. Попробуйте ещё раз или выберите другой способ оплаты." });
      }

      // Clear cart — only for non-online-payment orders.
      // For tbank/yookassa: cart is cleared in the payment webhook after confirmed payment.
      // This prevents the cart from being wiped when user navigates back from the payment page.
      const isOnlinePayment = (['tbank', 'yookassa'] as string[]).includes(paymentMethod) && amountToPay > 0;
      if (!isOnlinePayment) {
        await storage.clearCart(input.sessionId);
      }

      res.status(201).json({ ...order, paymentUrl, confirmationToken });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join('.'),
        });
      }
      throw err;
    }
  });

  // Public CDEK tracking by tracking number
  app.get("/api/track/:trackNumber", async (req, res) => {
    try {
      const trackNumber = req.params.trackNumber;
      if (!trackNumber) {
        return res.status(400).json({ error: "Укажите трек-номер" });
      }
      
      const allOrders = await storage.getOrders();
      const order = allOrders.find(o => {
        if (!o.cdekData) return false;
        try {
          const data = JSON.parse(typeof o.cdekData === 'string' ? o.cdekData : JSON.stringify(o.cdekData));
          return data.cdekNumber === trackNumber || data.orderUuid === trackNumber;
        } catch { return false; }
      });
      
      if (!order) {
        // Ozon Delivery API: номер отправления живёт в addonData.ozonPostingNumber.
        const ozonOrder = allOrders.find(o => {
          if (!o.addonData) return false;
          try {
            const addon = typeof o.addonData === 'string' ? JSON.parse(o.addonData) : o.addonData;
            return addon?.ozonPostingNumber === trackNumber;
          } catch { return false; }
        });
        if (!ozonOrder) {
          return res.status(404).json({ error: "Заказ с таким трек-номером не найден" });
        }

        const tracking = await ozonDeliveryApi.getPostingTracking(trackNumber);
        if (!tracking.success || !tracking.info) {
          const status = tracking.code === "not_found" ? 404 : tracking.code === "not_configured" ? 503 : 502;
          return res.status(status).json({ error: tracking.error || "Не удалось получить статус Ozon" });
        }

        return res.json({
          orderId: ozonOrder.id,
          carrier: "ozon",
          status: ozonOrder.status,
          trackNumber,
          postingNumber: trackNumber,
          lastStatus: tracking.info.statusLabel,
          lastStatusDate: tracking.info.statusChangedAt,
          statuses: tracking.history.map((entry) => ({
            code: entry.status,
            name: entry.label,
            date: entry.changedAt,
          })),
          ozon: {
            status: tracking.info.status,
            statusLabel: tracking.info.statusLabel,
            statusChangedAt: tracking.info.statusChangedAt,
            deliveryType: tracking.info.deliveryType,
            fullAddress: tracking.info.fullAddress,
            estimatedDeliveryDays: tracking.info.estimatedDeliveryDays,
            deliveryAt: tracking.info.deliveryAt,
            storageExpiresAt: tracking.info.storageExpiresAt,
            fetchedAt: tracking.fetchedAt,
            cached: tracking.cached === true,
          },
        });
      }
      
      let cdekInfo: any = {};
      try { cdekInfo = JSON.parse(typeof order.cdekData === 'string' ? order.cdekData : JSON.stringify(order.cdekData)); } catch {}
      
      res.json({
        orderId: order.id,
        carrier: "cdek",
        status: order.status,
        trackNumber: cdekInfo.cdekNumber || null,
        lastStatus: cdekInfo.lastCdekStatusName || null,
        lastStatusDate: cdekInfo.lastCdekStatusDate || null,
        statuses: cdekInfo.cdekStatuses || [],
      });
    } catch (err: any) {
      logError("[Track] Error:", err.message);
      res.status(500).json({ error: "Ошибка отслеживания" });
    }
  });

  // Get order status
  app.get("/api/orders/:orderId/status", async (req, res) => {
    try {
      const orderId = req.params.orderId;
      const order = await storage.getOrder(Number(orderId));
      
      if (!order) {
        return res.status(404).json({ error: "Заказ не найден" });
      }

      // Способ доставки нужен странице успешного заказа, чтобы сразу показать
      // инструкцию Ozon. Номер отправления — только после проверки владельца
      // (он разблокирует отслеживание, поэтому в «быструю» ветку ниже не идёт).
      const deliveryService = (order as any).deliveryService || null;

      // If order already reached a final status, return it immediately — no ownership
      // check needed. T-Bank redirects via securepay.tinkoff.ru cross-domain, which
      // resets SameSite=Lax cookies so the session ID no longer matches. Order IDs are
      // 13-digit timestamp-based values (not guessable); we only expose {status, paid,
      // productIds} — no customer PII.
      if (order.status === "paid" || order.status === "cancelled") {
        let productIds: number[] = [];
        if (order.status === "paid") {
          try {
            const it = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
            if (Array.isArray(it)) productIds = it.map((i: any) => Number(i.productId ?? i.id)).filter((id: number) => !isNaN(id) && id > 0);
          } catch {}
        }
        return res.json({ 
          orderId: order.id,
          status: order.status,
          paid: order.status === "paid",
          productIds,
          items: orderItemsToEcommerceItems(order),
          deliveryService,
        });
      }

      // For pending orders verify ownership. Three accepted proofs:
      //   1) session cookie matches (normal same-domain flow),
      //   2) authenticated user ID matches,
      //   3) order already has a paymentId in YDB — the client submitted payment and
      //      may have lost its session on the T-Bank cross-domain redirect.
      const requestUserId = (req as any).user?.id;
      const ownsViaSession = order.sessionId === (req as any).sessionID;
      const ownsViaUser = !!(requestUserId && order.userId === requestUserId);
      const ownsViaPayment = !!(order.paymentId || orderPaymentIds.get(orderId));
      if (!ownsViaSession && !ownsViaUser && !ownsViaPayment) {
        return res.status(404).json({ error: "Заказ не найден" });
      }

      // Get paymentId from order (YDB) or fallback to in-memory
      const paymentId = order.paymentId || orderPaymentIds.get(orderId);
      
      // Check payment status via T-Bank or YooKassa
      if (paymentId) {
        let paymentStatus: any = null;
        let paymentProvider = "";

        if (paymentService.isTBankEnabled()) {
          paymentStatus = await paymentService.getPaymentStatus(paymentId, "tbank");
          paymentProvider = "T-Bank";
        }
        if (!paymentStatus?.paid && paymentService.isYooKassaEnabled()) {
          paymentStatus = await paymentService.getPaymentStatus(paymentId, "yookassa");
          paymentProvider = "YooKassa";
        }

        if (paymentStatus) {
          logInfo(`[Orders] ${paymentProvider} status for order ${orderId}:`, paymentStatus);
          
          if (paymentStatus.paid && order.status !== "paid") {
            await storage.updateOrderStatus(order.id, "paid");
            
            if (order.userId && !order.isWholesale) {
              try {
                const lr = await storage.accrueOrderLoyalty(order.id);
                if (lr.accrued) logInfo(`[Loyalty] Updated user ${order.userId}: +${order.total / 100} RUB, discount: ${lr.discount}%`);
              } catch (loyaltyErr) {
                logError(`[Loyalty] Error updating user ${order.userId}:`, loyaltyErr);
              }
            }
            
            createCdekWaybillForOrder(order.id).catch(err => 
              logError(`[Orders] CDEK waybill error for order ${order.id}:`, err.message)
            );

            storage.getOrderBitrixDealId(order.id).then(dealId => {
              if (!dealId) return;
              syncOrderStatusToBitrix(order.id, 'paid', dealId).catch(err =>
                logError(`[Payment Poll] Bitrix paid-sync failed for order ${order.id}:`, err?.message || err)
              );
            }).catch(err =>
              logError(`[Payment Poll] getOrderBitrixDealId failed for order ${order.id}:`, err?.message || err)
            );

            let productIds: number[] = [];
            try {
              const it = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
              if (Array.isArray(it)) productIds = it.map((i: any) => Number(i.productId ?? i.id)).filter((id: number) => !isNaN(id) && id > 0);
            } catch {}
            return res.json({
              orderId: order.id,
              status: "paid",
              paid: true,
              productIds,
              items: orderItemsToEcommerceItems(order),
              deliveryService,
              ozonPostingNumber: resolveOzonPostingNumber((order as any).addonData),
            });
          } else if (paymentStatus.status === "canceled") {
            await storage.updateOrderStatus(order.id, "cancelled");

            storage.getOrderBitrixDealId(order.id).then(dealId => {
              if (!dealId) return;
              syncOrderStatusToBitrix(order.id, 'cancelled', dealId).catch(err =>
                logError(`[Payment Poll] Bitrix cancelled-sync failed for order ${order.id}:`, err?.message || err)
              );
            }).catch(err =>
              logError(`[Payment Poll] getOrderBitrixDealId failed for order ${order.id}:`, err?.message || err)
            );

            return res.json({ 
              orderId: order.id,
              status: "cancelled",
              paid: false
            });
          }
        }
      }

      let productIds: number[] = [];
      if (order.status === "paid") {
        try {
          const it = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
          if (Array.isArray(it)) productIds = it.map((i: any) => Number(i.productId ?? i.id)).filter((id: number) => !isNaN(id) && id > 0);
        } catch {}
      }
      res.json({ 
        orderId: order.id,
        status: order.status,
        paid: order.status === "paid",
        productIds,
        deliveryService,
        ozonPostingNumber: resolveOzonPostingNumber((order as any).addonData),
      });
    } catch (err: any) {
      logError("[Orders] Status check error:", err.message);
      res.status(500).json({ error: "Ошибка проверки статуса" });
    }
  });

  // Newsletter subscription with database storage
  app.post("/api/newsletter/subscribe", async (req, res) => {
    try {
      const { email, source } = req.body;
      
      if (!email || typeof email !== 'string') {
        return res.status(400).json({ success: false, message: "Email обязателен" });
      }
      
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return res.status(400).json({ success: false, message: "Некорректный email" });
      }
      
      // Get configured promo codes from admin settings
      let promoCode = source === "popup" ? "WELCOME10" : "WELCOME7";
      try {
        const popupPromoId = await storage.getBonusSetting("popup_promo_id");
        const homepagePromoId = await storage.getBonusSetting("homepage_promo_id");
        const allPromos = await storage.getPromoCodes();
        
        if (source === "popup" && popupPromoId) {
          const promo = allPromos.find((p: any) => String(p.id) === popupPromoId);
          if (promo) promoCode = promo.code;
        } else if (homepagePromoId) {
          const promo = allPromos.find((p: any) => String(p.id) === homepagePromoId);
          if (promo) promoCode = promo.code;
        }
      } catch (e) {
        logWarn('[Newsletter] Could not fetch configured promo codes, using defaults');
      }
      
      // Check if already subscribed
      const existing = await storage.getNewsletterSubscription(email.toLowerCase());
      if (existing) {
        return res.status(200).json({ 
          success: true, 
          message: "Вы уже подписаны", 
          promoCode: existing.promoCodeGiven || promoCode
        });
      }
      
      // Save to database
      await storage.createNewsletterSubscription({
        email: email.toLowerCase(),
        promoCodeGiven: promoCode
      });
      
      logInfo(`[Newsletter] New subscriber: ${email} from ${source || 'unknown'}. Promo: ${promoCode}`);
      
      res.status(201).json({ 
        success: true, 
        message: "Спасибо за подписку!", 
        promoCode 
      });
    } catch (err) {
      logError("[Newsletter] Error:", err);
      res.status(500).json({ success: false, message: "Ошибка сервера" });
    }
  });

  // Middleware: сессия admin ИЛИ API-ключ (для admin-роутов)
  function requireAdminOrApiKey(req: AuthRequest, res: any, next: any) {
    const apiKey = req.headers['x-api-key'] as string;
    if (checkAdminKey(apiKey)) return next();
    if (req.user?.role === 'admin') return next();
    return res.status(401).json({ error: 'Требуется авторизация' });
  }

  // Web Push: публичные + admin-рассылки (вынесено в server/routes/push.ts)
  registerPushRoutes(app, requireAdminOrApiKey);

  // ─────────────────────────────────────────────────────────────────────────────

  // User API - Get my newsletter subscription
  app.get("/api/newsletter/my-subscription", async (req, res) => {
    try {
      const email = String(req.query.email || '').toLowerCase().trim();
      if (!email) return res.json({ subscribed: false });
      const all = await storage.getAllNewsletterSubscriptions();
      const sub = all.find((s: any) => (s.email || '').toLowerCase().trim() === email);
      res.json({ subscribed: !!sub, promoCode: (sub as any)?.promoCodeGiven || (sub as any)?.promo_code_given || null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // User API - Unsubscribe from newsletter
  app.delete("/api/newsletter/my-subscription", async (req, res) => {
    try {
      const { email } = req.body;
      if (!email) return res.status(400).json({ error: "email is required" });
      const all = await storage.getAllNewsletterSubscriptions();
      const sub = all.find((s: any) => (s.email || '').toLowerCase().trim() === String(email).toLowerCase().trim());
      if (!sub) return res.json({ success: true });
      await storage.deleteNewsletterSubscription(Number(sub.id));
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // One-click unsubscribe via token link in newsletter emails
  app.get("/api/newsletter/unsubscribe", async (req, res) => {
    try {
      const email = String(req.query.email || '').toLowerCase().trim();
      const token = String(req.query.token || '');
      if (!email || !token) {
        return res.status(400).send('<html><body style="font-family:Arial;text-align:center;padding:60px"><h2>Ссылка недействительна</h2></body></html>');
      }
      const crypto = await import('crypto');
      const expected = crypto.createHmac('sha256', config.jwt.secret).update(email).digest('hex').slice(0, 32);
      if (token !== expected) {
        return res.status(400).send('<html><body style="font-family:Arial;text-align:center;padding:60px"><h2>Ссылка недействительна или устарела</h2></body></html>');
      }
      const all = await storage.getAllNewsletterSubscriptions();
      const sub = all.find((s: any) => (s.email || '').toLowerCase().trim() === email);
      if (sub) {
        await storage.deleteNewsletterSubscription(Number(sub.id));
        logInfo(`[Newsletter] Unsubscribed via token: ${email}`);
      }
      res.send(`<!DOCTYPE html>
<html lang="ru">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Вы отписались</title></head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="min-height:100vh;">
  <tr><td align="center" style="padding:60px 20px;">
    <div style="max-width:480px;background:#fff;border-radius:10px;padding:48px 40px;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,0.06);">
      <div style="font-size:22px;font-weight:900;letter-spacing:2px;text-transform:uppercase;margin-bottom:24px;">BOOOMERANGS</div>
      <div style="font-size:40px;margin-bottom:16px;">✓</div>
      <h2 style="margin:0 0 12px;font-size:20px;color:#1C1C1C;">Вы отписались от рассылки</h2>
      <p style="margin:0 0 28px;font-size:14px;color:#666;">Вы больше не будете получать письма о новинках. Если захотите снова подписаться — это можно сделать на сайте.</p>
      <a href="https://www.booomerangs.ru" style="display:inline-block;padding:12px 32px;background:#1C1C1C;color:#fff;text-decoration:none;font-size:13px;font-weight:600;border-radius:6px;">Перейти на сайт</a>
    </div>
  </td></tr>
</table>
</body></html>`);
    } catch (err: any) {
      res.status(500).send('<html><body style="font-family:Arial;text-align:center;padding:60px"><h2>Ошибка сервера</h2></body></html>');
    }
  });

  // One-click unsubscribe for preorder newsletter emails
  app.get("/api/preorder/unsubscribe", async (req, res) => {
    try {
      const email = String(req.query.email || '').toLowerCase().trim();
      const token = String(req.query.token || '');
      if (!email || !token) {
        return res.status(400).send('<html><body style="font-family:Arial;text-align:center;padding:60px"><h2>Ссылка недействительна</h2></body></html>');
      }
      const crypto = await import('crypto');
      const expected = crypto.createHmac('sha256', config.jwt.secret).update(email).digest('hex').slice(0, 32);
      if (token !== expected) {
        return res.status(400).send('<html><body style="font-family:Arial;text-align:center;padding:60px"><h2>Ссылка недействительна или устарела</h2></body></html>');
      }
      await storage.updatePreorderSubscriberStatus(email, false);
      logInfo(`[PreorderNotifier] Unsubscribed via token: ${email}`);
      res.send(`<!DOCTYPE html>
<html lang="ru">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Вы отписались</title></head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="min-height:100vh;">
  <tr><td align="center" style="padding:60px 20px;">
    <div style="max-width:480px;background:#fff;border-radius:10px;padding:48px 40px;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,0.06);">
      <div style="font-size:22px;font-weight:900;letter-spacing:2px;text-transform:uppercase;margin-bottom:24px;">BOOOMERANGS</div>
      <div style="font-size:40px;margin-bottom:16px;">✓</div>
      <h2 style="margin:0 0 12px;font-size:20px;color:#1C1C1C;">Вы отписались от уведомлений о предзаказах</h2>
      <p style="margin:0 0 28px;font-size:14px;color:#666;">Вы больше не будете получать письма о новых предзаказах. Если захотите снова подписаться — это можно сделать на сайте.</p>
      <a href="https://www.booomerangs.ru" style="display:inline-block;padding:12px 32px;background:#1C1C1C;color:#fff;text-decoration:none;font-size:13px;font-weight:600;border-radius:6px;">Перейти на сайт</a>
    </div>
  </td></tr>
</table>
</body></html>`);
    } catch (err: any) {
      res.status(500).send('<html><body style="font-family:Arial;text-align:center;padding:60px"><h2>Ошибка сервера</h2></body></html>');
    }
  });

  // One-click unsubscribe for abandoned cart emails
  app.get("/api/abandoned-cart/unsubscribe", async (req, res) => {
    try {
      const email = String(req.query.email || '').toLowerCase().trim();
      const token = String(req.query.token || '');
      if (!email || !token) {
        return res.status(400).send('<html><body style="font-family:Arial;text-align:center;padding:60px"><h2>Ссылка недействительна</h2></body></html>');
      }
      const crypto = await import('crypto');
      const expected = crypto.createHmac('sha256', config.jwt.secret).update(email).digest('hex').slice(0, 32);
      if (token !== expected) {
        return res.status(400).send('<html><body style="font-family:Arial;text-align:center;padding:60px"><h2>Ссылка недействительна или устарела</h2></body></html>');
      }
      await addAbandonedCartUnsub(email);
      logInfo(`[AbandonedCart] Unsubscribed via token: ${email}`);
      res.send(`<!DOCTYPE html>
<html lang="ru">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Вы отписались</title></head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="min-height:100vh;">
  <tr><td align="center" style="padding:60px 20px;">
    <div style="max-width:480px;background:#fff;border-radius:10px;padding:48px 40px;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,0.06);">
      <div style="font-size:22px;font-weight:900;letter-spacing:2px;text-transform:uppercase;margin-bottom:24px;">BOOOMERANGS</div>
      <div style="font-size:40px;margin-bottom:16px;">✓</div>
      <h2 style="margin:0 0 12px;font-size:20px;color:#1C1C1C;">Вы отписались от напоминаний о корзине</h2>
      <p style="margin:0 0 28px;font-size:14px;color:#666;">Вы больше не будете получать письма о забытых товарах в корзине.</p>
      <a href="https://www.booomerangs.ru" style="display:inline-block;padding:12px 32px;background:#1C1C1C;color:#fff;text-decoration:none;font-size:13px;font-weight:600;border-radius:6px;">Перейти на сайт</a>
    </div>
  </td></tr>
</table>
</body></html>`);
    } catch (err: any) {
      res.status(500).send('<html><body style="font-family:Arial;text-align:center;padding:60px"><h2>Ошибка сервера</h2></body></html>');
    }
  });

  // Preorder subscribers + related (server/routes/preorder-subscribers.ts)
  registerPreorderSubscribersRoutes(app, getAdminKey);

  // Admin product delete (server/routes/admin-products.ts)
  registerAdminProductDeleteRoutes(app, getAdminKey);


  // Admin product fixes: colors, sizeStock normalization (server/routes/product-fixes.ts)
  registerProductFixesRoutes(app, getAdminKey);



  // ============ Gift Cards API ============

  // Create gift card table migration
  app.post("/api/migrate-gift-cards-table", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (!expectedKey || apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const result = await storage.migrateGiftCardsTable();
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Get gift cards by batch ID (for success page)
  app.get("/api/gift-cards/batch/:id", async (req, res) => {
    try {
      const batchId = req.params.id;
      const giftCards = await storage.getGiftCards();
      
      // Find cards that were created around the same time as the batch ID
      const batchTime = parseInt(batchId);
      const matchingCards = giftCards.filter(gc => {
        const cardTime = gc.id;
        // Cards within 10 seconds of batch creation
        return Math.abs(cardTime - batchTime) < 10000;
      });
      
      res.json({ giftCards: matchingCards });
    } catch (err: any) {
      logError("[GiftCards] Batch fetch error:", err);
      res.status(500).json({ error: "Ошибка получения сертификатов" });
    }
  });

  // Get gift card amounts (denominations)
  app.get("/api/gift-cards/amounts", async (req, res) => {
    const amounts = [
      { value: 50000, label: "500 ₽" },
      { value: 100000, label: "1 000 ₽" },
      { value: 200000, label: "2 000 ₽" },
      { value: 500000, label: "5 000 ₽" },
      { value: 1000000, label: "10 000 ₽" },
    ];
    res.json(amounts);
  });

  // ============ Bonus System API ============

  // Migrate bonus tables (one-time setup)
  app.post("/api/migrate-bonus-tables", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    
    try {
      const results: string[] = [];
      const { driver: dbDriver } = await import("./db");
      
      const executeSchemeQuery = async (query: string, actionName: string) => {
        try {
          if (!dbDriver) throw new Error("Driver not initialized");
          await dbDriver.tableClient.withSession(async (session: any) => {
            await session.executeQuery(query);
          });
          results.push(`${actionName}: success`);
        } catch (e: any) {
          if (e.message?.includes("already exists") || e.message?.includes("Duplicate column") || e.message?.includes("Member not found")) {
            results.push(`${actionName}: exists/skipped`);
          } else {
            results.push(`${actionName}: error ${e.message}`);
          }
        }
      };

      await executeSchemeQuery(`CREATE TABLE promo_codes (
        id Uint64,
        code Utf8,
        discount_percent Int32,
        discount_amount Int32,
        min_order_amount Int32,
        max_uses Int32,
        used_count Int32,
        is_active Bool,
        starts_at Timestamp,
        expires_at Timestamp,
        can_combine_with_loyalty Bool,
        created_at Timestamp,
        description Utf8,
        applicable_categories Utf8,
        app_only Bool,
        PRIMARY KEY (id)
      )`, "create promo_codes");
      
      await executeSchemeQuery(`ALTER TABLE promo_codes ADD COLUMN description Utf8`, "add description column");
      await executeSchemeQuery(`ALTER TABLE promo_codes ADD COLUMN applicable_categories Utf8`, "add applicable_categories column");
      await executeSchemeQuery(`ALTER TABLE promo_codes ADD COLUMN allow_for_wholesale Bool`, "add allow_for_wholesale column");
      await executeSchemeQuery(`ALTER TABLE promo_codes ADD COLUMN app_only Bool`, "add app_only column");
      await executeSchemeQuery(`ALTER TABLE promo_codes ADD COLUMN preorder_only Bool`, "add preorder_only column");

      await executeSchemeQuery(`CREATE TABLE loyalty_tiers (
        id Uint64,
        name Utf8,
        min_spent Int32,
        discount_percent Int32,
        sort_order Int32,
        PRIMARY KEY (id)
      )`, "create loyalty_tiers");

      await executeSchemeQuery(`CREATE TABLE newsletter_subscriptions (
        id Uint64,
        email Utf8,
        promo_code_given Utf8,
        subscribed_at Timestamp,
        PRIMARY KEY (id)
      )`, "create newsletter_subscriptions");

      await executeSchemeQuery(`CREATE TABLE bonus_settings (
        id Uint64,
        key Utf8,
        value Utf8,
        updated_at Timestamp,
        PRIMARY KEY (id)
      )`, "create bonus_settings");

      await executeSchemeQuery(`CREATE TABLE page_settings (
        id Uint64,
        page_name Utf8,
        section_id Utf8,
        settings Json,
        updated_at Timestamp,
        PRIMARY KEY (id)
      )`, "create page_settings");

      await executeSchemeQuery("ALTER TABLE users ADD COLUMN total_spent Int32", "alter users.total_spent");
      await executeSchemeQuery("ALTER TABLE users ADD COLUMN loyalty_discount Int32", "alter users.loyalty_discount");
      await executeSchemeQuery("ALTER TABLE orders ADD COLUMN promo_code Utf8", "alter orders.promo_code");
      await executeSchemeQuery("ALTER TABLE orders ADD COLUMN created_at Timestamp", "alter orders.created_at");
      await executeSchemeQuery("ALTER TABLE orders ADD COLUMN bitrix_deal_id Utf8", "alter orders.bitrix_deal_id");
      await executeSchemeQuery("ALTER TABLE promo_codes ADD COLUMN description Utf8", "alter promo_codes.description");
      await executeSchemeQuery("ALTER TABLE promo_codes ADD COLUMN applicable_categories Utf8", "alter promo_codes.applicable_categories");
      await executeSchemeQuery("ALTER TABLE promo_codes ADD COLUMN allow_for_wholesale Bool", "alter promo_codes.allow_for_wholesale");
      await executeSchemeQuery("ALTER TABLE promo_codes ADD COLUMN app_only Bool", "alter promo_codes.app_only");
      await executeSchemeQuery("ALTER TABLE orders ADD COLUMN invoice_number Int32", "alter orders.invoice_number");

      // Partner platform tables
      await executeSchemeQuery(`CREATE TABLE partners (
        id Uint64,
        user_id Uint64,
        partner_slug Utf8,
        store_name Utf8,
        contact_name Utf8,
        contact_email Utf8,
        contact_phone Utf8,
        status Utf8,
        commission_override Int32,
        clicks_count Int32,
        total_earned Int64,
        payout_requested Bool,
        created_at Timestamp,
        approved_at Timestamp,
        PRIMARY KEY (id)
      )`, "create partners");

      await executeSchemeQuery(`CREATE TABLE partner_products (
        id Utf8,
        partner_id Uint64,
        product_id Uint64,
        created_at Timestamp,
        PRIMARY KEY (id)
      )`, "create partner_products");

      await executeSchemeQuery(`CREATE TABLE partner_commissions (
        id Uint64,
        partner_id Uint64,
        order_id Uint64,
        order_items_total Int64,
        commission_percent Int32,
        commission_amount Int64,
        status Utf8,
        confirmed_at Timestamp,
        paid_at Timestamp,
        created_at Timestamp,
        PRIMARY KEY (id)
      )`, "create partner_commissions");

      // Defensive ALTERs for partners table (idempotent — skipped if column exists)
      await executeSchemeQuery("ALTER TABLE partners ADD COLUMN contact_phone Utf8", "alter partners.contact_phone");
      await executeSchemeQuery("ALTER TABLE partners ADD COLUMN commission_override Int32", "alter partners.commission_override");
      await executeSchemeQuery("ALTER TABLE partners ADD COLUMN clicks_count Int32", "alter partners.clicks_count");
      await executeSchemeQuery("ALTER TABLE partners ADD COLUMN total_earned Int64", "alter partners.total_earned");
      await executeSchemeQuery("ALTER TABLE partners ADD COLUMN payout_requested Bool", "alter partners.payout_requested");
      await executeSchemeQuery("ALTER TABLE partners ADD COLUMN approved_at Timestamp", "alter partners.approved_at");
      await executeSchemeQuery("ALTER TABLE orders ADD COLUMN partner_id Uint64", "alter orders.partner_id");

      // Manual hold-period for partner commissions (added Apr 2026)
      await executeSchemeQuery("ALTER TABLE partner_commissions ADD COLUMN hold_until Timestamp", "alter partner_commissions.hold_until");

      // Partner payouts history (added Apr 2026)
      await executeSchemeQuery(`CREATE TABLE partner_payouts (
        id Uint64,
        partner_id Uint64,
        amount Int64,
        commission_count Int32,
        commission_ids Utf8,
        method Utf8,
        recipient_name Utf8,
        recipient_details Utf8,
        note Utf8,
        created_by Utf8,
        created_at Timestamp,
        PRIMARY KEY (id)
      )`, "create partner_payouts");

      // Defensive ALTERs for partner_payouts (idempotent — handles user-created table with different shape)
      await executeSchemeQuery("ALTER TABLE partner_payouts ADD COLUMN amount Int64", "alter partner_payouts.amount");
      await executeSchemeQuery("ALTER TABLE partner_payouts ADD COLUMN commission_count Int32", "alter partner_payouts.commission_count");
      await executeSchemeQuery("ALTER TABLE partner_payouts ADD COLUMN commission_ids Utf8", "alter partner_payouts.commission_ids");
      await executeSchemeQuery("ALTER TABLE partner_payouts ADD COLUMN method Utf8", "alter partner_payouts.method");
      await executeSchemeQuery("ALTER TABLE partner_payouts ADD COLUMN recipient_name Utf8", "alter partner_payouts.recipient_name");
      await executeSchemeQuery("ALTER TABLE partner_payouts ADD COLUMN recipient_details Utf8", "alter partner_payouts.recipient_details");
      await executeSchemeQuery("ALTER TABLE partner_payouts ADD COLUMN note Utf8", "alter partner_payouts.note");
      await executeSchemeQuery("ALTER TABLE partner_payouts ADD COLUMN created_by Utf8", "alter partner_payouts.created_by");
      await executeSchemeQuery("ALTER TABLE partner_payouts ADD COLUMN created_at Timestamp", "alter partner_payouts.created_at");

      res.json({ success: true, message: results.join("; ") });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Get all promo codes (admin)
  app.get("/api/promo-codes", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (!expectedKey || apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const codes = await storage.getPromoCodes();
      res.json({ promoCodes: codes });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Create promo code (admin)
  app.post("/api/promo-codes", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (!expectedKey || apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      // Pre-process body to ensure ISO strings are converted to Date objects for Zod
      const body = { ...req.body };
      if (body.startsAt && typeof body.startsAt === 'string') {
        const d = new Date(body.startsAt);
        if (!isNaN(d.getTime())) body.startsAt = d;
      }
      if (body.expiresAt && typeof body.expiresAt === 'string') {
        const d = new Date(body.expiresAt);
        if (!isNaN(d.getTime())) body.expiresAt = d;
      }

      const parsed = insertPromoCodeSchema.safeParse(body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation error", details: parsed.error.errors });
      }
      const code = await storage.createPromoCode(parsed.data);
      invalidateSubscriptionPromosCache();
      res.json(code);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Update promo code (admin)
  app.patch("/api/promo-codes/:id", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (!expectedKey || apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const updates: any = { ...(req.body || {}) };
      for (const k of ["startsAt", "expiresAt"]) {
        if (k in updates) {
          const v = updates[k];
          if (v == null || v === "") {
            updates[k] = null;
          } else {
            const d = new Date(v);
            updates[k] = isNaN(d.getTime()) ? null : d;
          }
        }
      }
      const code = await storage.updatePromoCode(Number(req.params.id), updates);
      invalidateSubscriptionPromosCache();
      res.json(code);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Delete promo code (admin)
  app.delete("/api/promo-codes/:id", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (!expectedKey || apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      await storage.deletePromoCode(Number(req.params.id));
      invalidateSubscriptionPromosCache();
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Batch delete promo codes (admin)
  app.post("/api/promo-codes/batch-delete", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (!expectedKey || apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const raw = Array.isArray(req.body?.ids) ? (req.body.ids as number[]) : [];
      const ids = [...new Set(raw.filter((v) => typeof v === "number" && v > 0))];
      if (ids.length === 0) {
        return res.status(400).json({ error: "ids не указаны" });
      }
      const deleted = await storage.deletePromoCodes(ids);
      // Если удалили промокод, на который ссылается попап/главная — чистим ссылку,
      // чтобы следующий запрос подхватил фолбэк WELCOME10/WELCOME7, а рестарт-инициализатор
      // записал валидный ID заново.
      for (const key of ["popup_promo_id", "homepage_promo_id"]) {
        const ref = await storage.getBonusSetting(key);
        if (ref && ids.includes(Number(ref))) {
          await storage.setBonusSetting(key, "");
          logInfo(`[Promo] Cleared ${key} (referenced deleted promo)`);
        }
      }
      invalidateSubscriptionPromosCache();
      res.json({ success: true, deleted });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Validate promo code (public - for checkout)
  app.post("/api/promo-codes/validate", async (req, res) => {
    try {
      const { code, orderAmount, email, cartItems } = req.body;
      if (!code) {
        return res.status(400).json({ valid: false, message: "Промокод не указан" });
      }
      
      const promo = await storage.getPromoCodeByCode(code);
      if (!promo) {
        return res.status(404).json({ valid: false, message: "Промокод не найден" });
      }
      
      // Check if active
      if (!promo.isActive) {
        return res.json({ valid: false, message: "Промокод неактивен" });
      }
      
      // Check dates
      const now = new Date();
      if (promo.startsAt && new Date(promo.startsAt) > now) {
        return res.json({ valid: false, message: "Промокод ещё не активен" });
      }
      if (promo.expiresAt && new Date(promo.expiresAt) < now) {
        return res.json({ valid: false, message: "Промокод истёк" });
      }
      
      // Check usage limit
      if (promo.maxUses && (promo.usedCount ?? 0) >= promo.maxUses) {
        return res.json({ valid: false, message: "Лимит использований исчерпан" });
      }
      
      // Check wholesale restriction
      const reqUser = (req as any).user;
      const isWholesaleUser = reqUser?.role === 'wholesale' && reqUser?.wholesaleApproved;
      if (isWholesaleUser && !promo.allowForWholesale) {
        return res.json({ valid: false, message: "Этот промокод недоступен для оптовых покупателей" });
      }

      // Check app-only restriction
      if (promo.appOnly && req.headers["x-source"] !== "app") {
        return res.json({ valid: false, message: "Этот промокод доступен только в мобильном приложении" });
      }

      // Канал применения: обычный заказ или оформление предзаказа.
      // context: "preorder" приходит только со страницы предзаказа — именно он
      // открывает коды с флагом «только для розничных предзаказов».
      const scope = checkPromoScope(promo, {
        context: req.body?.context === "preorder" ? "preorder" : "order",
        isWholesale: isWholesaleUser,
        appHeader: req.headers["x-source"] === "app",
      });
      if (!scope.ok) {
        return res.json({ valid: false, message: scope.message });
      }

      // Check per-email usage (one-time promo protection)
      const emailToCheck = email || reqUser?.email;
      if (emailToCheck) {
        const alreadyUsed = await storage.isPromoUsedByEmail(emailToCheck, code);
        if (alreadyUsed) {
          return res.json({ valid: false, message: "Этот промокод уже был использован вами ранее" });
        }
      }

      // Parse applicable categories (if any)
      let applicableCategories: string[] | null = null;
      if (promo.applicableCategories) {
        try {
          applicableCategories = typeof promo.applicableCategories === 'string'
            ? JSON.parse(promo.applicableCategories)
            : promo.applicableCategories;
        } catch { applicableCategories = null; }
      }

      // Compute eligible amount: items matching category (if restricted) AND without a product-level discount
      const promoCatsValidation = applicableCategories ? applicableCategories.map((c: string) => c.toLowerCase().trim()) : null;
      let eligibleAmount: number | null = null;
      if (Array.isArray(cartItems) && cartItems.length > 0) {
        eligibleAmount = cartItems.reduce((sum: number, item: any) => {
          // Category filter (only if promo is restricted to specific categories)
          if (promoCatsValidation && promoCatsValidation.length > 0) {
            const cat = (item.category || '').toLowerCase().trim();
            const sub = (item.subcategory || '').toLowerCase().trim();
            const addlCats = (item.additionalCategories || []) as Array<{ category: string; subcategory: string; subSubcategory?: string }>;
            const addlMatch = addlCats.some((ac: any) =>
              promoCatsValidation.includes((ac.category || '').toLowerCase().trim()) ||
              promoCatsValidation.includes((ac.subcategory || '').toLowerCase().trim())
            );
            if (!promoCatsValidation.includes(cat) && !promoCatsValidation.includes(sub) && !addlMatch) return sum;
          }
          // Exclude items with a product-level discount (promo does not stack with sale prices)
          const hasProductDiscount =
            (item.salePrice && item.salePrice > 0 && item.salePrice < item.price) ||
            (item.discountPercent > 0) ||
            (item.sizeDiscounts && item.size && item.sizeDiscounts[item.size] > 0);
          if (hasProductDiscount) return sum;
          return sum + (item.price * item.quantity);
        }, 0);
        if (eligibleAmount === 0) {
          if (promoCatsValidation && promoCatsValidation.length > 0) {
            const catNames = applicableCategories!.join(', ');
            return res.json({ valid: false, message: `Промокод действует только на: ${catNames}` });
          }
          return res.json({ valid: false, message: 'Промокод не применяется к товарам со скидкой' });
        }
      }
      
      // Check minimum order (against eligible amount or full order)
      const amountToCheck = eligibleAmount ?? orderAmount;
      if (promo.minOrderAmount && amountToCheck && amountToCheck < promo.minOrderAmount) {
        const minRub = promo.minOrderAmount / 100;
        return res.json({ valid: false, message: `Минимальная сумма заказа: ${minRub} ₽` });
      }
      
      // Фиксированная сумма не больше суммы товаров БЕЗ своей скидки: отдаём уже
      // применённую величину, чтобы чекаут не показывал больше, чем спишется.
      const effectiveDiscountAmount = promo.discountAmount && eligibleAmount != null
        ? Math.min(promo.discountAmount, eligibleAmount)
        : promo.discountAmount;

      res.json({
        valid: true,
        code: promo.code,
        discountPercent: promo.discountPercent,
        discountAmount: effectiveDiscountAmount,
        canCombineWithLoyalty: promo.canCombineWithLoyalty,
        applicableCategories,
        eligibleAmount,
      });
    } catch (err: any) {
      res.status(500).json({ valid: false, message: err.message });
    }
  });

  // Публичная проверка промокода для мобильного приложения.
  // Тело: { code: "BMG10", email?: "user@example.com" }.
  // Успех:  { valid: true, discount: { type: "percent"|"fixed", value }, description: "Скидка 10%" }
  // Ошибка: { valid: false, error: "..." }
  app.post("/api/promo/validate", async (req, res) => {
    try {
      const { code, email } = req.body || {};
      if (!code || typeof code !== "string" || !code.trim()) {
        return res.status(400).json({ valid: false, error: "Код не указан" });
      }

      const promo = await storage.getPromoCodeByCode(code.trim());
      if (!promo) return res.json({ valid: false, error: "Код не найден" });
      if (!promo.isActive) return res.json({ valid: false, error: "Код неактивен" });

      const now = new Date();
      if (promo.startsAt && new Date(promo.startsAt) > now) {
        return res.json({ valid: false, error: "Код ещё не активен" });
      }
      if (promo.expiresAt && new Date(promo.expiresAt) < now) {
        return res.json({ valid: false, error: "Срок действия кода истёк" });
      }
      if (promo.maxUses && (promo.usedCount ?? 0) >= promo.maxUses) {
        return res.json({ valid: false, error: "Лимит использований исчерпан" });
      }

      // Проверка app_only: если промокод только для приложения — нужен заголовок x-source: app
      if (promo.appOnly && req.headers["x-source"] !== "app") {
        return res.json({ valid: false, error: "Этот промокод доступен только в мобильном приложении" });
      }

      // Код «только для розничных предзаказов» в приложении не действует.
      if ((promo as any).preorderOnly) {
        return res.json({ valid: false, error: "Этот промокод действует только в предзаказе" });
      }

      // Привязка к покупателю: если приложение передало email — проверяем, что код
      // ещё не использовался этим пользователем (1 раз на пользователя).
      if (email && typeof email === "string" && email.trim()) {
        const used = await storage.isPromoUsedByEmail(email.trim(), code.trim());
        if (used) return res.json({ valid: false, error: "Код уже использован" });
      }

      let discount: { type: "percent" | "fixed"; value: number };
      let description: string;
      if (promo.discountPercent != null && promo.discountPercent > 0) {
        discount = { type: "percent", value: promo.discountPercent };
        description = `Скидка ${promo.discountPercent}%`;
      } else if (promo.discountAmount != null && promo.discountAmount > 0) {
        // discountAmount хранится в копейках; приложению отдаём рубли для отображения
        const rub = Math.round(promo.discountAmount / 100);
        discount = { type: "fixed", value: rub };
        description = `Скидка ${rub} ₽`;
      } else {
        return res.json({ valid: false, error: "У кода не задана скидка" });
      }

      res.json({ valid: true, discount, description });
    } catch (err: any) {
      res.status(500).json({ valid: false, error: err.message });
    }
  });

  // Get loyalty tiers (admin)
  app.get("/api/loyalty-tiers", async (req, res) => {
    try {
      const tiers = await storage.getLoyaltyTiers();
      res.json(tiers);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Create loyalty tier (admin)
  app.post("/api/loyalty-tiers", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (!expectedKey || apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const parsed = insertLoyaltyTierSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation error", details: parsed.error.errors });
      }
      const tier = await storage.createLoyaltyTier(parsed.data);
      res.json(tier);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Update loyalty tier (admin)
  app.patch("/api/loyalty-tiers/:id", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (!expectedKey || apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const tier = await storage.updateLoyaltyTier(Number(req.params.id), req.body);
      res.json(tier);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Delete loyalty tier (admin)
  app.delete("/api/loyalty-tiers/:id", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (!expectedKey || apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      await storage.deleteLoyaltyTier(Number(req.params.id));
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Bonus settings admin (server/routes/bonus-settings.ts)
  registerBonusSettingsRoutes(app, getAdminKey, invalidateSubscriptionPromosCache);

  // Get available payment methods
  app.get("/api/payment-methods", (req, res) => {
    const methods = [];
    if (paymentService.isYooKassaEnabled()) {
      methods.push({ id: "yookassa", name: "ЮKassa", icon: "credit-card" });
    }
    if (paymentService.isTBankEnabled()) {
      methods.push({ id: "tbank", name: "Т-Банк", icon: "credit-card" });
    }
    res.json({ methods, enabled: methods.length > 0, tbankTerminalKey: process.env.TBANK_TERMINAL_KEY || null });
  });

  // Create a new gift card (initiate purchase)
  app.post("/api/gift-cards", async (req, res) => {
    try {
      const { purchaseGiftCardSchema } = await import("@shared/schema");
      const quantity = Math.max(1, Math.min(Number(req.body.quantity) || 1, 10));
      const input = purchaseGiftCardSchema.parse(req.body);
      // Use T-Bank as default if configured, otherwise yookassa
      const defaultPayment = paymentService.isTBankEnabled() ? "tbank" : "yookassa";
      const paymentMethod = (req.body.paymentMethod as "yookassa" | "tbank") || defaultPayment;
      
      const createdCards = [];
      for (let i = 0; i < quantity; i++) {
        // Create pending gift card
        const giftCard = await storage.createGiftCard({
          amount: input.amount,
          balance: input.amount,
          purchaserEmail: input.purchaserEmail,
          purchaserName: input.purchaserName,
          recipientEmail: input.recipientEmail || null,
          recipientName: input.recipientName || null,
          message: input.message || null,
          cardColor: req.body.cardColor || 'black',
          paymentId: null,
          paymentMethod: paymentMethod,
          expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        } as any);
        createdCards.push(giftCard);
      }

      const firstCard = createdCards[0];
      const totalAmount = input.amount * quantity;

      // If payment service is configured, create payment
      const baseUrl = tempPublicOrigin() || process.env.PUBLIC_URL || `https://${req.headers.host}`;
      const returnUrl = `${baseUrl}/gift-cards/success?id=${firstCard.id}`;

      if (paymentService.isYooKassaEnabled() || paymentService.isTBankEnabled()) {
        const amountRub = totalAmount / 100;
        const description = quantity > 1 
          ? `Подарочные карты BOOOMERANGS (${quantity} шт.) на ${amountRub} ₽`
          : `Подарочная карта BOOOMERANGS на ${amountRub} ₽`;

        const useWidget = paymentMethod === "yookassa" || (!paymentMethod && paymentService.isYooKassaEnabled());
        const amountPerCard = input.amount;
        const giftCardReceiptItems = quantity > 1
          ? [{ name: `Подарочная карта BOOOMERANGS (${quantity} шт.)`, quantity: quantity, price: amountPerCard }]
          : [{ name: `Подарочная карта BOOOMERANGS`, quantity: 1, price: totalAmount }];
        const payment = await paymentService.createPayment({
          amount: totalAmount,
          description,
          orderId: quantity > 1 ? `BATCH-${firstCard.id}-${quantity}` : String(firstCard.id),
          returnUrl,
          metadata: { 
            giftCardId: String(firstCard.id), 
            giftCardIds: createdCards.map(c => String(c.id)).join(','),
            type: "gift_card",
            isBatch: quantity > 1 ? "true" : "false"
          },
          paymentMethod,
          useWidget: useWidget,
          receiptEmail: input.purchaserEmail,
          receiptItems: giftCardReceiptItems,
        });

        if (payment.success && payment.paymentId) {
          for (const card of createdCards) {
            await storage.updateGiftCard(card.id, { paymentId: payment.paymentId });
          }
          
          return res.status(201).json({
            success: true,
            giftCard: {
              id: firstCard.id,
              code: firstCard.code,
              amount: firstCard.amount,
              status: firstCard.status,
            },
            giftCards: createdCards,
            paymentUrl: payment.confirmationUrl,
            confirmationToken: payment.confirmationToken,
            message: payment.confirmationToken ? undefined : "Перенаправление на страницу оплаты...",
          });
        } else {
          logError("[GiftCards] Payment creation failed:", payment.error);
        }
      }
      
      // Fallback if payment not configured
      res.status(201).json({
        success: true,
        giftCard: {
          id: firstCard.id,
          code: firstCard.code,
          amount: firstCard.amount,
          status: firstCard.status,
        },
        giftCards: createdCards,
        message: "Подарочные карты созданы. Оплата временно недоступна.",
      });
    } catch (err: any) {
      logError("[GiftCards] Create error:", err);
      if (err.name === "ZodError") {
        return res.status(400).json({ error: err.errors[0]?.message || "Ошибка валидации" });
      }
      res.status(500).json({ error: "Ошибка создания подарочной карты" });
    }
  });

  // T-Bank webhook for gift cards is handled by the main T-Bank webhook handler above
  // YooKassa webhook is handled by the main handler at /api/webhooks/yookassa above

  // Validate gift card code (check balance)
  app.get("/api/gift-cards/validate/:code", async (req, res) => {
    try {
      const { code } = req.params;
      const giftCard = await storage.getGiftCardByCode(code.toUpperCase());
      
      if (!giftCard) {
        return res.status(404).json({ valid: false, error: "Карта не найдена" });
      }
      
      if (giftCard.status === "pending") {
        return res.status(400).json({ valid: false, error: "Карта ещё не оплачена" });
      }
      
      if (giftCard.status === "used") {
        return res.status(400).json({ valid: false, error: "Карта уже использована" });
      }
      
      if (new Date() > giftCard.expiresAt) {
        return res.status(400).json({ valid: false, error: "Срок действия карты истёк" });
      }
      
      res.json({
        valid: true,
        balance: giftCard.balance,
        expiresAt: giftCard.expiresAt,
      });
    } catch (err: any) {
      logError("[GiftCards] Validate error:", err);
      res.status(500).json({ error: "Ошибка проверки карты" });
    }
  });

  // Apply gift card to order (redeem)
  app.post("/api/gift-cards/redeem", async (req, res) => {
    try {
      const { code, amount, userId } = req.body;
      
      if (!code || !amount) {
        return res.status(400).json({ error: "Код и сумма обязательны" });
      }
      
      const updatedCard = await storage.redeemGiftCard(
        code.toUpperCase(), 
        userId || 0, 
        amount
      );
      
      res.json({
        success: true,
        newBalance: updatedCard.balance,
        amountUsed: amount,
        status: updatedCard.status,
      });
    } catch (err: any) {
      logError("[GiftCards] Redeem error:", err);
      res.status(400).json({ error: err.message || "Ошибка использования карты" });
    }
  });

  // Admin orders management (server/routes/admin-orders.ts)
  registerAdminOrdersRoutes(app, getAdminKey);

  registerYandexMetrikaRoutes(app, getAdminKey);

  // Admin content: gift cards, reviews, stock notifications, email image upload (server/routes/admin-content.ts)
  registerAdminContentRoutes(app, getAdminKey);

  // Mailings + review-requests admin (server/routes/mailings.ts)
  registerMailingsRoutes(app, getAdminKey);

  // Page settings API (public read, admin write)
  // Page settings (server/routes/page-settings.ts)
  registerPageSettingsRoutes(app, getAdminKey, autoAddSubcategory);

  // Радио «Дикая Мята»: «сейчас играет» для полоски эфира (server/routes/radio.ts)
  registerRadioRoutes(app);

  // Admin SEO + media upload (server/routes/admin-seo.ts)
  registerAdminSeoRoutes(app, getAdminKey);

  // Admin users + loyalty (server/routes/admin-users.ts)
  registerAdminUsersRoutes(app, getAdminKey);

  // Diagnostics: журнал ошибок, статистика запросов, кэши (ТЗ №5)
  registerAdminDiagnosticsRoutes(app, getAdminKey);

  // Wholesale admin (server/routes/wholesale.ts)
  registerWholesaleAdminRoutes(app, getAdminKey, authMiddleware);

  // Public: Get subscription promo settings (for homepage/popup display)
  app.get("/api/subscription-promos", async (req, res) => {
    try {
      // Serve from in-memory cache when fresh — avoids ~12 YDB queries per call.
      if (subscriptionPromosCache && Date.now() < subscriptionPromosCache.expires) {
        return res.json(subscriptionPromosCache.data);
      }

      const popupPromoId = await storage.getBonusSetting("popup_promo_id");
      const homepagePromoId = await storage.getBonusSetting("homepage_promo_id");
      const popupEnabled = (await storage.getBonusSetting("popup_enabled")) || "true";
      
      const allPromos = await storage.getPromoCodes();
      
      const popupPromo = resolveSubscriptionPromo(allPromos, popupPromoId, "WELCOME10");
      const homepagePromo = resolveSubscriptionPromo(allPromos, homepagePromoId, "WELCOME7");
      
      // New customization fields
      const popupTitle = (await storage.getBonusSetting("popup_title")) || "ЭКСКЛЮЗИВНОЕ ПРЕДЛОЖЕНИЕ";
      const popupSubtitle = (await storage.getBonusSetting("popup_subtitle")) || "NEW_MEMBER_BONUS";
      const popupDescription = (await storage.getBonusSetting("popup_description")) || "Скидка на первый заказ при подписке на рассылку. Будьте первыми, кто узнаёт о новых дропах.";
      const popupButtonText = (await storage.getBonusSetting("popup_button_text")) || "ПОЛУЧИТЬ СКИДКУ";
      const popupSuccessTitle = (await storage.getBonusSetting("popup_success_title")) || "ДОБРО ПОЖАЛОВАТЬ!";
      const popupSuccessText = (await storage.getBonusSetting("popup_success_text")) || "Ваш промокод на скидку";
      const popupDelay = parseInt((await storage.getBonusSetting("popup_delay")) || "4000");
      const popupPlaceholder = (await storage.getBonusSetting("popup_placeholder")) || "Ваш email";
      const popupCloseText = (await storage.getBonusSetting("popup_close_text")) || "Продолжить покупки";

      // Return only public info (code, discount, isActive)
      const payload = {
        popup: popupPromo ? {
          code: popupPromo.code,
          discountPercent: popupPromo.discountPercent,
          isActive: popupPromo.isActive,
          enabled: popupEnabled === "true",
          settings: {
            title: popupTitle,
            subtitle: popupSubtitle,
            description: popupDescription,
            buttonText: popupButtonText,
            successTitle: popupSuccessTitle,
            successText: popupSuccessText,
            delay: popupDelay,
            placeholder: popupPlaceholder,
            closeText: popupCloseText
          }
        } : null,
        homepage: homepagePromo ? {
          code: homepagePromo.code,
          discountPercent: homepagePromo.discountPercent,
          isActive: homepagePromo.isActive
        } : null
      };

      subscriptionPromosCache = {
        data: payload,
        expires: Date.now() + SUBSCRIPTION_PROMOS_TTL_MS,
      };

      res.json(payload);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Admin popup-promo (server/routes/admin-promo.ts)
  registerAdminPromoRoutes(app, getAdminKey, invalidateSubscriptionPromosCache);

  // Get user's gift cards (by email)
  app.get("/api/gift-cards/my", async (req, res) => {
    try {
      const email = req.query.email as string;
      if (!email) {
        return res.status(400).json({ error: "Email обязателен" });
      }
      
      const cards = await storage.getGiftCardsByEmail(email);
      res.json(cards.map(card => ({
        id: card.id,
        code: card.code,
        amount: card.amount,
        balance: card.balance,
        status: card.status,
        expiresAt: card.expiresAt,
        createdAt: card.createdAt,
      })));
    } catch (err: any) {
      logError("[GiftCards] Get my cards error:", err);
      res.status(500).json({ error: "Ошибка получения карт" });
    }
  });

  // Admin gift-cards activate/resend (server/routes/admin-giftcards.ts)
  registerAdminGiftCardRoutes(app, getAdminKey);

  // Wholesale XML feed + preorder slides (server/routes/wholesale.ts)
  registerWholesaleFeedRoutes(app, authMiddleware);
  registerWholesaleSlidesRoutes(app);

  registerDadataRoutes(app);

  // Public endpoint: текст активной версии юридического документа.
  // Используется на странице регистрации партнёра и admin-просмотрщиком.
  app.get("/api/legal-documents/:slug", async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    try {
      const doc = await storage.getActiveLegalDocument(req.params.slug);
      if (!doc) return res.status(404).json({ error: "Документ не найден" });
      res.json({
        id: doc.id,
        slug: doc.slug,
        version: doc.version,
        title: doc.title,
        body: doc.body,
        bodyHash: doc.bodyHash,
        createdAt: doc.createdAt,
      });
    } catch (e: any) {
      logError("[Legal Public]", e);
      res.status(500).json({ error: e?.message || "Ошибка загрузки документа" });
    }
  });

  // Wholesale preorder products admin (server/routes/wholesale.ts)
  registerWholesalePreorderProductsRoutes(app);

  // ==================== Preorder Routes ====================

  app.get("/api/preorder/products", async (req, res) => {
    try {
      const products = await storage.getPreorderProducts();
      const group = req.query.group as string | undefined;
      const result = group
        ? products.filter((p: any) => p.preorderGroup === group)
        : products;
      res.json(result);
    } catch (err: any) {
      logError("[Preorder] Get products error:", err.message);
      res.status(500).json({ error: "Failed to get preorder products" });
    }
  });

  // Список коллабораций предзаказа (для публичной страницы /concept)
  // Стиль карточки кампании на /concept: пластинка, постер, кассета, стикер-лист.
  // Неизвестное значение (старые записи, чужая форма) сохраняем как «пластинка».
  const normalizeCampaignCardStyle = (value: unknown): "vinyl" | "poster" | "cassette" | "sticker" =>
    value === "poster" || value === "cassette" || value === "sticker" ? value : "vinyl";

  app.get("/api/preorder/campaigns", async (_req, res) => {
    try {
      const products = await storage.getPreorderProducts();

      // Уникальные slugи групп из товаров
      const slugsFromProducts = [
        ...new Set(
          products.map((p: any) => p.preorderGroup).filter(Boolean) as string[]
        ),
      ];

      // Дополнительные кампании из ручного списка (без товаров)
      const campaignsListSettings = await storage.getPageSettings("concept_campaigns");
      const manualSlugs: string[] = campaignsListSettings?.list?.slugs || [];

      const allSlugs = [...new Set([...slugsFromProducts, ...manualSlugs])];

      const campaigns = await Promise.all(
        allSlugs.map(async (slug) => {
          const settings = await storage.getPageSettings(`concept_campaign_${slug}`);
          const hero = settings?.hero || {};
          const groupProducts = sortPreorderProducts(
            products.filter((p: any) => p.preorderGroup === slug),
            { [slug]: parsePreorderOrderIds(settings) },
          );
          const activeCount = groupProducts.filter(
            (p: any) => (p.preorderStatus || "collecting") === "collecting"
          ).length;
          return {
            slug,
            title: hero.title || slug,
            subtitle: hero.subtitle || "",
            coverImage: hero.coverImage || hero.heroImage || groupProducts[0]?.images?.[0] || groupProducts[0]?.imageUrl || "",
            badgeImage: hero.badgeImage || "",
            productOrder: groupProducts.map((p: any) => String(p.id)),
            productCount: groupProducts.length,
            activeProductCount: activeCount,
            visible: hero.visible !== false,
            cardStyle: normalizeCampaignCardStyle(hero.cardStyle),
          };
        })
      );

      res.json(campaigns.filter((c) => c.visible));
    } catch (err: any) {
      logError("[Preorder] Get campaigns error:", err.message);
      res.status(500).json({ error: "Failed to get campaigns" });
    }
  });

  // Все кампании для админки (включая скрытые)
  app.get("/api/admin/preorder/campaigns", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) return res.status(401).json({ error: "Unauthorized" });

    try {
      const products = await storage.getPreorderProducts();
      const slugsFromProducts = [
        ...new Set(
          products.map((p: any) => p.preorderGroup).filter(Boolean) as string[]
        ),
      ];
      const campaignsListSettings = await storage.getPageSettings("concept_campaigns");
      const manualSlugs: string[] = campaignsListSettings?.list?.slugs || [];
      const allSlugs = [...new Set([...slugsFromProducts, ...manualSlugs])];

      const campaigns = await Promise.all(
        allSlugs.map(async (slug) => {
          const settings = await storage.getPageSettings(`concept_campaign_${slug}`);
          const hero = settings?.hero || {};
          const groupProducts = sortPreorderProducts(
            products.filter((p: any) => p.preorderGroup === slug),
            { [slug]: parsePreorderOrderIds(settings) },
          );
          return {
            slug,
            title: hero.title || slug,
            subtitle: hero.subtitle || "",
            coverImage: hero.coverImage || hero.heroImage || groupProducts[0]?.images?.[0] || groupProducts[0]?.imageUrl || "",
            dedicatedCoverImage: hero.coverImage || "",
            badgeImage: hero.badgeImage || "",
            heroImage: hero.heroImage || "",
            heroImageMobile: hero.heroImageMobile || "",
            logoUrl: hero.logoUrl || "",
            description: hero.description || "",
            seoTitle: hero.seoTitle || "",
            seoDescription: hero.seoDescription || "",
            products: groupProducts.map((p: any) => ({
              id: String(p.id),
              name: p.name,
              imageUrl: (p.images && p.images[0]) || p.imageUrl || p.thumbnailUrl || "",
            })),
            productCount: groupProducts.length,
            activeProductCount: groupProducts.filter(
              (p: any) => (p.preorderStatus || "collecting") === "collecting"
            ).length,
            visible: hero.visible !== false,
            cardStyle: normalizeCampaignCardStyle(hero.cardStyle),
          };
        })
      );

      res.json(campaigns);
    } catch (err: any) {
      logError("[Preorder] Admin get campaigns error:", err.message);
      res.status(500).json({ error: "Failed to get campaigns" });
    }
  });

  // Создать или обновить кампанию (сохраняет настройки + добавляет в список)
  app.post("/api/admin/preorder/campaigns", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) return res.status(401).json({ error: "Unauthorized" });

    try {
      const { slug, title, subtitle, heroImage, heroImageMobile, heroImageAlt, badgeImage, coverImage, logoUrl, description, seoTitle, seoDescription, visible, cardStyle } = req.body;
      if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
        return res.status(400).json({ error: "Slug обязателен и должен содержать только строчные буквы, цифры и дефисы" });
      }

      // Читаем существующие настройки чтобы не потерять поля которых нет в форме
      const existingSettings = await storage.getPageSettings(`concept_campaign_${slug}`);
      const existingHero = existingSettings?.hero || {};

      // Сохраняем настройки кампании — merge: существующие поля + новые значения из формы
      await storage.setPageSectionSettings(`concept_campaign_${slug}`, "hero", {
        ...existingHero,
        title: title !== undefined ? (title || "") : (existingHero.title || ""),
        subtitle: subtitle !== undefined ? (subtitle || "") : (existingHero.subtitle || ""),
        heroImage: heroImage !== undefined ? (heroImage || "") : (existingHero.heroImage || ""),
        heroImageMobile: heroImageMobile !== undefined ? (heroImageMobile || "") : (existingHero.heroImageMobile || ""),
        heroImageAlt: heroImageAlt !== undefined ? (heroImageAlt || "") : (existingHero.heroImageAlt || ""),
        badgeImage: badgeImage !== undefined ? (badgeImage || "") : (existingHero.badgeImage || ""),
        coverImage: coverImage !== undefined ? (coverImage || "") : (existingHero.coverImage || ""),
        logoUrl: logoUrl !== undefined ? logoUrl : (existingHero.logoUrl || ""),
        description: description !== undefined ? (description || "") : (existingHero.description || ""),
        seoTitle: seoTitle !== undefined ? (seoTitle || "") : (existingHero.seoTitle || ""),
        seoDescription: seoDescription !== undefined ? (seoDescription || "") : (existingHero.seoDescription || ""),
        visible: visible !== undefined ? (visible !== false) : (existingHero.visible !== false),
        cardStyle: cardStyle !== undefined ? normalizeCampaignCardStyle(cardStyle) : normalizeCampaignCardStyle(existingHero.cardStyle),
      });

      // Добавляем slug в мастер-список (если нет)
      const existingList = await storage.getPageSettings("concept_campaigns");
      const currentSlugs: string[] = existingList?.list?.slugs || [];
      if (!currentSlugs.includes(slug)) {
        await storage.setPageSectionSettings("concept_campaigns", "list", {
          slugs: [...currentSlugs, slug],
        });
      }

      res.json({ success: true, slug });
    } catch (err: any) {
      logError("[Preorder] Create campaign error:", err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Удалить кампанию из списка
  app.delete("/api/admin/preorder/campaigns/:slug", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) return res.status(401).json({ error: "Unauthorized" });

    try {
      const { slug } = req.params;

      // Убираем из мастер-списка
      const existingList = await storage.getPageSettings("concept_campaigns");
      const currentSlugs: string[] = existingList?.list?.slugs || [];
      await storage.setPageSectionSettings("concept_campaigns", "list", {
        slugs: currentSlugs.filter((s) => s !== slug),
      });

      // Скрываем кампанию (не удаляем настройки, чтобы не потерять)
      await storage.setPageSectionSettings(`concept_campaign_${slug}`, "hero", {
        ...(await storage.getPageSettings(`concept_campaign_${slug}`))?.hero,
        visible: false,
      });

      // Сбрасываем привязку у всех товаров с этим preorderGroup
      try {
        const allProducts = await storage.getProducts();
        const bound = allProducts.filter((p: any) => p.preorderGroup === slug);
        await Promise.all(bound.map((p: any) => storage.updateProduct(p.id, { preorderGroup: "" } as any)));
        if (bound.length > 0) logInfo(`[Preorder] Cleared preorderGroup for ${bound.length} products`);
      } catch (clearErr: any) {
        logWarn("[Preorder] Could not clear product bindings:", clearErr.message);
      }

      res.json({ success: true });
    } catch (err: any) {
      logError("[Preorder] Delete campaign error:", err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Порядок товаров внутри коллаборации: стрелки в админке (вкладка «Коллаборации»).
  // Хранится в page_settings(`concept_campaign_<slug>`) → section product_order.
  app.post("/api/admin/preorder/campaigns/:slug/products/order", async (req, res) => {
    const expectedKey = getAdminKey();
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== expectedKey) return res.status(401).json({ error: "Unauthorized" });

    try {
      const { slug } = req.params;
      const ids: string[] = Array.isArray(req.body?.ids)
        ? req.body.ids.map((id: unknown) => String(id))
        : [];

      const products = await storage.getPreorderProducts();
      const groupIds = products
        .filter((p: any) => p.preorderGroup === slug)
        .map((p: any) => String(p.id));

      if (ids.length === 0 || ids.length !== groupIds.length || new Set(ids).size !== ids.length) {
        return res.status(400).json({ error: "Передайте все товары этой коллаборации без повторов" });
      }
      const allowed = new Set(groupIds);
      if (!ids.every((id) => allowed.has(id))) {
        return res.status(400).json({ error: "В списке есть товар из другой коллаборации" });
      }

      const pageName = `concept_campaign_${slug}`;
      const existing = await storage.getPageSettings(pageName);
      await storage.setPageSectionSettings(pageName, "product_order", {
        ...(existing?.product_order || {}),
        ids,
      });
      // Прогреваем кэш сразу: его читает bot-ssr (иначе порядок для роботов
      // откатится на «id по убыванию» до следующего запроса админки).
      await storage.getPageSettings(pageName);

      res.json({ success: true, ids });
    } catch (err: any) {
      logError("[Preorder] Save product order error:", err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/preorder/order", authMiddleware, async (req: any, res) => {
    try {
      const user = req.user;
      if (!user) {
        return res.status(401).json({ error: "Для оформления предзаказа необходимо авторизоваться" });
      }

      const { productId, color, customerName, customerEmail, customerPhone, customerLastName, customerFirstName, customerMiddleName, address, paymentMethod, items: reqItems, cdekPointCode, cdekCityCode, cdekTariffCode, cdekPointAddress, cdekDeliverySum, promoCode } = req.body;
      if (!productId) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      if (!customerLastName?.trim() || !customerFirstName?.trim()) {
        return res.status(400).json({ error: "Необходимо указать фамилию и имя" });
      }
      if (!customerEmail?.trim() || !customerEmail.includes("@")) {
        return res.status(400).json({ error: "Необходимо указать корректный email" });
      }
      const fullName = [customerLastName?.trim(), customerFirstName?.trim(), customerMiddleName?.trim()].filter(Boolean).join(" ");
      const finalName = fullName || customerName || user?.name || user?.email || "Клиент";
      const finalEmail = customerEmail?.trim() || user?.email || "";
      const finalPhone = customerPhone || user?.phone || "";

      const product = await storage.getProduct(productId);
      if (!product) return res.status(404).json({ error: "Товар не найден" });
      if (!(product as any).preorderEnabled) return res.status(400).json({ error: "Предзаказ для этого товара недоступен" });
      if ((product as any).preorderStatus !== "collecting") return res.status(400).json({ error: "Сбор предзаказов завершён" });

      const deadline = (product as any).preorderDeadline;
      if (deadline && new Date(deadline) < new Date()) {
        return res.status(400).json({ error: "Срок приёма предзаказов истёк. Следите за обновлениями — возможно, будет новый сбор!" });
      }

      const sizeItems: Array<{ size?: string; quantity: number }> = Array.isArray(reqItems) && reqItems.length > 0
        ? reqItems.filter((i: any) => i.quantity > 0)
        : [{ size: undefined, quantity: 1 }];

      const totalQty = sizeItems.reduce((s: number, i: any) => s + i.quantity, 0);
      let deliveryCost = 0;
      if (cdekDeliverySum && cdekCityCode) {
        try {
          const packageWeight = Math.max(500, totalQty * CDEK_ITEM_WEIGHT_GRAMS);
          const tariffs = await cdekService.calculateTariffs({
            from_location: { code: CDEK_SENDER_CITY_CODE },
            to_location: { code: Number(cdekCityCode) },
            packages: [{ weight: packageWeight, length: CDEK_DEFAULT_PACKAGE.length, width: CDEK_DEFAULT_PACKAGE.width, height: CDEK_DEFAULT_PACKAGE.height }],
          });
          if (tariffs && tariffs.length > 0) {
            const matchingTariff = cdekTariffCode ? tariffs.find((t: any) => t.tariff_code === Number(cdekTariffCode)) : null;
            const cheapest = tariffs.reduce((min: any, t: any) => t.delivery_sum < min.delivery_sum ? t : min, tariffs[0]);
            const serverCost = (matchingTariff?.delivery_sum || cheapest.delivery_sum) * 100;
            const tolerance = Math.round(serverCost * 0.20);
            deliveryCost = Math.abs(Number(cdekDeliverySum) - serverCost) <= tolerance ? Number(cdekDeliverySum) : serverCost;
            logInfo(`[Preorder] CDEK delivery verified: client=${Number(cdekDeliverySum)/100}, server=${serverCost/100}, used=${deliveryCost/100} RUB`);
          }
        } catch (err: any) {
          logInfo(`[Preorder] CDEK verification failed, no delivery charge: ${err.message}`);
          deliveryCost = 0;
        }
      }
      const isWholesaleUser = isApprovedWholesaleUser(user);

      const orderItems = sizeItems.map((item: any) => {
        // "(40-45)" ↔ "40-45". OneSize — настоящий размер только если он есть
        // у товара (характеристика 1С или остаток), иначе это заглушка.
        const resolvedSize = resolveOrderSize(item.size, {
          hasCharacteristic: !!resolveSizeCharacteristicId((product as any).sizeCharacteristicIds, item.size),
          hasSizeStock: hasOneSizeStock((product as any).sizeStock),
        });
        const sizeCharGuid = resolvedSize.size
          ? resolveSizeCharacteristicId((product as any).sizeCharacteristicIds, resolvedSize.size)
          : undefined;
        return {
          productId: product.id,
          productExternalId: (product as any).externalId || String(product.id),
          productName: product.name,
          sku: (product as any).sku || "",
          quantity: item.quantity,
          price: resolveItemPrice(product as any, { isWholesale: isWholesaleUser, size: item.size, userWholesaleDiscount: (user?.wholesaleDiscount ?? 0) - (user?.wholesaleMarkup ?? 0) }).price,
          size: resolvedSize.size,
          sizeIsOneSize: resolvedSize.isOneSize,
          color: color || undefined,
          sizeCharacteristicId: sizeCharGuid,
          imageUrl: (product as any).images?.[0] || product.imageUrl || '',
        };
      });

      const orderItemsSubtotal = orderItems.reduce((s: number, i: any) => s + i.price * i.quantity, 0);
      const promoResult = await applyPromoToOrder({
        promoCode,
        customerEmail: finalEmail,
        isWholesale: isWholesaleUser,
        context: "preorder",
        items: orderItems.map(it => ({ price: it.price, quantity: it.quantity, size: it.size, product })),
      });
      const promoDiscount = promoResult.promoDiscount;
      // Позиции, на которые лёг промокод (товары со своей скидкой не в счёт):
      // их перечисляет уведомление в ВК.
      const promoEligibleItems = promoDiscount > 0
        ? selectPromoEligibleItems(orderItems.map((it: any) => ({ ...it, product })))
            .map((it: any) => ({ productName: it.productName, size: it.size ?? null, color: it.color ?? null, quantity: it.quantity, price: it.price }))
        : [];
      const totalPrice = orderItemsSubtotal + deliveryCost - promoDiscount;

      const order = await storage.createOrder({
        sessionId: req.sessionID || `preorder-${Date.now()}`,
        paymentMethod: paymentMethod || (paymentService.isTBankEnabled() ? "tbank" : "yookassa"),
        customerName: finalName,
        customerEmail: finalEmail,
        customerPhone: finalPhone,
        address: address || '',
        items: promoDiscount > 0
          ? [...orderItems, { _discountDetails: { subtotal: orderItemsSubtotal, deliveryCost, promoCode: promoCode || null, promoDiscountPercent: promoResult.appliedPromo?.discountPercent || null, promoDiscountAmount: promoDiscount, promoEligibleItems, loyaltyPercent: 0, loyaltyDiscountAmount: 0, isWholesale: isWholesaleUser } }]
          : orderItems,
        total: totalPrice,
        promoCode: promoDiscount > 0 ? promoCode : undefined,
        userId: user?.id,
      });

      await storage.updateOrderPreorderFields(order.id, {
        isPreorder: true,
        depositPaid: false,
        remainingAmount: 0,
      });

      if (cdekPointCode || cdekCityCode) {
        const cdekData = JSON.stringify({
          pointCode: cdekPointCode || undefined,
          cityCode: cdekCityCode ? Number(cdekCityCode) : undefined,
          tariffCode: cdekTariffCode ? Number(cdekTariffCode) : 136,
          pointAddress: cdekPointAddress || undefined,
          deliveryCost: deliveryCost || undefined,
        });
        await storage.updateOrderCdekData(order.id, cdekData);
      }

      let paymentUrl: string | undefined;
      let preorderConfirmationToken: string | undefined;
      const baseUrl = publicBaseUrl(req.get('host'));

      const chosenMethod = paymentMethod || (paymentService.isTBankEnabled() ? "tbank" : "yookassa");
      const useMethod = chosenMethod === "yookassa" && paymentService.isYooKassaEnabled() ? "yookassa"
        : chosenMethod === "tbank" && paymentService.isTBankEnabled() ? "tbank"
        : paymentService.isTBankEnabled() ? "tbank"
        : paymentService.isYooKassaEnabled() ? "yookassa"
        : null;

      if (useMethod) {
        const preorderReceiptItems = orderItems.map((item: any) => ({
          name: item.productName,
          quantity: item.quantity,
          price: item.price,
        }));
        if (deliveryCost > 0) {
          preorderReceiptItems.push({ name: "Доставка", quantity: 1, price: deliveryCost });
        }
        const paymentResult = await paymentService.createPayment({
          amount: totalPrice,
          description: `Предзаказ #${order.id}`,
          orderId: `PREORDER-${order.id}`,
          returnUrl: `${baseUrl}/order-success/${order.id}`,
          paymentMethod: useMethod,
          useWidget: useMethod === "yookassa",
          receiptEmail: finalEmail,
          receiptItems: preorderReceiptItems,
        });

        if (paymentResult.success && paymentResult.confirmationToken) {
          preorderConfirmationToken = paymentResult.confirmationToken;
          if (paymentResult.paymentId) {
            await storage.updateOrderPaymentId(order.id, paymentResult.paymentId);
          }
        } else if (paymentResult.success && paymentResult.confirmationUrl) {
          paymentUrl = paymentResult.confirmationUrl;
          if (paymentResult.paymentId) {
            await storage.updateOrderPaymentId(order.id, paymentResult.paymentId);
          }
        }
      }

      if (!paymentUrl && !preorderConfirmationToken) {
        logError("[Preorder] Payment not generated for order", order.id);
        return res.status(500).json({ error: "Не удалось инициировать оплату. Попробуйте позже." });
      }

      res.status(201).json({ orderId: order.id, paymentUrl, confirmationToken: preorderConfirmationToken, isPreorder: true });
    } catch (err: any) {
      logError("[Preorder] Create order error:", err.message);
      res.status(500).json({ error: "Произошла ошибка при создании предзаказа. Попробуйте позже." });
    }
  });

  app.post("/api/preorder/:orderId/pay-remaining", authMiddleware, async (req: any, res) => {
    try {
      const orderId = Number(req.params.orderId);
      const { paymentMethod } = req.body || {};
      const order = await storage.getOrder(orderId);
      if (!order) return res.status(404).json({ error: "Order not found" });
      if (!(order as any).isPreorder) return res.status(400).json({ error: "Not a preorder" });
      if (!(order as any).depositPaid) return res.status(400).json({ error: "Deposit not yet paid" });

      const remainingAmount = (order as any).remainingAmount || Math.round(order.total / 2);
      if (remainingAmount <= 0) return res.status(400).json({ error: "No remaining amount" });

      const items = Array.isArray(order.items) ? order.items : JSON.parse(String(order.items) || '[]');
      const productId = items[0]?.productId;
      if (productId) {
        const product = await storage.getProduct(productId);
        if (product) {
          const status = (product as any).preorderStatus;
          if (status !== "production" && status !== "shipping") {
            return res.status(400).json({ error: "Remaining payment is not available yet" });
          }
        }
      }

      let paymentUrl: string | undefined;
      let remainConfirmationToken: string | undefined;
      const baseUrl = publicBaseUrl(req.get('host'));

      const chosenMethod = paymentMethod || (paymentService.isTBankEnabled() ? "tbank" : "yookassa");
      const useMethod = chosenMethod === "yookassa" && paymentService.isYooKassaEnabled() ? "yookassa"
        : chosenMethod === "tbank" && paymentService.isTBankEnabled() ? "tbank"
        : paymentService.isTBankEnabled() ? "tbank"
        : paymentService.isYooKassaEnabled() ? "yookassa"
        : null;

      if (useMethod) {
        const remainReceiptItems = [{ name: `Предзаказ #${orderId} — остаток`, quantity: 1, price: remainingAmount }];
        const paymentResult = await paymentService.createPayment({
          amount: remainingAmount,
          description: `Предзаказ #${orderId} — остаток оплаты`,
          orderId: `PREORDER-REMAINING-${orderId}`,
          returnUrl: `${baseUrl}/order-success/${orderId}`,
          paymentMethod: useMethod,
          useWidget: useMethod === "yookassa",
          receiptEmail: order.customerEmail,
          receiptItems: remainReceiptItems,
        });
        if (paymentResult.success && paymentResult.confirmationToken) {
          remainConfirmationToken = paymentResult.confirmationToken;
          if (paymentResult.paymentId) {
            await storage.updateOrderPreorderFields(orderId, { preorderPaymentId: paymentResult.paymentId });
          }
        } else if (paymentResult.success && paymentResult.confirmationUrl) {
          paymentUrl = paymentResult.confirmationUrl;
          if (paymentResult.paymentId) {
            await storage.updateOrderPreorderFields(orderId, { preorderPaymentId: paymentResult.paymentId });
          }
        }
      }

      if (!paymentUrl && !remainConfirmationToken) return res.status(500).json({ error: "Payment creation failed" });
      res.json({ paymentUrl, confirmationToken: remainConfirmationToken, remainingAmount });
    } catch (err: any) {
      logError("[Preorder] Pay remaining error:", err.message);
      res.status(500).json({ error: "Failed to create remaining payment" });
    }
  });

  app.get("/api/preorder/my-orders", authMiddleware, async (req: any, res) => {
    try {
      if (!req.user?.id) return res.status(401).json({ error: "Not authenticated" });
      const orders = await storage.getPreorderOrdersByUser(req.user.id);

      const enrichedOrders = await Promise.all(orders.map(async (order: any) => {
        const items = Array.isArray(order.items) ? order.items : JSON.parse(String(order.items) || '[]');
        const productId = items[0]?.productId;
        let productPreorder = null;
        if (productId) {
          const product = await storage.getProduct(productId);
          if (product) {
            productPreorder = {
              preorderGoal: (product as any).preorderGoal || 0,
              preorderCurrent: (product as any).preorderCurrent || 0,
              preorderDeadline: (product as any).preorderDeadline || null,
              preorderProductionDate: (product as any).preorderProductionDate || null,
              preorderShippingDate: (product as any).preorderShippingDate || null,
              preorderStatus: (product as any).preorderStatus || null,
              productName: product.name,
              productImage: (product as any).images?.[0] || product.imageUrl || '',
            };
          }
        }
        let parsedCdekData: any = {};
        try {
          const raw = order.cdekData;
          if (raw) {
            parsedCdekData = typeof raw === 'string' ? JSON.parse(raw) : raw;
          }
        } catch {}
        const orderPreorderStatus = parsedCdekData?.preorderStatus || null;
        return { ...order, productPreorder, orderPreorderStatus };
      }));

      res.set('Cache-Control', 'no-store').json(enrichedOrders);
    } catch (err: any) {
      logError("[Preorder] My orders error:", err.message);
      res.status(500).json({ error: "Failed to get preorder orders" });
    }
  });

  // ==================== Retail Pickup Points (regular checkout) ====================

  app.get("/api/retail/pickup-points", async (_req, res) => {
    try {
      const points = await storage.getRetailPickupPoints();
      res.json(points);
    } catch (err: any) {
      logError("[RetailPickupPoints] Get error:", err.message);
      res.status(500).json({ error: "Failed to get retail pickup points" });
    }
  });

  app.get("/api/admin/retail/pickup-points", authMiddleware, requireAdminRole, async (_req, res) => {
    try {
      const points = await storage.getRetailPickupPoints();
      res.json(points);
    } catch (err: any) {
      res.status(500).json({ error: "Failed to get retail pickup points" });
    }
  });

  app.post("/api/admin/retail/pickup-points", authMiddleware, requireAdminRole, async (req, res) => {
    try {
      const { id, name, date, city, address, isActive } = req.body;
      if (!name || !city || !address) return res.status(400).json({ error: "name, city, address required" });
      const points = await storage.getRetailPickupPoints();
      const newPoint = {
        id: id || `retail-pickup-${Date.now()}`,
        name: String(name),
        date: date ? String(date) : "",
        city: String(city),
        address: String(address),
        isActive: isActive !== false,
      };
      points.push(newPoint);
      await storage.saveRetailPickupPoints(points);
      res.status(201).json(newPoint);
    } catch (err: any) {
      res.status(500).json({ error: "Failed to create retail pickup point" });
    }
  });

  app.put("/api/admin/retail/pickup-points/:id", authMiddleware, requireAdminRole, async (req, res) => {
    try {
      const { id } = req.params;
      const points = await storage.getRetailPickupPoints();
      const idx = points.findIndex((p: any) => p.id === id);
      if (idx === -1) return res.status(404).json({ error: "Not found" });
      points[idx] = { ...points[idx], ...req.body, id };
      await storage.saveRetailPickupPoints(points);
      res.json(points[idx]);
    } catch (err: any) {
      res.status(500).json({ error: "Failed to update retail pickup point" });
    }
  });

  app.delete("/api/admin/retail/pickup-points/:id", authMiddleware, requireAdminRole, async (req, res) => {
    try {
      const { id } = req.params;
      const points = await storage.getRetailPickupPoints();
      const filtered = points.filter((p: any) => p.id !== id);
      await storage.saveRetailPickupPoints(filtered);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: "Failed to delete retail pickup point" });
    }
  });

  // ==================== Preorder Pickup Points ====================

  app.get("/api/preorder/pickup-points", async (_req, res) => {
    try {
      const points = await storage.getPickupPoints();
      res.json(points);
    } catch (err: any) {
      logError("[PickupPoints] Get error:", err.message);
      res.status(500).json({ error: "Failed to get pickup points" });
    }
  });

  app.get("/api/admin/preorder/pickup-points", authMiddleware, requireAdminRole, async (_req, res) => {
    try {
      const points = await storage.getPickupPoints();
      res.json(points);
    } catch (err: any) {
      res.status(500).json({ error: "Failed to get pickup points" });
    }
  });

  app.post("/api/admin/preorder/pickup-points", authMiddleware, requireAdminRole, async (req, res) => {
    try {
      const { id, name, date, city, address, isActive } = req.body;
      if (!name || !city || !address) return res.status(400).json({ error: "name, city, address required" });
      const points = await storage.getPickupPoints();
      const newPoint = {
        id: id || `pickup-${Date.now()}`,
        name: String(name),
        date: date ? String(date) : "",
        city: String(city),
        address: String(address),
        isActive: isActive !== false,
      };
      points.push(newPoint);
      await storage.savePickupPoints(points);
      res.status(201).json(newPoint);
    } catch (err: any) {
      res.status(500).json({ error: "Failed to create pickup point" });
    }
  });

  app.put("/api/admin/preorder/pickup-points/:id", authMiddleware, requireAdminRole, async (req, res) => {
    try {
      const { id } = req.params;
      const points = await storage.getPickupPoints();
      const idx = points.findIndex((p: any) => p.id === id);
      if (idx === -1) return res.status(404).json({ error: "Not found" });
      points[idx] = { ...points[idx], ...req.body, id };
      await storage.savePickupPoints(points);
      res.json(points[idx]);
    } catch (err: any) {
      res.status(500).json({ error: "Failed to update pickup point" });
    }
  });

  app.delete("/api/admin/preorder/pickup-points/:id", authMiddleware, requireAdminRole, async (req, res) => {
    try {
      const { id } = req.params;
      const points = await storage.getPickupPoints();
      const filtered = points.filter((p: any) => p.id !== id);
      await storage.savePickupPoints(filtered);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: "Failed to delete pickup point" });
    }
  });

  // ==================== Multi-Product Preorder Order ====================

  app.post("/api/preorder/order-multi", authMiddleware, async (req: any, res) => {
    try {
      const {
        customerLastName, customerFirstName, customerMiddleName,
        customerEmail, customerPhone,
        address, paymentMethod, items: reqItems,
        deliveryType, pickupPointId,
        cdekPointCode, cdekPointAddress, cdekCityCode, cdekTariffCode, cdekDeliverySum,
        promoCode,
      } = req.body;

      if (!customerLastName?.trim() || !customerFirstName?.trim()) {
        return res.status(400).json({ error: "Необходимо указать фамилию и имя" });
      }
      if (!customerEmail?.trim() || !customerEmail.includes("@")) {
        return res.status(400).json({ error: "Необходимо указать корректный email" });
      }
      if (!Array.isArray(reqItems) || reqItems.length === 0) {
        return res.status(400).json({ error: "Корзина пуста" });
      }

      const fullName = [customerLastName.trim(), customerFirstName.trim(), customerMiddleName?.trim()].filter(Boolean).join(" ");
      let deliveryCost = 0;

      const orderItems = reqItems.filter((i: any) => i.quantity > 0).map((i: any) => ({
        productId: Number(i.productId),
        productName: String(i.productName || ""),
        quantity: Number(i.quantity),
        price: Number(i.price),
        size: i.size || undefined,
        sizeIsOneSize: undefined as true | undefined,
        color: i.color || undefined,
        imageUrl: i.imageUrl || undefined,
        // Ниже заполняются сверкой с БД — номенклатура, артикул и GUID
        // характеристики нужны для выгрузки позиции в 1С.
        productExternalId: undefined as string | undefined,
        sku: undefined as string | undefined,
        sizeCharacteristicId: undefined as string | undefined,
      }));

      if (orderItems.length === 0) {
        return res.status(400).json({ error: "Нет товаров с ненулевым количеством" });
      }

      // Проверяем остатки — только если sizeStock явно задан (не чистый предзаказ без стока)
      const preorderStockIssues: { productName: string; requested: number; available: number; size?: string }[] = [];
      for (const item of orderItems) {
        try {
          const product = await storage.getProduct(item.productId);
          if (!product) continue;
          const sizeStockMap = (product as any).sizeStock as Record<string, number> | null;
          if (!sizeStockMap || Object.keys(sizeStockMap).length === 0) continue;
          const sizeKey = item.size || "ONE SIZE";
          const avail = resolveSizeStock(sizeStockMap, sizeKey);
          if (avail !== undefined && item.quantity > avail) {
            preorderStockIssues.push({
              productName: item.productName,
              requested: item.quantity,
              available: avail,
              size: item.size || undefined,
            });
          }
        } catch { continue; }
      }
      if (preorderStockIssues.length > 0) {
        const details = preorderStockIssues.map(si =>
          `${si.productName}${si.size ? ` (${si.size})` : ''}: запрошено ${si.requested}, в наличии ${si.available}`
        ).join('; ');
        return res.status(400).json({
          message: `Недостаточно товара: ${details}`,
          code: "STOCK_INSUFFICIENT",
          stockIssues: preorderStockIssues,
        });
      }

      // Detect wholesale invoice preorder
      const isWholesaleUser = isApprovedWholesaleUser(req.user);
      const isWholesalePreorder = !!(isWholesaleUser && paymentMethod === "invoice");
      const transportCompany: string | undefined = isWholesalePreorder ? (req.body.transportCompany || "cdek") : undefined;

      // Verify prices against database — do not trust client-provided prices
      const promoProducts: Record<number, any> = {};
      for (const item of orderItems) {
        const product = await storage.getProduct(item.productId);
        if (!product) {
          return res.status(400).json({ error: `Товар ${item.productId} не найден` });
        }
        if (!(product as any).preorderEnabled) {
          return res.status(400).json({ error: `Товар "${product.name}" недоступен для предзаказа` });
        }
        // Цена считается так же, как её видит покупатель: оптовая цена со скидкой
        // для опта, salePrice/discountPercent для розницы.
        item.price = resolveItemPrice(product as any, { isWholesale: isWholesaleUser, userWholesaleDiscount: (req.user?.wholesaleDiscount ?? 0) - (req.user?.wholesaleMarkup ?? 0) }).price;
        item.productName = product.name;
        // Данные для 1С: предзаказ раньше не заполнял их вообще, поэтому позиция
        // уходила в 1С без номенклатуры, артикула и характеристики.
        item.productExternalId = (product as any).externalId || String(product.id);
        item.sku = (product as any).sku || "";
        const resolvedSize = resolveOrderSize(item.size, {
          hasCharacteristic: !!resolveSizeCharacteristicId((product as any).sizeCharacteristicIds, item.size),
          hasSizeStock: hasOneSizeStock((product as any).sizeStock),
        });
        item.size = resolvedSize.size;
        item.sizeIsOneSize = resolvedSize.isOneSize;
        item.sizeCharacteristicId = resolvedSize.size
          ? resolveSizeCharacteristicId((product as any).sizeCharacteristicIds, resolvedSize.size)
          : undefined;
        promoProducts[item.productId] = product;
      }

      // Verify delivery cost via CDEK if city code is provided; otherwise no charge
      if (cdekDeliverySum && cdekCityCode) {
        try {
          const totalItemCount = orderItems.reduce((s: number, i: any) => s + i.quantity, 0);
          const packageWeight = Math.max(500, totalItemCount * CDEK_ITEM_WEIGHT_GRAMS);
          const tariffs = await cdekService.calculateTariffs({
            from_location: { code: CDEK_SENDER_CITY_CODE },
            to_location: { code: Number(cdekCityCode) },
            packages: [{ weight: packageWeight, length: CDEK_DEFAULT_PACKAGE.length, width: CDEK_DEFAULT_PACKAGE.width, height: CDEK_DEFAULT_PACKAGE.height }],
          });
          if (tariffs && tariffs.length > 0) {
            const matchingTariff = cdekTariffCode ? tariffs.find((t: any) => t.tariff_code === Number(cdekTariffCode)) : null;
            const cheapest = tariffs.reduce((min: any, t: any) => t.delivery_sum < min.delivery_sum ? t : min, tariffs[0]);
            const serverCost = (matchingTariff?.delivery_sum || cheapest.delivery_sum) * 100;
            const tolerance = Math.round(serverCost * 0.20);
            deliveryCost = Math.abs(Number(cdekDeliverySum) - serverCost) <= tolerance ? Number(cdekDeliverySum) : serverCost;
            logInfo(`[Preorder Multi] CDEK delivery verified: client=${Number(cdekDeliverySum)/100}, server=${serverCost/100}, used=${deliveryCost/100} RUB`);
          }
        } catch (err: any) {
          logInfo(`[Preorder Multi] CDEK verification failed, no delivery charge: ${err.message}`);
          deliveryCost = 0;
        }
      }

      const orderItemsSubtotal = orderItems.reduce((s: number, i: any) => s + i.price * i.quantity, 0);
      const promoResult = await applyPromoToOrder({
        promoCode,
        customerEmail: customerEmail.trim(),
        isWholesale: isWholesaleUser,
        context: "preorder",
        items: orderItems.map(it => ({ price: it.price, quantity: it.quantity, size: it.size, product: promoProducts[it.productId] })),
      });
      const promoDiscount = promoResult.promoDiscount;
      // Позиции, на которые лёг промокод (товары со своей скидкой не в счёт):
      // их перечисляет уведомление в ВК.
      const promoEligibleItems = promoDiscount > 0
        ? selectPromoEligibleItems(orderItems.map((it: any) => ({ ...it, product: promoProducts[it.productId] })))
            .map((it: any) => ({ productName: it.productName, size: it.size ?? null, color: it.color ?? null, quantity: it.quantity, price: it.price }))
        : [];
      const totalPrice = orderItemsSubtotal + deliveryCost - promoDiscount;

      const order = await storage.createOrder({
        sessionId: req.sessionID || `preorder-multi-${Date.now()}`,
        paymentMethod: isWholesalePreorder ? "invoice" : (paymentMethod || (paymentService.isTBankEnabled() ? "tbank" : "yookassa")),
        customerName: fullName,
        customerEmail: customerEmail.trim(),
        customerPhone: customerPhone || "",
        address: address || "",
        items: promoDiscount > 0
          ? [...orderItems, { _discountDetails: { subtotal: orderItemsSubtotal, deliveryCost, promoCode: promoCode || null, promoDiscountPercent: promoResult.appliedPromo?.discountPercent || null, promoDiscountAmount: promoDiscount, promoEligibleItems, loyaltyPercent: 0, loyaltyDiscountAmount: 0, isWholesale: isWholesaleUser } }]
          : orderItems,
        total: totalPrice,
        promoCode: promoDiscount > 0 ? promoCode : undefined,
        userId: req.user?.id,
      });

      await storage.updateOrderPreorderFields(order.id, {
        isPreorder: true,
        depositPaid: false,
        remainingAmount: 0,
      });

      if (cdekPointCode || cdekCityCode) {
        await storage.updateOrderCdekData(order.id, JSON.stringify({
          pointCode: cdekPointCode || undefined,
          cityCode: cdekCityCode ? Number(cdekCityCode) : undefined,
          tariffCode: cdekTariffCode ? Number(cdekTariffCode) : 136,
          pointAddress: cdekPointAddress || undefined,
          deliveryCost: deliveryCost || undefined,
          deliveryType: deliveryType || "cdek",
          pickupPointId: pickupPointId || undefined,
        }));
      } else if (pickupPointId) {
        await storage.updateOrderCdekData(order.id, JSON.stringify({
          deliveryType: "pickup",
          pickupPointId,
        }));
      }

      // ── Оптовый предзаказ по счёту ──────────────────────────────────────
      if (isWholesalePreorder) {
        await storage.updateOrderStatus(order.id, 'pending');

        // Генерируем и отправляем счёт
        let vatRate = 5;
        let vatMode: 'included' | 'on_top' = 'included';
        try {
          const vatSetting = await storage.getBonusSetting("invoice_vat_rate");
          if (vatSetting) { const p = parseFloat(vatSetting); if (!isNaN(p) && p >= 0 && p <= 100) vatRate = p; }
          const modeSetting = await storage.getBonusSetting("invoice_vat_mode");
          if (modeSetting === 'on_top' || modeSetting === 'included') vatMode = modeSetting;
        } catch {}

        const invoiceNum = (await storage.allocateInvoiceNumber()) ?? Date.now();
        storage.saveOrderInvoiceNumber(order.id, invoiceNum).catch(err => logError('[Preorder Multi] Failed to save invoice number:', err));
        sendInvoiceEmail({
          invoiceNumber: invoiceNum,
          date: new Date(),
          customerName: fullName,
          customerPhone: customerPhone || "",
          customerEmail: customerEmail.trim(),
          customerInn: req.user?.inn || undefined,
          transportCompany: transportCompany,
          vatRate,
          vatMode,
          depositPercent: 50,
          subjectOverride: `Счет на предоплату 50% — Оптовый предзаказ #${order.id} — BMGBRAND`,
          noteText: `Спасибо за ваш предзаказ! 🎉<br>Это счёт на <strong>предоплату 50%</strong> от суммы заказа. Оставшиеся 50% выставим перед отгрузкой.${address ? `<br><br><strong>Адрес доставки:</strong> ${address}` : ""}`,
          items: orderItems.map((i: any) => ({
            name: `[Предзаказ] ${i.productName}${i.size && !isOneSize(i.size) ? ` (${i.size})` : ""}`,
            sku: i.sku || '',
            quantity: i.quantity,
            price: i.price,
          })),
        }).catch(err => logError('[Preorder Multi] Failed to send invoice:', err));

        // Telegram и VK — уведомления менеджерам с меткой [ОПТОВЫЙ ПРЕДЗАКАЗ]
        const user = req.user;
        const notifyAddress = [
          `[ОПТОВЫЙ ПРЕДЗАКАЗ]`,
          address || "",
        ].filter(Boolean).join("\n");
        notifyNewOrder({
          orderId: order.id,
          customerName: fullName,
          customerEmail: customerEmail.trim(),
          customerPhone: customerPhone || "",
          address: notifyAddress,
          total: totalPrice,
          items: orderItems,
          paymentMethod: "invoice",
          isWholesale: true,
          transportCompany,
          companyName: user?.companyName,
          inn: user?.inn,
        });
        vkNotifyNewOrder({
          orderId: order.id,
          customerName: fullName,
          customerEmail: customerEmail.trim(),
          customerPhone: customerPhone || "",
          address: notifyAddress,
          total: totalPrice,
          items: orderItems,
          paymentMethod: "invoice",
          isWholesale: true,
          transportCompany,
          companyName: user?.companyName,
          inn: user?.inn,
        });

        logInfo(`[Preorder Multi] Wholesale invoice order ${order.id} created, ${orderItems.length} items, total ${totalPrice}`);
        return res.status(201).json({ orderId: order.id, invoiceSent: true, isPreorder: true });
      }

      // ── Розничный предзаказ — онлайн-оплата ─────────────────────────────
      const baseUrl = publicBaseUrl(req.get('host'));
      const chosenMethod = paymentMethod || (paymentService.isTBankEnabled() ? "tbank" : "yookassa");
      const useMethod = chosenMethod === "yookassa" && paymentService.isYooKassaEnabled() ? "yookassa"
        : chosenMethod === "tbank" && paymentService.isTBankEnabled() ? "tbank"
        : paymentService.isTBankEnabled() ? "tbank"
        : paymentService.isYooKassaEnabled() ? "yookassa"
        : null;

      let paymentUrl: string | undefined;
      let confirmationToken: string | undefined;

      if (useMethod) {
        const receiptItems = orderItems.map((i: any) => ({
          name: i.productName,
          quantity: i.quantity,
          price: i.price,
        }));
        if (deliveryCost > 0) {
          receiptItems.push({ name: "Доставка", quantity: 1, price: deliveryCost });
        }

        const paymentResult = await paymentService.createPayment({
          amount: totalPrice,
          description: `Предзаказ (multi) #${order.id}`,
          orderId: `PREORDER-MULTI-${order.id}`,
          returnUrl: `${baseUrl}/order-success/${order.id}`,
          paymentMethod: useMethod,
          useWidget: useMethod === "yookassa",
          receiptEmail: customerEmail.trim(),
          receiptItems,
        });

        if (paymentResult.success && paymentResult.confirmationToken) {
          confirmationToken = paymentResult.confirmationToken;
          if (paymentResult.paymentId) await storage.updateOrderPaymentId(order.id, paymentResult.paymentId);
        } else if (paymentResult.success && paymentResult.confirmationUrl) {
          paymentUrl = paymentResult.confirmationUrl;
          if (paymentResult.paymentId) await storage.updateOrderPaymentId(order.id, paymentResult.paymentId);
        }
      }

      if (!paymentUrl && !confirmationToken) {
        logError("[Preorder Multi] Payment not generated for order", order.id);
        return res.status(500).json({ error: "Не удалось инициировать оплату. Попробуйте позже." });
      }

      logInfo(`[Preorder Multi] Order ${order.id} created, ${orderItems.length} items, total ${totalPrice}`);
      res.status(201).json({ orderId: order.id, paymentUrl, confirmationToken, isPreorder: true });
    } catch (err: any) {
      logError("[Preorder Multi] Create order error:", err.message);
      res.status(500).json({ error: "Произошла ошибка при создании предзаказа. Попробуйте позже." });
    }
  });

  // Wholesale preorder order creation (server/routes/wholesale.ts)
  registerWholesalePreorderOrderRoute(app, authMiddleware, enrichItemsWithProductColor);

  app.get("/api/admin/preorder/orders", async (req: any, res) => {
    const apiKey = req.headers["x-api-key"];
    const expectedKey = getAdminKey();
    if (!expectedKey || apiKey !== expectedKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const allOrders = await storage.getOrders();
      const preorderOrders = allOrders.filter((o: any) => o.isPreorder === true);

      const productCache: Record<number, any> = {};
      const userCache: Record<string, any> = {};

      const parsedOrders = preorderOrders.map((order: any) => {
        const items = Array.isArray(order.items) ? order.items : JSON.parse(String(order.items) || '[]');
        return { order, items, productId: items[0]?.productId, userId: order.userId };
      });

      const uniqueProductIds = [...new Set(parsedOrders.map(o => o.productId).filter(Boolean))] as number[];
      const uniqueUserIds = [...new Set(parsedOrders.map(o => o.userId).filter(Boolean).map(String))] as string[];

      // allSettled — one failed product lookup must not nuke the whole list.
      const productResults = await Promise.allSettled(uniqueProductIds.map(async (pid) => {
        const p = await storage.getProduct(pid);
        if (p) {
          productCache[pid] = {
            id: p.id, name: p.name, price: p.price,
            thumbnailUrl: (p as any).thumbnailUrl || p.imageUrl,
            preorderGoal: (p as any).preorderGoal || 0,
            preorderCurrent: (p as any).preorderCurrent || 0,
            preorderStatus: (p as any).preorderStatus || "collecting",
            preorderDeadline: (p as any).preorderDeadline || null,
            artistSlug: (p as any).artistSlug || null,
          };
        }
      }));
      const failedProducts = productResults.filter(r => r.status === 'rejected');
      if (failedProducts.length) {
        logWarn(`[Preorder] ${failedProducts.length}/${productResults.length} product lookups failed`);
      }

      await Promise.all(uniqueUserIds.map(async (uid) => {
        try {
          const user = await authStorage.getUserById(Number(uid));
          if (user) userCache[uid] = user;
        } catch {}
      }));

      const enriched = parsedOrders.map(({ order, items, productId, userId }) => {
        const product = productId ? productCache[productId] || null : null;
        const cached = userId ? userCache[String(userId)] : null;
        // Order form data takes priority over account data
        const customerName = order.customerName || cached?.name || cached?.email || "Unknown";
        const customerEmail = order.customerEmail || cached?.email || "";
        const customerPhone = order.customerPhone || (cached as any)?.phone || "";
        let cdekInfo: any = null;
        if (order.cdekData) {
          try { cdekInfo = JSON.parse(typeof order.cdekData === 'string' ? order.cdekData : JSON.stringify(order.cdekData)); } catch {}
        }
        return {
          orderId: order.id, userId: userId || null,
          customerName, customerEmail, customerPhone,
          address: order.address || "", total: order.total,
          depositPaid: order.depositPaid || false, remainingAmount: order.remainingAmount || 0,
          status: order.status, createdAt: order.createdAt,
          size: items[0]?.size || null, color: items[0]?.color || null, product,
          orderItems: items.map((i: any) => ({ size: i.size || null, quantity: i.quantity || 1, price: i.price || 0 })),
          cdekPointAddress: cdekInfo?.pointAddress || null,
          cdekCity: cdekInfo?.cityName || null,
          cdekDeliveryCost: cdekInfo?.deliveryCost || null,
          cdekTrackNumber: cdekInfo?.cdekNumber || cdekInfo?.trackNumber || null,
          orderPreorderStatus: cdekInfo?.preorderStatus || null,
        };
      });

      const userMap: Record<string, { userName: string; userEmail: string; userPhone: string; orders: any[] }> = {};
      for (const o of enriched) {
        const key = o.customerEmail || o.customerName || String(o.orderId);
        if (!userMap[key]) {
          userMap[key] = { userName: o.customerName, userEmail: o.customerEmail, userPhone: o.customerPhone, orders: [] };
        }
        userMap[key].orders.push(o);
      }

      const users = Object.values(userMap).sort((a, b) => b.orders.length - a.orders.length);

      const totalDeposits = enriched.filter(o => o.status === "paid").reduce((sum, o) => sum + o.total, 0);
      const totalRemaining = enriched.filter(o => o.depositPaid && o.status !== "paid").reduce((sum, o) => sum + (o.remainingAmount || Math.round(o.total / 2)), 0);

      res.json({
        orders: enriched,
        users,
        totalOrders: enriched.length,
        totalUsers: users.length,
        totalDeposits,
        totalRemaining,
        paidFull: enriched.filter(o => o.status === "paid").length,
        depositOnly: enriched.filter(o => o.depositPaid && o.status !== "paid").length,
      });
    } catch (err: any) {
      logError("[Admin] Get preorder orders error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/admin/preorder/orders/xlsx", async (req: any, res) => {
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      const XLSX = await import("xlsx");
      const filterArtist = (req.query.artistSlug as string || "").trim();
      const [preorderOrders, allProducts] = await Promise.all([
        storage.getAllRetailPreorderOrders(),
        storage.getAllProductsForAdmin(),
      ]);

      // productId → color lookup from product catalog
      const productColorMap: Record<number, string> = {};
      // productId → artistSlug lookup
      const productArtistMap: Record<number, string> = {};
      for (const p of allProducts as any[]) {
        if (p.id && p.color) productColorMap[Number(p.id)] = p.color;
        if (p.id && (p as any).artistSlug) productArtistMap[Number(p.id)] = (p as any).artistSlug;
      }

      const agg: Record<string, { productName: string; color: string; size: string; quantity: number }> = {};

      for (const order of preorderOrders) {
        const items: any[] = Array.isArray(order.items)
          ? order.items
          : (() => { try { return JSON.parse(String(order.items) || "[]"); } catch { return []; } })();
        for (const item of items) {
          // Artist filter: skip item if filtering by artist and this product doesn't match
          if (filterArtist) {
            const itemArtist = productArtistMap[Number(item.productId)] || "";
            if (itemArtist !== filterArtist) continue;
          }
          const productName = (item.productName || item.name || "—").trim();
          // Try: item.color → product catalog color → parse from product name (last parenthesized text)
          const rawColor = item.color || productColorMap[Number(item.productId)] || "";
          const colorFromName = productName.match(/\(([^)]+)\)\s*$/)?.[1]?.trim() || "";
          const color = (rawColor || colorFromName || "—").trim();
          // Strip surrounding parens from size values like "(OneSize)"
          const size = (item.size || "ONE SIZE").trim().replace(/^\((.+)\)$/, "$1");
          const qty = Number(item.quantity) || 1;
          const key = `${productName}|||${color}|||${size}`;
          if (!agg[key]) agg[key] = { productName, color, size, quantity: 0 };
          agg[key].quantity += qty;
        }
      }

      const rows = Object.values(agg).sort((a, b) =>
        a.productName.localeCompare(b.productName, "ru") ||
        a.color.localeCompare(b.color, "ru") ||
        a.size.localeCompare(b.size, "ru")
      );

      const wsData = [
        ["Товар", "Цвет", "Размер", "Количество"],
        ...rows.map(r => [r.productName, r.color, r.size, r.quantity]),
      ];
      const ws = XLSX.utils.aoa_to_sheet(wsData);
      ws["!cols"] = [{ wch: 40 }, { wch: 20 }, { wch: 12 }, { wch: 14 }];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Предзаказы");

      const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
      const date = new Date().toISOString().slice(0, 10);
      const fileLabel = filterArtist ? `preorders-${filterArtist}-${date}` : `preorders-${date}`;
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${fileLabel}.xlsx"`);
      res.send(buf);
    } catch (err: any) {
      logError("[Admin] Preorder XLSX error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // ─── Monthly sales report (XLSX) ────────────────────────────────────────
  // GET /api/admin/reports/monthly-sales?from=YYYY-MM&to=YYYY-MM&type=retail|wholesale|all
  app.get("/api/admin/reports/monthly-sales", async (req: any, res) => {
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      const XLSX = await import("xlsx");
      const from = (req.query.from as string || "").trim() || undefined;
      const to   = (req.query.to   as string || "").trim() || undefined;
      const rawType = (req.query.type as string || "all").trim();
      const type: 'retail' | 'wholesale' | 'all' =
        rawType === 'retail' ? 'retail' : rawType === 'wholesale' ? 'wholesale' : 'all';

      const rows = await storage.getMonthlySalesReport(from, to, type);
      if (rows.length === 0) {
        return res.status(404).json({ error: "Нет данных за указанный период" });
      }

      const MONTHS_SHORT: Record<string, string> = {
        "01": "Янв", "02": "Фев", "03": "Мар", "04": "Апр",
        "05": "Май", "06": "Июн", "07": "Июл", "08": "Авг",
        "09": "Сен", "10": "Окт", "11": "Ноя", "12": "Дек",
      };
      const sheetLabel = (m: string) =>
        `${MONTHS_SHORT[m.slice(5, 7)] ?? m.slice(5, 7)} ${m.slice(0, 4)}`;

      // ── Collect unique sorted months & owners ────────────────────────────
      const monthSet = new Set<string>();
      const ownerRevMap = new Map<string, { label: string; totalRev: number }>();
      for (const r of rows) {
        monthSet.add(r.month);
        const ex = ownerRevMap.get(r.ownerKey);
        if (!ex) ownerRevMap.set(r.ownerKey, { label: r.ownerLabel, totalRev: r.revenue });
        else ex.totalRev += r.revenue;
      }
      const months = [...monthSet].sort();
      // BOOOMERANGS always last; rest sorted by total revenue descending
      const owners = [...ownerRevMap.entries()]
        .sort(([ka, a], [kb, b]) => {
          if (ka === "BOOOMERANGS") return 1;
          if (kb === "BOOOMERANGS") return -1;
          return b.totalRev - a.totalRev;
        })
        .map(([key, { label }]) => ({ key, label }));

      // Fast index: "month|||ownerKey" → row
      const idx = new Map<string, typeof rows[0]>();
      for (const r of rows) idx.set(`${r.month}|||${r.ownerKey}`, r);

      const wb = XLSX.utils.book_new();

      // ── Sheet "Сводка" ───────────────────────────────────────────────────
      // Pre-calculate month revenue totals for % computation
      const monthRevTotal = new Map<string, number>();
      for (const month of months) {
        let mTotal = 0;
        for (const o of owners) {
          const e = idx.get(`${month}|||${o.key}`);
          if (e) mTotal += Math.round(e.revenue / 100);
        }
        monthRevTotal.set(month, mTotal);
      }

      const hdr: (string | number)[] = ["Месяц"];
      for (const o of owners) hdr.push(`${o.label} — выручка, ₽`, `${o.label} — шт.`, `${o.label} — %`);
      hdr.push("Итого, ₽", "Итого, шт.");

      const summaryRows: (string | number)[][] = [hdr];
      const ownerTotals = new Map<string, { rev: number; qty: number }>();
      let grandRev = 0, grandQty = 0;

      for (const month of months) {
        const dataRow: (string | number)[] = [sheetLabel(month)];
        const mTotal = monthRevTotal.get(month) || 0;
        let mRev = 0, mQty = 0;
        for (const o of owners) {
          const e = idx.get(`${month}|||${o.key}`);
          const rev = e ? Math.round(e.revenue / 100) : 0;
          const qty = e ? e.qty : 0;
          const pct = mTotal > 0 ? Math.round(rev / mTotal * 100) : 0;
          dataRow.push(rev, qty, pct === 0 ? "" : `${pct}%`);
          mRev += rev; mQty += qty;
          const ot = ownerTotals.get(o.key) || { rev: 0, qty: 0 };
          ot.rev += rev; ot.qty += qty;
          ownerTotals.set(o.key, ot);
        }
        dataRow.push(mRev, mQty);
        grandRev += mRev; grandQty += mQty;
        summaryRows.push(dataRow);
      }
      // ИТОГО row: % = share of grand total
      const totRow: (string | number)[] = ["ИТОГО"];
      for (const o of owners) {
        const t = ownerTotals.get(o.key) || { rev: 0, qty: 0 };
        const pct = grandRev > 0 ? Math.round(t.rev / grandRev * 100) : 0;
        totRow.push(t.rev, t.qty, pct === 0 ? "" : `${pct}%`);
      }
      totRow.push(grandRev, grandQty);
      summaryRows.push(totRow);

      const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
      const sumCols: { wch: number }[] = [{ wch: 12 }];
      for (let i = 0; i < owners.length; i++) sumCols.push({ wch: 24 }, { wch: 10 }, { wch: 7 });
      sumCols.push({ wch: 14 }, { wch: 12 });
      wsSummary["!cols"] = sumCols;
      XLSX.utils.book_append_sheet(wb, wsSummary, "Сводка");

      // ── One sheet per month ──────────────────────────────────────────────
      for (const month of months) {
        const monthRows = rows.filter(r => r.month === month);
        if (monthRows.length === 0) continue;

        const sheetData: (string | number)[][] = [
          ["Артист / Бренд", "Товар", "Цвет", "Размер", "Кол-во", "Цена, ₽", "Сумма, ₽"],
        ];
        let mGrandRev = 0, mGrandQty = 0;

        // Within the month, sort owners: BOOOMERANGS last, rest by revenue desc
        const sorted = [...monthRows].sort((a, b) => {
          if (a.ownerKey === "BOOOMERANGS") return 1;
          if (b.ownerKey === "BOOOMERANGS") return -1;
          return b.revenue - a.revenue;
        });

        for (const ownerRow of sorted) {
          // Aggregate same product+color+size within this owner/month
          const agg = new Map<string, { productName: string; color: string; size: string; qty: number; price: number }>();
          for (const it of ownerRow.items) {
            const k = `${it.productName}|||${it.color}|||${it.size}`;
            const ex = agg.get(k);
            if (!ex) agg.set(k, { ...it });
            else ex.qty += it.qty;
          }
          const aggItems = [...agg.values()].sort((a, b) =>
            a.productName.localeCompare(b.productName, "ru") ||
            a.color.localeCompare(b.color, "ru") ||
            a.size.localeCompare(b.size, "ru")
          );

          for (const it of aggItems) {
            sheetData.push([
              ownerRow.ownerLabel,
              it.productName,
              it.color,
              it.size,
              it.qty,
              Math.round(it.price / 100),
              Math.round(it.price * it.qty / 100),
            ]);
          }
          const ownerRevRub = Math.round(ownerRow.revenue / 100);
          sheetData.push([`Итого ${ownerRow.ownerLabel}`, "", "", "", ownerRow.qty, "", ownerRevRub]);
          sheetData.push(["", "", "", "", "", "", ""]); // blank separator
          mGrandRev += ownerRevRub;
          mGrandQty += ownerRow.qty;
        }
        sheetData.push(["ИТОГО ЗА МЕСЯЦ", "", "", "", mGrandQty, "", mGrandRev]);

        const wsMonth = XLSX.utils.aoa_to_sheet(sheetData);
        wsMonth["!cols"] = [
          { wch: 22 }, { wch: 42 }, { wch: 18 }, { wch: 12 },
          { wch: 8  }, { wch: 12 }, { wch: 14 },
        ];
        XLSX.utils.book_append_sheet(wb, wsMonth, sheetLabel(month));
      }

      const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
      const dateStr = new Date().toISOString().slice(0, 10);
      const periodSuffix = from && to ? `${from}_${to}` : from ? `from_${from}` : to ? `to_${to}` : dateStr;
      const typeSuffix = type === 'retail' ? '-roznica' : type === 'wholesale' ? '-opt' : '';
      const suffix = `${periodSuffix}${typeSuffix}`;
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="sales-report-${suffix}.xlsx"`);
      res.send(buf);
    } catch (err: any) {
      logError("[Admin] Monthly sales report error:", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/admin/preorder/order/:orderId/status", async (req: any, res) => {
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      const orderId = Number(req.params.orderId);
      const { status } = req.body;
      const validStatuses = ["production", "shipping", "shipped", "cancelled"];
      if (!validStatuses.includes(status)) return res.status(400).json({ error: "Invalid status" });

      const order = await storage.getOrder(orderId);
      if (!order) return res.status(404).json({ error: "Order not found" });

      // Save per-order preorder status into cdekData
      let cdekInfo: any = {};
      if (order.cdekData) { try { cdekInfo = JSON.parse(order.cdekData); } catch {} }
      cdekInfo.preorderStatus = status;
      await storage.updateOrderCdekData(orderId, JSON.stringify(cdekInfo));

      // Get product name for email
      const items = Array.isArray(order.items) ? order.items : (() => { try { return JSON.parse(String(order.items || '[]')); } catch { return []; } })();
      const productId = items[0]?.productId;
      const product = productId ? await storage.getProduct(productId) : null;
      const productName = product?.name || "Предзаказ";

      // Send email to this customer
      const notifyStatuses = ["production", "shipping", "shipped", "cancelled"];
      if (notifyStatuses.includes(status) && order.customerEmail) {
        const siteUrl = process.env.SITE_URL || "https://booomerangs.ru";
        const html = getPreorderStatusEmailHtml({
          customerName: order.customerName || "Покупатель",
          productName,
          newStatus: status,
          trackNumber: cdekInfo?.cdekNumber || cdekInfo?.trackNumber || undefined,
          pointAddress: cdekInfo?.pointAddress || undefined,
          productUrl: productId ? `${siteUrl}/products/${productId}` : siteUrl,
        });
        const subjectMap: Record<string, string> = {
          production: `Ваш предзаказ в производстве — ${productName}`,
          shipping: `Ваш предзаказ готовится к отправке — ${productName}`,
          shipped: `Ваш предзаказ отправлен — ${productName}`,
          cancelled: `Предзаказ отменён — ${productName}`,
        };
        sendEmail({ to: order.customerEmail, subject: subjectMap[status], html })
          .then(ok => logInfo(`[Preorder] Per-order status email to ${order.customerEmail}: ${ok ? 'OK' : 'FAIL'}`))
          .catch(err => logError(`[Preorder] Per-order email error:`, err.message));
      }

      // If shipping — create CDEK waybill for this order only
      if (status === "shipping") {
        createCdekWaybillForOrder(orderId).then(r => {
          logInfo(`[Preorder] Per-order waybill #${orderId}: ${r.success ? 'OK uuid=' + r.uuid : 'FAIL ' + r.error}`);
        }).catch(err => logError(`[Preorder] Per-order waybill error:`, err.message));
      }

      // Also update order status to "processing" when shipping starts
      if (status === "shipping" && order.status === "paid") {
        await storage.updateOrderStatus(orderId, "processing");
      }

      logInfo(`[Preorder] Per-order status set for order #${orderId}: ${status}`);
      res.json({ success: true, orderId, status });
    } catch (err: any) {
      logError("[Preorder] Per-order status error:", err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Re-dispatch preorder-deposit notifications (VK + Telegram) for an existing paid order.
  // Used after manual restoration of an order whose payment webhook was lost (e.g. deleted order).
  app.post("/api/admin/preorder/order/:orderId/resend-deposit-notification", async (req: any, res) => {
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      const orderId = Number(req.params.orderId);
      const order = await storage.getOrder(orderId);
      if (!order) return res.status(404).json({ error: "Order not found" });

      const items = typeof order.items === 'string' ? (() => { try { return JSON.parse(order.items); } catch { return []; } })() : (Array.isArray(order.items) ? order.items : []);
      const productNames = [...new Set(items.map((i: any) => i.productName).filter(Boolean))].join(", ") || "Предзаказ";
      const cdekDeliveryInfo = (() => {
        try {
          const cd = order.cdekData ? JSON.parse(typeof order.cdekData === 'string' ? order.cdekData : JSON.stringify(order.cdekData)) : null;
          if (!cd) return order.address || "—";
          if (cd.pointAddress) return `СДЭК: ${cd.pointAddress}`;
          if (cd.deliveryType === "pickup") return "Самовывоз";
          return order.address || "—";
        } catch { return order.address || "—"; }
      })();
      const notifData = {
        orderId,
        productName: productNames,
        customerName: order.customerName || "",
        customerEmail: order.customerEmail || "",
        depositAmount: order.total,
        totalAmount: order.total,
        items: items.map((i: any) => ({ name: i.productName, size: i.size, color: i.color, quantity: i.quantity || 1 })),
        shippingDate: null,
        paymentMethod: "Ручное восстановление",
        deliveryInfo: cdekDeliveryInfo,
      };
      notifyPreorderDeposit(notifData);
      vkNotifyPreorderDeposit(notifData);
      logInfo(`[Preorder] Deposit notification re-dispatched for order #${orderId}`);
      res.json({ success: true, orderId });
    } catch (err: any) {
      logError("[Preorder] Resend-deposit-notification error:", err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/admin/preorder/:productId/status", async (req: any, res) => {
    const apiKey = req.headers["x-api-key"];
    if (apiKey !== getAdminKey()) return res.status(401).json({ error: "Unauthorized" });
    try {
      const productId = Number(req.params.productId);
      const { status } = req.body;
      const validStatuses = ["collecting", "production", "shipping", "shipped", "cancelled"];
      if (!validStatuses.includes(status)) {
        return res.status(400).json({ error: "Invalid status" });
      }

      const product = await storage.getProduct(productId);
      if (!product) return res.status(404).json({ error: "Product not found" });

      const oldStatus = (product as any).preorderStatus || "collecting";
      if (status === oldStatus) {
        return res.json({ success: true, oldStatus, newStatus: status });
      }
      await storage.updatePreorderStatus(productId, status);

      notifyPreorderStatusChange(product.name, productId, oldStatus, status);
      vkNotifyPreorderStatusChange(product.name, productId, oldStatus, status);

      const allOrders = await storage.getOrders();
      const preorderOrders = allOrders.filter((o: any) => o.isPreorder === true && ["paid", "processing", "shipped", "delivered"].includes(o.status));
      const productOrders = preorderOrders.filter((o: any) => {
        const items = Array.isArray(o.items) ? o.items : (() => { try { return JSON.parse(String(o.items || '[]')); } catch { return []; } })();
        return items.some((i: any) => i.productId === productId);
      });

      // Queue status change email for each unique customer.
      // The buffer (preorder-email-buffer.ts) waits 10 min before sending,
      // combining all product notifications for the same customer into one email.
      const notifyStatuses = ["production", "shipping", "shipped", "cancelled"];
      if (notifyStatuses.includes(status)) {
        const seenEmails = new Set<string>();
        for (const o of productOrders) {
          const email = o.customerEmail;
          if (!email || seenEmails.has(email)) continue;
          seenEmails.add(email);
          let cdekInfo: any = null;
          if (o.cdekData) {
            try { cdekInfo = JSON.parse(typeof o.cdekData === 'string' ? o.cdekData : JSON.stringify(o.cdekData)); } catch {}
          }
          queuePreorderStatusEmail(email, {
            customerName: o.customerName || "Покупатель",
            productName:  product.name,
            productId,
            status,
            cdekTrack:    cdekInfo?.cdekNumber || cdekInfo?.trackNumber || undefined,
            pointAddress: cdekInfo?.pointAddress || undefined,
          });
        }
        logInfo(`[Preorder] Queued status emails for ${seenEmails.size} unique customers (${productOrders.length} total orders), status=${status}`);
      }

      if (status === "shipping") {
        // Update order status paid → processing for all affected orders
        for (const o of productOrders) {
          if (o.status === "paid") {
            await storage.updateOrderStatus(o.id, "processing");
            logInfo(`[Preorder] Order #${o.id} status updated: paid → processing`);
          }
        }
        logInfo(`[Preorder] Triggering CDEK waybills for ${productOrders.length} orders of product ${productId}`);
        for (const o of productOrders) {
          createCdekWaybillForOrder(o.id).then(r => {
            logInfo(`[Preorder] Waybill for order #${o.id}: ${r.success ? 'OK uuid=' + r.uuid : 'FAIL ' + r.error}`);
          }).catch(err => logError(`[Preorder] Waybill error for order #${o.id}:`, err.message));
        }
      }

      logInfo(`[Preorder] Status changed for product ${productId}: ${oldStatus} -> ${status}`);
      res.json({ success: true, oldStatus, newStatus: status });
    } catch (err: any) {
      logError("[Preorder] Status update error:", err.message);
      res.status(500).json({ error: "Failed to update preorder status" });
    }
  });

  // Deep-link landing for app promo codes (before SPA catch-all)
  app.get("/app", async (req, res) => {
    try {
      const promoCode = typeof req.query.promo === "string" ? req.query.promo.trim() : "";
      if (!promoCode) return res.redirect("/");

      const promo = await storage.getPromoCodeByCode(promoCode);
      if (!promo || !promo.isActive) return res.redirect("/");

      let discountDesc = "";
      if (promo.discountPercent != null && promo.discountPercent > 0) {
        discountDesc = `Скидка ${promo.discountPercent}%`;
      } else if (promo.discountAmount != null && promo.discountAmount > 0) {
        const rub = Math.round(promo.discountAmount / 100);
        discountDesc = `Скидка ${rub} ₽`;
      }

      const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      const title = discountDesc
        ? `Ваша ${discountDesc.toLowerCase()} ждёт в приложении BOOOMERANGS`
        : "Скачайте приложение BOOOMERANGS";
      const desc = discountDesc
        ? `Промокод ${esc(promoCode)} на ${discountDesc.toLowerCase().replace(/^скидка/, "скидку")} уже ждёт вас. Скачайте приложение и скидка применится автоматически.`
        : "Скачайте официальное приложение BOOOMERANGS в RuStore.";

      const rustoreUrl = "https://www.rustore.ru/catalog/app/ru.booomerangs.mobile";
      const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(rustoreUrl)}`;

      const html = `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="https://booomerangs.ru/app?promo=${esc(promoCode)}">
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0a0a0a;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:20px}
    .card{max-width:380px;width:100%}
    .badge{display:inline-block;background:rgba(200,255,0,.15);color:#c8ff00;border:1px solid rgba(200,255,0,.3);border-radius:6px;padding:4px 12px;font-size:12px;font-weight:600;margin-bottom:16px}
    h1{font-size:22px;line-height:1.3;margin-bottom:8px}
    p{color:#888;font-size:14px;margin-bottom:24px}
    .qr{border-radius:12px;margin-bottom:16px}
    .btn{display:inline-block;background:#c8ff00;color:#0a0a0a;font-weight:700;font-size:15px;padding:14px 28px;border-radius:10px;text-decoration:none;transition:opacity .2s}
    .btn:hover{opacity:.85}
    .footer{color:#555;font-size:11px;margin-top:20px}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${esc(discountDesc || "BOOOMERANGS")}</div>
    <h1>${esc(title)}</h1>
    <p>${esc(desc)}</p>
    <img class="qr" src="${qrUrl}" width="200" height="200" alt="QR-код для скачивания">
    <br>
    <a class="btn" href="${esc(rustoreUrl)}">Скачать в RuStore</a>
    <div class="footer">BOOOMERANGS &copy; ${new Date().getFullYear()}</div>
  </div>
</body>
</html>`;

      res.set("Cache-Control", "public, max-age=300");
      res.type("html").send(html);
    } catch (err: any) {
      logError("[App] Deep link error:", err.message);
      res.redirect("/");
    }
  });

  // Seed data
  if ((await storage.getProducts()).length === 0) {
    await runAutoSync();
    
    // If after 1C sync we still have no products (e.g. 1c_uploads is empty), add fallback samples
    if ((await storage.getProducts()).length === 0) {
      await storage.createProduct({
        name: "Футболка 'CHAOS'",
        description: "Оверсайз футболка с фирменным принтом CHAOS. 100% хлопок.",
        price: 3500,
        imageUrl: "/attached_assets/generated_images/oversized_black_t-shirt_streetwear.png",
        category: "Футболки",
        sizes: ["S", "M", "L", "XL"],
        colors: ["Черный", "Белый"],
        isNew: true
      });
      // ... other samples
    }
  }

  const ADMIN_EMAILS = ['dmitrij.sob@mail.ru', 'pimashin2015@gmail.com'];
  (async () => {
    try {
      await new Promise(resolve => setTimeout(resolve, 3000));
      for (const email of ADMIN_EMAILS) {
        try {
          const ok = await authStorage.setUserRoleByEmail(email, 'admin');
          if (ok) logInfo(`[Admin] Role 'admin' set for ${email}`);
        } catch (err: any) {
          logError(`[Admin] Failed to set role for ${email}:`, err.message);
        }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    } catch (err: any) {
      logError("[Admin] Init error:", err.message);
    }
  })();

  return httpServer;
}
