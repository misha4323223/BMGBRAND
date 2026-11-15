import { describe, expect, it } from "vitest";
import { firstNameFromCustomerName } from "../lib/person-name";

describe("firstNameFromCustomerName", () => {
  it("берёт имя из «Фамилия Имя Отчество»", () => {
    expect(firstNameFromCustomerName("Иванов Иван Иванович")).toBe("Иван");
  });

  it("берёт имя из «Фамилия Имя»", () => {
    expect(firstNameFromCustomerName("Иванов Иван")).toBe("Иван");
  });

  it("одно слово оставляет как есть", () => {
    expect(firstNameFromCustomerName("Иван")).toBe("Иван");
  });

  it("не спотыкается на лишних пробелах", () => {
    expect(firstNameFromCustomerName("  Иванов   Иван  ")).toBe("Иван");
  });

  it("для пустого значения отдаёт запасное", () => {
    expect(firstNameFromCustomerName("")).toBe("Покупатель");
    expect(firstNameFromCustomerName("   ")).toBe("Покупатель");
    expect(firstNameFromCustomerName(null)).toBe("Покупатель");
    expect(firstNameFromCustomerName(undefined)).toBe("Покупатель");
  });

  it("умеет отдавать пустое запасное значение", () => {
    expect(firstNameFromCustomerName("", "")).toBe("");
    expect(firstNameFromCustomerName(null, "")).toBe("");
  });
});
