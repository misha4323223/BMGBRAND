/**
 * Порядок товаров внутри коллаборации предзаказа (/concept и /concept/:slug).
 *
 * Порядок задаётся в админке стрелками и хранится в
 * page_settings(`concept_campaign_<slug>`) → section `product_order` → { ids: string[] }.
 * Товары, которых нет в списке (добавлены позже), остаются после указанных.
 *
 * Без сохранённого порядка действует прежний вид: id по убыванию (новые первыми).
 */

export interface PreorderSortable {
  id: number | string;
  preorderGroup?: string | null;
}

/** Читает сохранённый порядок из настроек кампании (page_settings). */
export function parsePreorderOrderIds(pageSettings: any): string[] {
  const ids = pageSettings?.product_order?.ids;
  if (!Array.isArray(ids)) return [];
  return ids.map((id) => String(id)).filter(Boolean);
}

function groupKey(product: PreorderSortable): string {
  return product.preorderGroup ? String(product.preorderGroup) : "";
}

function idValue(product: PreorderSortable): number {
  const value = Number(product.id);
  return Number.isFinite(value) ? value : 0;
}

/**
 * Переставляет товары внутри их групп по сохранённому порядку.
 * Глобальный список не перетасовывается: каждый товар остаётся на своей
 * позиции в порядке id по убыванию, меняется только очередь внутри группы.
 */
export function sortPreorderProducts<T extends PreorderSortable>(
  products: T[],
  orderIdsByGroup: Record<string, string[] | undefined> = {},
): T[] {
  const byIdDesc = [...products].sort((a, b) => idValue(b) - idValue(a));

  const groups = new Map<string, T[]>();
  for (const product of byIdDesc) {
    const key = groupKey(product);
    const list = groups.get(key);
    if (list) list.push(product);
    else groups.set(key, [product]);
  }

  const queues = new Map<string, T[]>();
  for (const [key, list] of groups) {
    const rank = new Map<string, number>();
    (orderIdsByGroup[key] || []).forEach((id, index) => {
      const value = String(id);
      if (!rank.has(value)) rank.set(value, index);
    });
    queues.set(
      key,
      rank.size === 0
        ? list
        : [...list].sort((a, b) => {
            const rankA = rank.get(String(a.id));
            const rankB = rank.get(String(b.id));
            if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
            if (rankA !== undefined) return -1;
            if (rankB !== undefined) return 1;
            return 0;
          }),
    );
  }

  const used = new Map<string, number>();
  return byIdDesc.map((product) => {
    const key = groupKey(product);
    const index = used.get(key) || 0;
    used.set(key, index + 1);
    return queues.get(key)![index]!;
  });
}
