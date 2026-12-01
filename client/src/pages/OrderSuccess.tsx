import { useParams, Link, useLocation } from "wouter";
import { useEffect, useState } from "react";
import { RecommendationBlock } from "@/components/RecommendationBlock";
import { CheckCircle, XCircle, Loader2, MessageSquare, ShoppingBag, Clock, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Navbar } from "@/components/Navbar";
import { Footer } from "@/components/Footer";
import SEO from "@/components/SEO";
import AddonOrderDialog from "@/components/AddonOrderDialog";
import { OzonTrackingSteps } from "@/components/OzonTrackingSteps";
import { pushEcommercePurchase, vkReachGoalPurchase, ensureMetrikaLoaded, reachGoal } from "@/lib/ecommerce";

interface OrderStatus {
  orderId: number;
  status: string;
  paid: boolean;
  productIds?: number[];
  items?: Array<{ id: string; name: string; price: number; quantity?: number; variant?: string }>;
  /** "cdek" | "ozon" | "pickup" — с сервера, нужен для инструкции Ozon. */
  deliveryService?: string | null;
  /** Номер отправления Ozon (появляется после оплаты). */
  ozonPostingNumber?: string | null;
}

export default function OrderSuccess() {
  const { orderId } = useParams<{ orderId: string }>();
  const [, setLocation] = useLocation();
  const [loading, setLoading] = useState(true);
  const [orderStatus, setOrderStatus] = useState<OrderStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addonOpen, setAddonOpen] = useState(false);

  // Detect invoice (wholesale preorder) mode from query param
  const isInvoiceOrder = typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("invoice") === "1"
    : false;

  useEffect(() => {
    // Invoice (wholesale preorder) orders are never paid online — skip polling
    if (isInvoiceOrder) {
      setLoading(false);
      return;
    }

    let intervalId: NodeJS.Timeout | null = null;
    
    const checkStatus = async () => {
      try {
        const response = await fetch(`/api/orders/${orderId}/status`);
        if (!response.ok) {
          throw new Error("Не удалось получить статус заказа");
        }
        const data = await response.json();
        setOrderStatus(data);
        
        if (!data.paid && data.status === "cancelled") {
          setLocation(`/order-failed/${orderId}`);
        }
        
        // Stop polling if payment confirmed
        if (data.paid || data.status === "paid") {
          // Яндекс.Метрика e-commerce: purchase — ТОЛЬКО после подтверждённой оплаты.
          // Дедуп по orderId в localStorage (защита от повторов при обновлении страницы).
          const items: any[] = Array.isArray((data as any).items) ? (data as any).items : [];
          if (items.length > 0) {
            pushEcommercePurchase(orderId, items.map((it: any) => ({
              id: it.id,
              name: it.name,
              priceCents: Number(it.price) || 0,
              variant: it.variant,
              quantity: Number(it.quantity) || 1,
            })));
            // VK Реклама: покупка (purchase) — только после подтверждённой оплаты,
            // стоимость заказа в рублях, один раз на заказ (дедуп в localStorage).
            // product_id — ID всех товаров заказа (как в pushEcommercePurchase; должны
            // совпадать с ID товаров в фиде VK) для товарной аналитики и ретаргетинга.
            const vkTotalRub = items.reduce(
              (s: number, it: any) => s + (Number(it.price) || 0) * (Number(it.quantity) || 1), 0
            ) / 100;
            const vkProductIds = items.map((it: any) => it.id).filter((id: any) => id != null && String(id).length > 0);
            vkReachGoalPurchase(orderId, vkTotalRub, vkProductIds);
          }
          // Метрика на success-page нужна сразу (после возврата с платёжки), плюс цель
          // успешной оплаты отдельно от purchase для воронки. Идемпотентно.
          ensureMetrikaLoaded();
          reachGoal("payment_success");
          if (intervalId) {
            clearInterval(intervalId);
          }
        }
      } catch (err: any) {
        setError("Не удалось проверить статус заказа. Попробуйте обновить страницу.");
      } finally {
        setLoading(false);
      }
    };

    // Initial check
    checkStatus();
    
    // Poll every 3 seconds until payment confirmed
    intervalId = setInterval(checkStatus, 3000);
    
    return () => {
      if (intervalId) {
        clearInterval(intervalId);
      }
    };
  }, [orderId, setLocation, isInvoiceOrder]);

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col bg-background">
        <Navbar />
        <main className="flex-1 container mx-auto px-4 py-16 flex items-center justify-center">
          <Card className="max-w-md w-full text-center">
            <CardContent className="py-12">
              <Loader2 className="w-12 h-12 animate-spin mx-auto text-muted-foreground" />
              <p className="mt-4 text-muted-foreground">Проверяем статус оплаты...</p>
            </CardContent>
          </Card>
        </main>
        <Footer />
      </div>
    );
  }

  const isPaid = orderStatus?.paid || orderStatus?.status === "paid";
  const numericOrderId = Number(orderId);

  // ── Оптовый предзаказ по счёту — специальный UI ───────────────────────────
  if (isInvoiceOrder) {
    return (
      <div className="min-h-screen flex flex-col bg-background">
        <SEO title="Предзаказ оформлен | BOOOMERANGS" noindex={true} />
        <Navbar />
        <main className="flex-1 container mx-auto px-4 py-16 flex flex-col items-center gap-6">
          <Card className="max-w-md w-full text-center">
            <CardHeader>
              <div className="flex justify-center mb-4">
                <FileText className="w-16 h-16 text-blue-500" />
              </div>
              <CardTitle className="text-2xl">Предзаказ оформлен!</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-muted-foreground">
                Ваш оптовый предзаказ #{orderId} принят.
              </p>
              <p className="text-sm text-muted-foreground">
                Счёт на предоплату 50% отправлен на вашу электронную почту. Оставшиеся 50% выставим перед отгрузкой.
              </p>
              <p className="text-sm text-muted-foreground">
                Наш менеджер свяжется с вами для подтверждения заказа.
              </p>
              <div className="flex flex-col gap-2 pt-4">
                <Link href="/wholesale-profile">
                  <Button className="w-full">
                    Мои заказы
                  </Button>
                </Link>
                <Link href="/">
                  <Button variant="outline" className="w-full">
                    На главную
                  </Button>
                </Link>
              </div>
            </CardContent>
          </Card>
        </main>
        <Footer />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-background">
      <SEO title="Заказ оформлен" noindex={true} />
      <Navbar />
      <main className="flex-1 container mx-auto px-4 py-16 flex flex-col items-center gap-6">
        <Card className="max-w-md w-full text-center">
          <CardHeader>
            <div className="flex justify-center mb-4">
              {isPaid ? (
                <CheckCircle className="w-16 h-16 text-green-500" />
              ) : (
                <XCircle className="w-16 h-16 text-orange-500" />
              )}
            </div>
            <CardTitle className="text-2xl">
              {isPaid ? "Заказ успешно оплачен!" : "Ожидание оплаты"}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {isPaid ? (
              <>
                <p className="text-muted-foreground">
                  Спасибо за покупку! Ваш заказ #{orderId} успешно оплачен и передан в обработку.
                </p>
                <p className="text-sm text-muted-foreground">
                  Информация о заказе отправлена на вашу электронную почту.
                </p>
              </>
            ) : (
              <>
                <p className="text-muted-foreground">
                  Заказ #{orderId} создан, но оплата пока не подтверждена. 
                  Если вы оплатили заказ, статус обновится автоматически.
                </p>
                <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Проверяем статус оплаты...</span>
                </div>
              </>
            )}
            {error && (
              <p className="text-sm text-red-500">{error}</p>
            )}
            <div className="flex flex-col gap-2 pt-4">
              <Link href="/products">
                <Button className="w-full" data-testid="button-continue-shopping">
                  Продолжить покупки
                </Button>
              </Link>
              <Link href="/">
                <Button variant="outline" className="w-full" data-testid="button-go-home">
                  На главную
                </Button>
              </Link>
            </div>

            {isPaid && (
              <div className="border-t pt-4 mt-2">
                <div className="flex flex-col items-center gap-3">
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <MessageSquare className="w-4 h-4" />
                    <p className="text-sm">Поделись впечатлением — это важно для нас</p>
                  </div>
                  <Link href="/profile">
                    <Button variant="outline" size="sm" data-testid="button-leave-review">
                      Написать отзыв
                    </Button>
                  </Link>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {isPaid && orderStatus?.deliveryService === "ozon" && (
          <Card className="max-w-md w-full" data-testid="card-ozon-tracking">
            <CardContent className="py-4">
              <OzonTrackingSteps />
            </CardContent>
          </Card>
        )}

        {isPaid && !isNaN(numericOrderId) && (
          <Card className="max-w-md w-full border-dashed border-2 bg-muted/20" data-testid="card-addon-cta">
            <CardContent className="py-5 flex flex-col items-center gap-3 text-center">
              <ShoppingBag className="w-8 h-8 text-primary" />
              <div>
                <p className="font-semibold text-sm">Забыли что-нибудь добавить?</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Вы можете дополнить заказ #{orderId} без новой доставки
                </p>
              </div>
              <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <Clock className="w-3 h-3" />
                <span>Доступно в течение 12 часов после оплаты</span>
              </div>
              <Button
                size="sm"
                onClick={() => setAddonOpen(true)}
                data-testid="button-open-addon-from-success"
              >
                + Добавить товары к заказу
              </Button>
            </CardContent>
          </Card>
        )}

        {isPaid && orderStatus?.productIds && orderStatus.productIds.length > 0 && (
          <div className="w-full">
            <RecommendationBlock
              productId={orderStatus.productIds[0]}
              title="К вашему заказу также подойдёт"
            />
          </div>
        )}
      </main>
      <Footer />

      {addonOpen && !isNaN(numericOrderId) && (
        <AddonOrderDialog
          orderId={numericOrderId}
          open={addonOpen}
          onClose={() => setAddonOpen(false)}
        />
      )}
    </div>
  );
}
