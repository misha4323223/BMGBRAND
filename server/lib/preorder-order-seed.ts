import { logInfo, logWarn } from "../logger";
import { storage } from "../storage";

/**
 * Стартовый порядок товаров «Дикая Мята» (просьба владельца, 2026-12-11):
 * худи → футболки → шапки → носки → упаковки.
 *
 * Срабатывает ОДИН раз: пока в настройках кампании нет `product_order`.
 * Как только порядок сохранён (этим сидом или стрелками в админке), функция
 * ничего не делает. Когда порядок через админку войдёт в практику, файл можно
 * удалить — на витрине останется сохранённый порядок.
 */
const CAMPAIGN_SLUG = "dikayamyata";

const DEFAULT_ORDER: Array<{ id: string; name: string }> = [
  { id: "1796899000501", name: "Худи оверсайз «MONO-Музыка и Любовь» Малиновый" },
  { id: "1796899000033", name: "Футболка «Музыка и Любовь» Белый-Оранжевый" },
  { id: "1796898998954", name: "Футболка «Музыка и Любовь» Белый-Алый" },
  { id: "1796899002447", name: "Шапка-Бини «Дикая Мята» Оранжевая" },
  { id: "1796899001252", name: "Шапка-Бини «Дикая Мята» Малиновая" },
  { id: "1796899003437", name: "Носки Радио «Дикая Мята» 2027, Бежевые" },
  { id: "1796902654408", name: "Пакет крафтовый «Дикая Мята» 30 × 10 × 40" },
  { id: "1796899004702", name: "Коробка подарочная Крафт (Сборная на магнитах)" },
  { id: "1796899004182", name: "Коробка подарочная Крафт 30 × 30 × 8" },
];

export async function seedPreorderOrderDefaults(): Promise<void> {
  try {
    const pageName = `concept_campaign_${CAMPAIGN_SLUG}`;
    const settings = await storage.getPageSettings(pageName);
    const savedIds = Array.isArray(settings?.product_order?.ids) ? settings.product_order.ids : [];
    if (savedIds.length > 0) return;

    const products = await storage.getPreorderProducts();
    const groupIds = products
      .filter((p: any) => p.preorderGroup === CAMPAIGN_SLUG)
      .map((p: any) => String(p.id));
    if (groupIds.length === 0) return;

    const orderedIds = DEFAULT_ORDER
      .map((item) => item.id)
      .filter((id) => groupIds.includes(id));
    if (orderedIds.length === 0) return;

    // Товары, которых нет в стартовом списке (добавили позже), уходят в конец.
    const rest = groupIds
      .filter((id) => !orderedIds.includes(id))
      .sort((a, b) => Number(b) - Number(a));
    const ids = [...orderedIds, ...rest];

    await storage.setPageSectionSettings(pageName, "product_order", {
      ...(settings?.product_order || {}),
      ids,
    });
    logInfo(`[Preorder] Стартовый порядок «${CAMPAIGN_SLUG}» сохранён (${ids.length} товаров)`);
  } catch (err: any) {
    logWarn("[Preorder] Стартовый порядок не сохранён:", err?.message);
  }
}
