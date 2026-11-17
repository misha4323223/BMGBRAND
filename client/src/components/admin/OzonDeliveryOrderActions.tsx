import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, FileText, Loader2, RefreshCw, Truck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { adminFetch } from "@/lib/admin-fetch";

interface OzonTrackingInfo {
  status?: string;
  statusLabel?: string;
  statusChangedAt?: string | null;
  fullAddress?: string | null;
  deliveryAt?: string | null;
}

interface OzonTrackingResponse {
  success?: boolean;
  info?: OzonTrackingInfo | null;
  error?: string;
}

/**
 * Ozon Delivery API в карточке заказа админки: текущий статус отправления,
 * подтверждение сборки (без него посылка не уходит) и PDF-этикетка.
 */
export function OzonDeliveryOrderActions({
  orderId,
  postingNumber,
  apiKey,
}: {
  orderId: number;
  postingNumber: string;
  apiKey: string;
}) {
  const [tracking, setTracking] = useState<OzonTrackingResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [approving, setApproving] = useState(false);
  const [labelLoading, setLabelLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(
    async (refresh = false) => {
      if (!postingNumber) return;
      setLoading(true);
      setError(null);
      try {
        const data = await adminFetch(
          "/api/admin/ozon-delivery-api/posting",
          apiKey,
          {
            method: "POST",
            body: JSON.stringify({ postingNumber, refresh }),
          },
        );
        setTracking(data);
      } catch (err: any) {
        setError(
          err?.data?.error || err?.message || "Не удалось получить статус Ozon",
        );
      } finally {
        setLoading(false);
      }
    },
    [apiKey, postingNumber],
  );

  useEffect(() => {
    loadStatus(false);
  }, [loadStatus]);

  const approve = async () => {
    setApproving(true);
    setError(null);
    try {
      await adminFetch("/api/admin/ozon-delivery-api/approve", apiKey, {
        method: "POST",
        body: JSON.stringify({ postingNumber }),
      });
      await loadStatus(true);
    } catch (err: any) {
      setError(
        err?.data?.error || err?.message || "Не удалось подтвердить сборку",
      );
    } finally {
      setApproving(false);
    }
  };

  const downloadLabel = async () => {
    setLabelLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/ozon-delivery-api/label", {
        method: "POST",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ postingNumber }),
        credentials: "include",
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({} as any));
        throw new Error(payload.error || `HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `ozon-${postingNumber}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(
        err?.data?.error || err?.message || "Не удалось скачать этикетку",
      );
    } finally {
      setLabelLoading(false);
    }
  };

  return (
    <div
      className="mt-1 p-2 bg-blue-50 dark:bg-blue-950/30 rounded text-xs space-y-1.5"
      data-testid={`ozon-actions-${orderId}`}
    >
      <div className="flex items-center gap-1.5 flex-wrap">
        <Truck className="w-3 h-3 shrink-0" />
        <span>Ozon отправление:</span>
        <span className="font-mono">{postingNumber}</span>
        {tracking?.info?.statusLabel && (
          <Badge variant="outline" className="text-[10px] h-4 px-1">
            {tracking.info.statusLabel}
          </Badge>
        )}
      </div>

      {tracking?.info?.status &&
        (tracking.info.status === "created" ||
          tracking.info.status === "forming_failed") && (
          <p className="text-amber-600 dark:text-amber-400">
            Ждёт подтверждения: нажмите «Подтвердить сборку», когда заказ
            упакован — без этого Ozon не даст этикетку.
          </p>
        )}
      {tracking?.info?.fullAddress && (
        <p className="text-muted-foreground">{tracking.info.fullAddress}</p>
      )}
      {tracking?.info?.deliveryAt && (
        <p className="text-muted-foreground">
          Ожидаемая доставка:{" "}
          {new Date(tracking.info.deliveryAt).toLocaleDateString("ru-RU")}
        </p>
      )}
      {error && <p className="text-destructive">{error}</p>}

      <div className="flex flex-wrap gap-1">
        <Button
          size="sm"
          variant="outline"
          className="h-6 text-xs px-2"
          onClick={() => loadStatus(true)}
          disabled={loading}
          data-testid={`button-ozon-status-${orderId}`}
        >
          {loading ? (
            <Loader2 className="w-3 h-3 mr-1 animate-spin" />
          ) : (
            <RefreshCw className="w-3 h-3 mr-1" />
          )}
          Статус
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-6 text-xs px-2"
          onClick={approve}
          disabled={approving}
          data-testid={`button-ozon-approve-${orderId}`}
        >
          {approving ? (
            <Loader2 className="w-3 h-3 mr-1 animate-spin" />
          ) : (
            <CheckCircle2 className="w-3 h-3 mr-1" />
          )}
          Подтвердить сборку
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-6 text-xs px-2"
          onClick={downloadLabel}
          disabled={labelLoading}
          data-testid={`button-ozon-label-${orderId}`}
        >
          {labelLoading ? (
            <Loader2 className="w-3 h-3 mr-1 animate-spin" />
          ) : (
            <FileText className="w-3 h-3 mr-1" />
          )}
          Этикетка PDF
        </Button>
      </div>
    </div>
  );
}
