import { describe, expect, it } from "vitest";
import {
  OZON_TRACKING_NOTE,
  OZON_TRACKING_STEPS,
  OZON_TRACKING_TITLE,
  ozonStepSegments,
  renderOzonTrackingStepsEmailHtml,
  resolveOzonPostingNumber,
  shouldShowOzonTrackingSteps,
} from "../ozon-tracking-steps";

describe("OZON_TRACKING_STEPS", () => {
  it("содержит ровно 5 непустых шагов", () => {
    expect(OZON_TRACKING_STEPS).toHaveLength(5);
    for (const step of OZON_TRACKING_STEPS) {
      expect(step.text.trim().length).toBeGreaterThan(0);
    }
  });

  it("каждый фрагмент выделения реально есть в тексте шага", () => {
    for (const step of OZON_TRACKING_STEPS) {
      for (const fragment of step.emphasis) {
        expect(step.text).toContain(fragment);
      }
    }
  });

  it("шаги идут в нужном порядке (Ozon Доставка → Заказы → Получение)", () => {
    const texts = OZON_TRACKING_STEPS.map((s) => s.text);
    expect(texts[1]).toContain("Ozon Доставка");
    expect(texts[2]).toContain("«Заказы»");
    expect(texts[3]).toContain("«Получение»");
    expect(texts[4]).toContain("BOOOMERANGS");
  });
});

describe("shouldShowOzonTrackingSteps", () => {
  it("показывает для «в пути» и «в пункте выдачи»", () => {
    expect(shouldShowOzonTrackingSteps("on_way")).toBe(true);
    expect(shouldShowOzonTrackingSteps("in_delivery_point")).toBe(true);
  });

  it("не показывает для полученного и пустого статуса", () => {
    expect(shouldShowOzonTrackingSteps("delivered")).toBe(false);
    expect(shouldShowOzonTrackingSteps("")).toBe(false);
    expect(shouldShowOzonTrackingSteps(null)).toBe(false);
    expect(shouldShowOzonTrackingSteps(undefined)).toBe(false);
  });
});

describe("ozonStepSegments", () => {
  it("склейка сегментов равна исходному тексту", () => {
    for (const step of OZON_TRACKING_STEPS) {
      const joined = ozonStepSegments(step).map((s) => s.text).join("");
      expect(joined).toBe(step.text);
    }
  });

  it("выделяет именно заданные фрагменты", () => {
    const segments = ozonStepSegments(OZON_TRACKING_STEPS[1]);
    const strong = segments.filter((s) => s.strong).map((s) => s.text);
    expect(strong).toEqual(["«Ozon Доставка»"]);
  });

  it("без выделения возвращает один обычный сегмент", () => {
    expect(ozonStepSegments({ text: "Простой шаг", emphasis: [] })).toEqual([
      { text: "Простой шаг", strong: false },
    ]);
  });

  it("не падает на пустом тексте", () => {
    expect(ozonStepSegments({ text: "", emphasis: ["x"] })).toEqual([{ text: "", strong: false }]);
  });
});

describe("resolveOzonPostingNumber", () => {
  it("читает объект и JSON-строку одинаково", () => {
    expect(resolveOzonPostingNumber({ ozonPostingNumber: " P-1 " })).toBe("P-1");
    expect(resolveOzonPostingNumber('{"ozonPostingNumber":"P-1"}')).toBe("P-1");
  });

  it("возвращает null для пустого/битого/отсутствующего значения", () => {
    expect(resolveOzonPostingNumber(null)).toBeNull();
    expect(resolveOzonPostingNumber(undefined)).toBeNull();
    expect(resolveOzonPostingNumber("")).toBeNull();
    expect(resolveOzonPostingNumber("not json")).toBeNull();
    expect(resolveOzonPostingNumber({ ozonPostingNumber: "   " })).toBeNull();
    expect(resolveOzonPostingNumber({ ozonPostingNumber: 42 })).toBeNull();
    expect(resolveOzonPostingNumber({})).toBeNull();
    expect(resolveOzonPostingNumber([])).toBeNull();
  });
});

describe("renderOzonTrackingStepsEmailHtml", () => {
  const html = renderOzonTrackingStepsEmailHtml();

  it("отдаёт заголовок, все пять шагов и сноску", () => {
    expect(html).toContain(OZON_TRACKING_TITLE);
    expect(html).toContain(OZON_TRACKING_NOTE);
    expect(html.match(/<li>/g)).toHaveLength(5);
    expect(html).toContain("<strong>«Получение»</strong>");
  });

  it("не содержит undefined/NaN", () => {
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
  });
});
