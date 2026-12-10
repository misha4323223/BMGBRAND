import type { Product } from "@shared/schema";

/** Сервер отдаёт не больше 200 товаров за ответ: больший ответ режет платформа (502). */
const PAGE_SIZE = 200;

/**
 * Скачивает публичный каталог страницами по 200 и склеивает в один список.
 *
 * Нужно страницам выбора товаров (партнёрка, оптовый фид): один запрос
 * `?limit=5000` возвращал 502 «response entity is too large», поэтому список
 * грузили частями.
 */
export async function fetchAllProducts(): Promise<{ products: Product[] }> {
  const products: Product[] = [];
  const seen = new Set<number>();
  for (let page = 1; page <= 50; page++) {
    const res = await fetch(`/api/products?limit=${PAGE_SIZE}&page=${page}`);
    if (!res.ok) {
      if (page === 1) throw new Error("Не удалось загрузить товары");
      break;
    }
    const data = await res.json();
    const chunk: Product[] = Array.isArray(data) ? data : (data?.products || []);
    for (const item of chunk) {
      const id = Number((item as any)?.id);
      if (seen.has(id)) continue;
      seen.add(id);
      products.push(item);
    }
    if (chunk.length < PAGE_SIZE) break;
  }
  return { products };
}
