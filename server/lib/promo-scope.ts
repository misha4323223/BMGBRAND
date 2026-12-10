/**
 * Единое правило: можно ли применить промокод в этом канале.
 *
 * Одни и те же проверки нужны и при валидации в чекауте, и при создании
 * заказа. Иначе клиент может обойти ограничения прямым запросом.
 */

export type PromoContext = "order" | "preorder";

export interface PromoScopeFields {
  isActive?: boolean | null;
  startsAt?: string | Date | null;
  expiresAt?: string | Date | null;
  maxUses?: number | null;
  usedCount?: number | null;
  appOnly?: boolean | null;
  preorderOnly?: boolean | null;
  allowForWholesale?: boolean | null;
}

export interface PromoScopeOptions {
  /** Где применяют код: обычный заказ или оформление предзаказа. */
  context?: PromoContext;
  isWholesale?: boolean;
  /** Запрос пришёл из мобильного приложения (x-source: app). */
  appHeader?: boolean;
  now?: Date;
}

export interface PromoScopeResult {
  ok: boolean;
  message?: string;
}

function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

export function checkPromoScope(
  promo: PromoScopeFields,
  opts: PromoScopeOptions = {},
): PromoScopeResult {
  const context: PromoContext = opts.context === "preorder" ? "preorder" : "order";
  const isWholesale = opts.isWholesale === true;
  const appHeader = opts.appHeader === true;
  const now = opts.now ?? new Date();

  if (!promo.isActive) {
    return { ok: false, message: "Промокод неактивен" };
  }

  if (promo.startsAt) {
    const start = toDate(promo.startsAt);
    if (!Number.isNaN(start.getTime()) && start > now) {
      return { ok: false, message: "Промокод ещё не активен" };
    }
  }

  if (promo.expiresAt) {
    const end = toDate(promo.expiresAt);
    if (!Number.isNaN(end.getTime()) && end < now) {
      return { ok: false, message: "Промокод истёк" };
    }
  }

  if (promo.maxUses && (promo.usedCount ?? 0) >= promo.maxUses) {
    return { ok: false, message: "Лимит использований исчерпан" };
  }

  // «Только для розничных предзаказов»: работает лишь в предзаказе и не для опта.
  if (promo.preorderOnly) {
    if (context !== "preorder") {
      return { ok: false, message: "Этот промокод действует только в предзаказе" };
    }
    if (isWholesale) {
      return { ok: false, message: "Этот промокод действует только для розничных предзаказов" };
    }
  }

  if (isWholesale && !promo.allowForWholesale) {
    return { ok: false, message: "Этот промокод недоступен для оптовых покупателей" };
  }

  if (promo.appOnly && !appHeader) {
    return { ok: false, message: "Этот промокод доступен только в мобильном приложении" };
  }

  return { ok: true };
}
