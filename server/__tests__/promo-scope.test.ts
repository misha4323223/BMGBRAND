import { describe, it, expect } from "vitest";
import { checkPromoScope } from "../lib/promo-scope";
import {
  computePromoEligibleSubtotal,
  itemMatchesPromoCategories,
  normalizePromoCategories,
  type PromoItem,
} from "../lib/checkout";

const basePromo = {
  isActive: true,
  startsAt: null,
  expiresAt: null,
  maxUses: null,
  usedCount: 0,
  appOnly: false,
  preorderOnly: false,
  allowForWholesale: false,
};

const item = (over: Partial<PromoItem>): PromoItem => ({ price: 100000, quantity: 1, ...over });

describe("checkPromoScope: базовые ограничения", () => {
  it("активный код без ограничений проходит", () => {
    expect(checkPromoScope(basePromo).ok).toBe(true);
  });

  it("неактивный код отклоняется", () => {
    expect(checkPromoScope({ ...basePromo, isActive: false }).message).toBe("Промокод неактивен");
  });

  it("код ещё не начался", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    const res = checkPromoScope(
      { ...basePromo, startsAt: "2026-12-11T00:00:00Z" },
      { now },
    );
    expect(res).toEqual({ ok: false, message: "Промокод ещё не активен" });
  });

  it("код истёк", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    const res = checkPromoScope({ ...basePromo, expiresAt: "2026-12-09T00:00:00Z" }, { now });
    expect(res).toEqual({ ok: false, message: "Промокод истёк" });
  });

  it("лимит использований исчерпан", () => {
    const res = checkPromoScope({ ...basePromo, maxUses: 5, usedCount: 5 });
    expect(res).toEqual({ ok: false, message: "Лимит использований исчерпан" });
  });

  it("битая дата не блокирует код", () => {
    expect(checkPromoScope({ ...basePromo, expiresAt: "not-a-date" }).ok).toBe(true);
  });
});

describe("checkPromoScope: опт и приложение", () => {
  it("опт без allowForWholesale отклоняется", () => {
    const res = checkPromoScope(basePromo, { isWholesale: true });
    expect(res.message).toBe("Этот промокод недоступен для оптовых покупателей");
  });

  it("опт с allowForWholesale проходит", () => {
    expect(checkPromoScope({ ...basePromo, allowForWholesale: true }, { isWholesale: true }).ok).toBe(true);
  });

  it("appOnly без заголовка приложения отклоняется", () => {
    const res = checkPromoScope({ ...basePromo, appOnly: true });
    expect(res.message).toBe("Этот промокод доступен только в мобильном приложении");
  });

  it("appOnly с заголовком приложения проходит", () => {
    expect(checkPromoScope({ ...basePromo, appOnly: true }, { appHeader: true }).ok).toBe(true);
  });
});

describe("checkPromoScope: только для розничных предзаказов", () => {
  const promo = { ...basePromo, preorderOnly: true };

  it("в обычном заказе не действует", () => {
    const res = checkPromoScope(promo, { context: "order" });
    expect(res.message).toBe("Этот промокод действует только в предзаказе");
  });

  it("в розничном предзаказе действует", () => {
    expect(checkPromoScope(promo, { context: "preorder" }).ok).toBe(true);
  });

  it("в оптовом предзаказе не действует", () => {
    const res = checkPromoScope(promo, { context: "preorder", isWholesale: true });
    expect(res.message).toBe("Этот промокод действует только для розничных предзаказов");
  });

  it("без контекста считается обычным заказом", () => {
    expect(checkPromoScope(promo).ok).toBe(false);
  });

  it("обычный код в предзаказе не работает", () => {
    const res = checkPromoScope(basePromo, { context: "preorder" });
    expect(res.message).toBe("Этот промокод не действует для предзаказов");
  });

  it("обычный код в обычном заказе работает", () => {
    expect(checkPromoScope(basePromo, { context: "order" }).ok).toBe(true);
  });
});

describe("категории промокода", () => {
  it("normalizePromoCategories разбирает JSON и массив", () => {
    expect(normalizePromoCategories('["Носки","SALE"]')).toEqual(["носки", "sale"]);
    expect(normalizePromoCategories(["Носки"])).toEqual(["носки"]);
    expect(normalizePromoCategories('[""]')).toBeNull();
    expect(normalizePromoCategories("не json")).toBeNull();
    expect(normalizePromoCategories(null)).toBeNull();
  });

  it("товар совпадает по категории, подкатегории или дополнительной категории", () => {
    expect(itemMatchesPromoCategories(item({ product: { category: "Носки" } }), ["носки"])).toBe(true);
    expect(itemMatchesPromoCategories(item({ product: { subcategory: "Худи" } }), ["худи"])).toBe(true);
    expect(
      itemMatchesPromoCategories(
        item({ product: { category: "Одежда", additionalCategories: [{ category: "SALE" }] } }),
        ["sale"],
      ),
    ).toBe(true);
    expect(itemMatchesPromoCategories(item({ product: { category: "Одежда" } }), ["носки"])).toBe(false);
  });

  it("без категорий действует на весь заказ", () => {
    expect(itemMatchesPromoCategories(item({ product: { category: "Одежда" } }), null)).toBe(true);
  });

  it("eligible-сумма учитывает категории и свои скидки товаров", () => {
    const items = [
      item({ price: 100000, quantity: 1, product: { category: "Носки", price: 100000 } }), // 100000
      item({ price: 50000, quantity: 2, product: { category: "Худи", price: 50000 } }), // не та категория
      item({ price: 30000, quantity: 1, product: { category: "Носки", price: 30000, salePrice: 25000 } }), // своя скидка
    ];
    expect(computePromoEligibleSubtotal(items, ["носки"])).toBe(100000);
    expect(computePromoEligibleSubtotal(items)).toBe(200000);
  });

  it("без категорий суммирует все товары без своей скидки", () => {
    const items = [
      item({ price: 100000, quantity: 2 }),
      item({ price: 30000, quantity: 1, product: { price: 30000, discountPercent: 10 } }),
    ];
    expect(computePromoEligibleSubtotal(items, null)).toBe(200000);
  });
});
