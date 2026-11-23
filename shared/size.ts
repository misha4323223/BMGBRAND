/**
 * «One size» — это не размер, а служебная заглушка для товаров без размерной
 * сетки. В разных местах она встречается как OneSize, One Size, (One Size),
 * O/S, one-size и «Один размер», поэтому сравнивать строки напрямую нельзя:
 * из-за этого заглушка попадала в позиции предзаказов и отображалась покупателю.
 *
 * При этом OneSize бывает и настоящим размером (аксессуары, мерч). Отличаем
 * его по данным товара: у реального one-size есть характеристика 1С и/или
 * остаток по этому размеру. Если ни того, ни другого нет — это заглушка,
 * которую нельзя писать в заказ.
 */

const ONE_SIZE_RE =
  /^\(?\s*(?:one[\s_-]*size|o\s*\/\s*s|один\s+размер)\s*\)?$/i;

export const ONE_SIZE_CANONICAL = "OneSize";

/** true для любого написания заглушки «один размер». */
export function isOneSize(size: string | null | undefined): boolean {
  if (size == null) return false;
  return ONE_SIZE_RE.test(String(size).trim());
}

/**
 * Размер для записи в заказ: пустое значение и любая заглушка «один размер»
 * превращаются в undefined, реальные размеры (S, XL, 40-45) остаются как есть.
 *
 * Для OneSize это ещё не окончательное решение — используйте resolveOrderSize,
 * если известны данные товара.
 */
export function normalizeOrderSize(
  size: string | null | undefined,
): string | undefined {
  const value = String(size ?? "").trim();
  if (!value || isOneSize(value)) return undefined;
  return value;
}

/** Есть ли в остатках товара ключ, означающий «один размер». */
export function hasOneSizeStock(
  stock: Record<string, number> | null | undefined,
): boolean {
  if (!stock || typeof stock !== "object") return false;
  return Object.keys(stock).some((key) => isOneSize(key));
}

export interface ResolvedOrderSize {
  /** Размер, который нужно записать в заказ. */
  size?: string;
  /** true, если это настоящий OneSize (а не заглушка). */
  isOneSize?: true;
}

/**
 * Размер позиции заказа с учётом данных товара.
 *
 * - обычный размер → как есть;
 * - OneSize + характеристика 1С или остаток → канонический "OneSize";
 * - OneSize без подтверждения в товаре → не пишем (undefined).
 */
export function resolveOrderSize(
  size: string | null | undefined,
  options: { hasCharacteristic?: boolean; hasSizeStock?: boolean } = {},
): ResolvedOrderSize {
  const value = String(size ?? "").trim();
  if (!value) return {};
  if (!isOneSize(value)) return { size: value };
  if (options.hasCharacteristic || options.hasSizeStock) {
    return { size: ONE_SIZE_CANONICAL, isOneSize: true };
  }
  return {};
}
