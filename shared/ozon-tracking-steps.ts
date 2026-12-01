/**
 * Инструкция «как найти заказ в приложении Ozon» — ОДИН источник текста.
 *
 * У Ozon нет публичной страницы трекинга по posting_number, поэтому покупателю
 * объясняем путь в приложении. Текст показывают три поверхности:
 *   • письмо о статусе отправления — `server/email.ts`;
 *   • страница успешного заказа — `client/src/pages/OrderSuccess.tsx`;
 *   • страница трекинга `/track/:postingNumber` — `client/src/pages/TrackOrder.tsx`.
 * Правки текста/шагов делаются ТОЛЬКО здесь.
 */

export interface OzonTrackingStep {
  /** Текст шага без разметки. */
  text: string;
  /** Подстроки внутри `text`, которые выделяются жирным. */
  emphasis: string[];
}

export const OZON_TRACKING_TITLE = "Как отследить заказ в приложении Ozon";

export const OZON_TRACKING_NOTE =
  "Заказ виден по номеру телефона, указанному при оформлении.";

export const OZON_TRACKING_STEPS: OzonTrackingStep[] = [
  { text: "Откройте приложение Ozon на своём телефоне.", emphasis: ["Ozon"] },
  { text: "Перейдите в раздел «Ozon Доставка».", emphasis: ["«Ozon Доставка»"] },
  { text: "Нажмите «Заказы».", emphasis: ["«Заказы»"] },
  { text: "Выберите вкладку «Получение».", emphasis: ["«Получение»"] },
  {
    text: "В этом разделе отображается ваш заказ от BOOOMERANGS.",
    emphasis: ["BOOOMERANGS"],
  },
];

/** Статусы Ozon-отправления, при которых инструкция ещё актуальна. */
export const OZON_TRACKING_STATUSES = ["on_way", "in_delivery_point"];

/** Для полученного заказа инструкция не нужна. */
export function shouldShowOzonTrackingSteps(status: string | null | undefined): boolean {
  return typeof status === "string" && OZON_TRACKING_STATUSES.includes(status);
}

/**
 * Номер отправления Ozon лежит в `orders.addon_data` (после оплаты).
 * Принимаем и JSON-строку, и уже разобранный объект; пустое/битое → null.
 */
export function resolveOzonPostingNumber(addonData: unknown): string | null {
  let addon: unknown = addonData;
  if (typeof addon === "string") {
    try {
      addon = JSON.parse(addon);
    } catch {
      return null;
    }
  }
  if (!addon || typeof addon !== "object") return null;
  const value = (addon as { ozonPostingNumber?: unknown }).ozonPostingNumber;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export interface OzonStepSegment {
  text: string;
  strong: boolean;
}

/**
 * Режет шаг на куски для разметки: `strong` — фрагменты из `emphasis`.
 * Используется и письмом, и React-компонентом, чтобы выделение не разъезжалось.
 */
export function ozonStepSegments(step: OzonTrackingStep): OzonStepSegment[] {
  const text = step.text;
  const ranges: Array<[number, number]> = [];

  for (const fragment of step.emphasis) {
    if (!fragment) continue;
    let from = 0;
    while (from <= text.length - fragment.length) {
      const at = text.indexOf(fragment, from);
      if (at === -1) break;
      ranges.push([at, at + fragment.length]);
      from = at + fragment.length;
    }
  }

  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }

  const segments: OzonStepSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), strong: false });
    segments.push({ text: text.slice(start, end), strong: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), strong: false });

  return segments.length > 0 ? segments : [{ text, strong: false }];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Готовый HTML-блок для письма (инлайновые стили — почтовые клиенты не
 * понимают внешний CSS).
 */
export function renderOzonTrackingStepsEmailHtml(): string {
  const items = OZON_TRACKING_STEPS.map((step) => {
    const content = ozonStepSegments(step)
      .map((segment) =>
        segment.strong ? `<strong>${escapeHtml(segment.text)}</strong>` : escapeHtml(segment.text)
      )
      .join("");
    return `<li>${content}</li>`;
  }).join("\n            ");

  return `
        <div style="background: #F2F6FF; border-left: 4px solid #005BFF; border-radius: 0 8px 8px 0; padding: 14px 18px; margin: 18px 0;">
          <p style="margin: 0 0 8px; font-weight: bold; font-size: 14px; color: #1C1C1C;">${escapeHtml(OZON_TRACKING_TITLE)}</p>
          <ol style="margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.7; color: #333;">
            ${items}
          </ol>
          <p style="margin: 8px 0 0; font-size: 12px; color: #8A8A8A;">${escapeHtml(OZON_TRACKING_NOTE)}</p>
        </div>
      `;
}
