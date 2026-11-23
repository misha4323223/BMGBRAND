import { describe, expect, it } from "vitest";
import {
  hasOneSizeStock,
  isOneSize,
  normalizeOrderSize,
  resolveOrderSize,
} from "../size";

describe("isOneSize", () => {
  it.each([
    "OneSize",
    "ONE SIZE",
    "one size",
    "one-size",
    "(OneSize)",
    "(One Size)",
    "O/S",
    "o / s",
    "Один размер",
  ])("распознаёт %s", (value) => {
    expect(isOneSize(value)).toBe(true);
  });

  it.each(["S", "XL", "40-45", "34-39", "", "one", "size"])(
    "не считает размером-заглушкой %s",
    (value) => {
      expect(isOneSize(value)).toBe(false);
    },
  );

  it("null/undefined — не заглушка", () => {
    expect(isOneSize(null)).toBe(false);
    expect(isOneSize(undefined)).toBe(false);
  });
});

describe("normalizeOrderSize", () => {
  it("выкидывает заглушку в любом написании", () => {
    expect(normalizeOrderSize("OneSize")).toBeUndefined();
    expect(normalizeOrderSize("ONE SIZE")).toBeUndefined();
    expect(normalizeOrderSize("one size")).toBeUndefined();
    expect(normalizeOrderSize("(One Size)")).toBeUndefined();
  });

  it("выкидывает пустое значение", () => {
    expect(normalizeOrderSize("")).toBeUndefined();
    expect(normalizeOrderSize("   ")).toBeUndefined();
    expect(normalizeOrderSize(null)).toBeUndefined();
    expect(normalizeOrderSize(undefined)).toBeUndefined();
  });

  it("сохраняет реальные размеры и обрезает пробелы", () => {
    expect(normalizeOrderSize(" XL ")).toBe("XL");
    expect(normalizeOrderSize("40-45")).toBe("40-45");
    expect(normalizeOrderSize("M")).toBe("M");
  });
});

describe("hasOneSizeStock", () => {
  it("видит остаток по любому написанию one size", () => {
    expect(hasOneSizeStock({ OneSize: 27 })).toBe(true);
    expect(hasOneSizeStock({ "One Size": 3 })).toBe(true);
    expect(hasOneSizeStock({ "O/S": 0 })).toBe(true);
  });

  it("не путает с обычными размерами и пустотой", () => {
    expect(hasOneSizeStock({ M: 5, L: 2 })).toBe(false);
    expect(hasOneSizeStock({})).toBe(false);
    expect(hasOneSizeStock(null)).toBe(false);
    expect(hasOneSizeStock(undefined)).toBe(false);
  });
});

describe("resolveOrderSize", () => {
  it("обычный размер сохраняется как есть", () => {
    expect(resolveOrderSize("XL")).toEqual({ size: "XL" });
    expect(resolveOrderSize("40-45")).toEqual({ size: "40-45" });
  });

  it("настоящий OneSize сохраняется, если есть характеристика 1С", () => {
    expect(resolveOrderSize("OneSize", { hasCharacteristic: true })).toEqual({
      size: "OneSize",
      isOneSize: true,
    });
  });

  it("настоящий OneSize сохраняется, если есть остаток по размеру", () => {
    expect(resolveOrderSize("ONE SIZE", { hasSizeStock: true })).toEqual({
      size: "OneSize",
      isOneSize: true,
    });
  });

  it("заглушка без характеристики и остатка не пишется", () => {
    expect(resolveOrderSize("OneSize")).toEqual({});
    expect(resolveOrderSize("One Size", { hasCharacteristic: false, hasSizeStock: false })).toEqual({});
  });

  it("пустое значение не пишется", () => {
    expect(resolveOrderSize("")).toEqual({});
    expect(resolveOrderSize(null)).toEqual({});
    expect(resolveOrderSize(undefined)).toEqual({});
  });
});
