import {
  OZON_TRACKING_NOTE,
  OZON_TRACKING_STEPS,
  OZON_TRACKING_TITLE,
  ozonStepSegments,
} from "@shared/ozon-tracking-steps";

/**
 * Компактная инструкция «как найти заказ в приложении Ozon».
 * Тексты — `@shared/ozon-tracking-steps` (там же версия для письма).
 */
export function OzonTrackingSteps({
  className = "",
  title = OZON_TRACKING_TITLE,
}: {
  className?: string;
  title?: string;
}) {
  return (
    <div
      className={`rounded-r-lg border-l-4 border-l-[#005BFF] bg-[#F2F6FF] px-4 py-3 text-left ${className}`}
      data-testid="block-ozon-tracking-steps"
    >
      <p className="text-sm font-semibold text-foreground">{title}</p>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-[13px] leading-relaxed text-muted-foreground">
        {OZON_TRACKING_STEPS.map((step, idx) => (
          <li key={idx}>
            {ozonStepSegments(step).map((segment, sIdx) =>
              segment.strong ? (
                <strong key={sIdx} className="font-semibold text-foreground">
                  {segment.text}
                </strong>
              ) : (
                <span key={sIdx}>{segment.text}</span>
              )
            )}
          </li>
        ))}
      </ol>
      <p className="mt-2 text-xs text-muted-foreground/80">{OZON_TRACKING_NOTE}</p>
    </div>
  );
}
