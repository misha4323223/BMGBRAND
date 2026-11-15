/**
 * имя из ФИО покупателя.
 *
 * Заказы сайта хранят ФИО как «Фамилия Имя Отчество» — чекаут собирает
 * `[lastName, firstName, patronymic].join(' ')` (client/src/pages/Checkout.tsx).
 * Поэтому «первое слово» строки — фамилия, а не имя: письма, где приветствие
 * строилось через `split(' ')[0]`, обращались к клиенту по фамилии.
 *
 * Для «Фамилия Имя Отчество» и «Фамилия Имя» имя — второе слово. Если слово
 * одно (например, ввели только имя), возвращаем его как есть.
 */
export function firstNameFromCustomerName(
  customerName: string | null | undefined,
  fallback = "Покупатель",
): string {
  const parts = String(customerName ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (parts.length === 0) return fallback;
  if (parts.length === 1) return parts[0];
  return parts[1] || parts[0] || fallback;
}
