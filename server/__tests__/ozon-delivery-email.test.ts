import { describe, expect, it } from "vitest";
import { getOzonDeliveryStatusEmailHtml } from "../email";
import { OZON_TRACKING_NOTE, OZON_TRACKING_STEPS } from "../../shared/ozon-tracking-steps";

const base = {
  orderId: 1234567890123,
  // Заказы хранят ФИО как «Фамилия Имя Отчество» — в приветствии имя.
  customerName: "Петров Иван Иванович",
  postingNumber: "12345678-0001-1",
  pointAddress: "Москва, ул. Примерная, 1",
};

const render = (status: string) =>
  getOzonDeliveryStatusEmailHtml({ ...base, status });

describe("письмо Ozon: инструкция по приложению", () => {
  it("показывает 5 шагов для «в пути»", () => {
    const html = render("on_way");
    expect(html).toContain("Как отследить заказ в приложении Ozon");
    expect(html.match(/<li>/g)).toHaveLength(5);
    // Жирные фрагменты режут текст тегами — сравниваем без разметки.
    const plain = html.replace(/<[^>]+>/g, "");
    for (const step of OZON_TRACKING_STEPS) {
      expect(plain).toContain(step.text);
    }
    expect(html).toContain(OZON_TRACKING_NOTE);
  });

  it("показывает шаги для «в пункте выдачи»", () => {
    expect(render("in_delivery_point").match(/<li>/g)).toHaveLength(5);
  });

  it("не показывает шаги для полученного заказа", () => {
    const html = render("delivered");
    expect(html).not.toContain("Как отследить заказ в приложении Ozon");
    expect(html.match(/<li>/g)).toBeNull();
  });

  it("не содержит undefined/NaN и сохраняет номер отправления", () => {
    const html = render("on_way");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
    expect(html).toContain(base.postingNumber);
    expect(html).toContain("Здравствуйте, Иван!");
  });
});
