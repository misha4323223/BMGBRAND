/**
 * Чистая логика расчёта промокода для заказа.
 * Извлечена из applyPromoToOrder() в server/routes.ts дословно, без изменения
 * поведения — чтобы её можно было покрыть юнит-тестами без обращения к БД.
 *
 * Все денежные величины здесь в копейках (как во всём сервере).
 */

export interface PromoItem {
  price: number;
  quantity: number;
  size?: string | null;
  product?: any;
}

/** Товар уже имеет собственную скидку (sale/discount/размер) — промокод к нему не применяется. */
export function isItemDiscounted(item: PromoItem): boolean {
  const p = item.product as any;
  return (
    !!p &&
    ((p.salePrice && p.salePrice > 0 && p.salePrice < (p.price || 0)) ||
      p.discountPercent > 0 ||
      (item.size != null && p.sizeDiscounts?.[item.size] > 0))
  );
}

/** Позиции заказа, к которым применится промокод (товары со своей скидкой — нет). */
export function selectPromoEligibleItems<T extends PromoItem>(items: T[]): T[] {
  return items.filter((it) => !isItemDiscounted(it));
}

/**
 * Категории промокода: JSON-строка или массив → список в нижнем регистре.
 * Пусто/мусор → null (значит, код действует на весь заказ).
 */
export function normalizePromoCategories(raw: unknown): string[] | null {
  let value: unknown = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(value)) return null;
  const categories = value
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.toLowerCase().trim())
    .filter(Boolean);
  return categories.length > 0 ? categories : null;
}

/** Товар входит в категории промокода (категория, подкатегория или доп. категория). */
export function itemMatchesPromoCategories(item: PromoItem, categories: string[] | null): boolean {
  if (!categories || categories.length === 0) return true;
  const p = item.product as any;
  if (!p) return false;
  const addl: any[] = Array.isArray(p.additionalCategories) ? p.additionalCategories : [];
  const fields: unknown[] = [
    p.category,
    p.subcategory,
    ...addl.flatMap((ac) => [ac?.category, ac?.subcategory]),
  ];
  return fields.some(
    (f) => typeof f === "string" && categories.includes(f.toLowerCase().trim()),
  );
}

/**
 * Сумма позиций, к которым промокод может примениться (без товаров со своей
 * скидкой и, если заданы категории, только по этим категориям).
 */
export function computePromoEligibleSubtotal(
  items: PromoItem[],
  categories: string[] | null = null,
): number {
  return items.reduce((sum, it) => {
    if (isItemDiscounted(it)) return sum;
    if (!itemMatchesPromoCategories(it, categories)) return sum;
    return sum + it.price * it.quantity;
  }, 0);
}

/** Скидка промокода: процент от eligible-суммы или фикс. сумма, но не больше самой суммы. */
export function computePromoDiscount(
  promo: { discountPercent?: number | null; discountAmount?: number | null },
  eligibleSubtotal: number,
): number {
  let promoDiscount = 0;
  if (promo.discountPercent) {
    promoDiscount = Math.round(eligibleSubtotal * (promo.discountPercent / 100));
  } else if (promo.discountAmount) {
    promoDiscount = promo.discountAmount;
  }
  return Math.min(promoDiscount, eligibleSubtotal);
}
