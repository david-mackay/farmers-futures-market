'use client';

import { useState, useMemo, useCallback } from 'react';
import { Package } from 'lucide-react';
import { CROP_LABELS } from '@/shared/constants';
import { useUser } from '@/hooks/use-user';
import { useOrders } from '@/hooks/use-orders';
import { CropNameLink } from '@/components/crop-name-link';
import { formatPrice, formatDeliveryDate, formatKg } from '@/lib/format';
import { useCurrency } from '@/contexts/currency-context';
import { isSeller, isBuyer } from '@/lib/order-role';
import { api } from '@/lib/api-client';
import { CropType } from '@/shared/types';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { SkeletonCard } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import type { Order } from '@/shared/types';

const today = () => new Date().toISOString().slice(0, 10);

export default function DashboardPage() {
  useCurrency();
  const { user } = useUser();
  const { showToast } = useToast();

  const { orders: filledByMe, loading: loadingFilledByMe, refetch: refetchFilledByMe } = useOrders({
    status: 'FILLED',
    filled_by: user?.id ?? undefined,
  });
  const { orders: createdByMeFilled, loading: loadingCreatedByMe, refetch: refetchCreatedByMe } = useOrders({
    status: 'FILLED',
    creator_id: user?.id ?? undefined,
  });

  const refreshDeliveries = useCallback(() => {
    refetchFilledByMe();
    refetchCreatedByMe();
  }, [refetchFilledByMe, refetchCreatedByMe]);

  const [escrowLoading, setEscrowLoading] = useState<string | null>(null);

  const upcomingDeliveries = useMemo(() => {
    const cutoff = today();
    const seen = new Set<string>();
    const merged = [...filledByMe, ...createdByMeFilled].filter((o) => {
      if (seen.has(o.id)) return false;
      seen.add(o.id);
      return true;
    });
    return merged
      .filter((o) => o.delivery_date >= cutoff)
      .sort((a, b) => a.delivery_date.localeCompare(b.delivery_date));
  }, [filledByMe, createdByMeFilled]);

  const receiving = useMemo(
    () => (user ? upcomingDeliveries.filter((o) => isBuyer(o, user.id)) : []),
    [upcomingDeliveries, user],
  );

  const delivering = useMemo(
    () => (user ? upcomingDeliveries.filter((o) => isSeller(o, user.id)) : []),
    [upcomingDeliveries, user],
  );

  const loadingDeliveries =
    Boolean(user) && (loadingFilledByMe || loadingCreatedByMe);

  const renderOrderCard = (order: Order, role: 'buying' | 'selling', index: number) => {
    if (!user) return null;
    const total = order.quantity * order.price;
    const delivering = role === 'selling';
    const asBuyer = isBuyer(order, user.id);
    const asSeller = isSeller(order, user.id);
    const loadingThis = escrowLoading === order.id;
    const runEscrow = async (action: 'fund' | 'deliver' | 'confirm' | 'contest') => {
      setEscrowLoading(order.id);
      try {
        await api.post(`/api/orders/${order.id}/escrow/${action}`);
        refreshDeliveries();
        showToast('Contract updated');
      } finally {
        setEscrowLoading(null);
      }
    };

    return (
      <li
        key={order.id}
        className="list-stagger-item"
        style={{ animationDelay: `${Math.min(index * 50, 300)}ms` }}
      >
        <div className="px-4 sm:px-6 py-3.5">
          <div className="flex items-center justify-between gap-3 min-h-[3.25rem]">
            <div className="min-w-0">
              <CropNameLink
                cropName={CROP_LABELS[order.crop_type as CropType]}
                className="font-medium text-foreground hover:text-primary hover:underline"
              >
                {CROP_LABELS[order.crop_type as CropType]}
              </CropNameLink>
              <div className="text-xs text-muted mt-0.5">
                {formatDeliveryDate(order.delivery_date)}
                {delivering
                  ? ` · Delivering ${formatKg(order.quantity)}`
                  : ` · Receiving ${formatKg(order.quantity)}`}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="font-data font-semibold text-foreground">
                {delivering ? `${formatPrice(total)} to receive` : `${formatPrice(total)} to pay`}
              </div>
              <div className="text-xs text-muted">{formatPrice(order.price)}/kg</div>
            </div>
          </div>
          <div className="mt-2 pt-2 border-t border-border/60 flex flex-wrap items-center gap-2 text-xs">
            {order.refunded_at && <span className="text-muted">Refunded to buyer</span>}
            {order.funds_released_at && !order.refunded_at && (
              <span className="text-muted">Funds released</span>
            )}
            {order.contested_at && !order.funds_released_at && !order.refunded_at && (
              <span className="text-accent-red">
                Dispute has been filed. Settlement is paused for manual review.
              </span>
            )}
            {!order.funds_released_at && !order.contested_at && asBuyer && (
              <>
                {!order.escrow_funded_at && (
                  <Button size="sm" disabled={loadingThis} onClick={() => runEscrow('fund')} aria-busy={loadingThis}>
                    {loadingThis ? (
                      <span className="inline-flex items-center gap-2">
                        <Spinner size="sm" variant="inverse" />
                        Processing…
                      </span>
                    ) : (
                      `Fund escrow (${formatPrice(total)})`
                    )}
                  </Button>
                )}
                {order.escrow_funded_at && !order.delivered_at && (
                  <span className="text-muted">Waiting for seller to deliver</span>
                )}
                {order.delivered_at && (
                  <>
                    <Button size="sm" disabled={loadingThis} onClick={() => runEscrow('confirm')} aria-busy={loadingThis}>
                      {loadingThis ? (
                        <span className="inline-flex items-center gap-2">
                          <Spinner size="sm" variant="inverse" />
                          Processing…
                        </span>
                      ) : (
                        'Confirm receipt'
                      )}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={loadingThis}
                      onClick={() => runEscrow('contest')}
                      aria-busy={loadingThis}
                    >
                      {loadingThis ? (
                        <span className="inline-flex items-center gap-2">
                          <Spinner size="sm" variant="primary" />
                          Processing…
                        </span>
                      ) : (
                        'File dispute'
                      )}
                    </Button>
                    <span className="text-muted">Auto-releases in 1 day unless a dispute is filed</span>
                  </>
                )}
              </>
            )}
            {!order.funds_released_at && !order.contested_at && asSeller && (
              <>
                {!order.escrow_funded_at && (
                  <span className="text-muted">Waiting for buyer to fund escrow</span>
                )}
                {order.escrow_funded_at && !order.delivered_at && (
                  <Button size="sm" disabled={loadingThis} onClick={() => runEscrow('deliver')} aria-busy={loadingThis}>
                    {loadingThis ? (
                      <span className="inline-flex items-center gap-2">
                        <Spinner size="sm" variant="inverse" />
                        Processing…
                      </span>
                    ) : (
                      'Mark as delivered'
                    )}
                  </Button>
                )}
                {order.delivered_at && (
                  <span className="text-muted">
                    Delivery attested · waiting for buyer or 1-day auto-release
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </li>
    );
  };

  if (!user) {
    return (
      <div className="flex flex-col min-h-0 py-12 text-center text-muted px-4">
        Sign in to see your upcoming deliveries.
      </div>
    );
  }

  if (loadingDeliveries) {
    return (
      <div className="flex flex-col gap-6 py-6">
        <div className="flex flex-col items-center gap-3 py-8">
          <Spinner size="lg" variant="primary" />
          <p className="text-muted text-sm">Loading deliveries…</p>
        </div>
        <div className="space-y-2">
          {[1, 2, 3].map((i) => (
            <SkeletonCard key={i} />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-0">
      <section className="border-b border-border">
        <div className="py-3 px-4 sm:px-0">
          <h1 className="text-xl sm:text-2xl font-bold text-foreground">Dashboard</h1>
          <p className="text-muted text-xs sm:text-sm mt-0.5">Upcoming deliveries only</p>
        </div>
      </section>

      {upcomingDeliveries.length === 0 ? (
        <section className="py-12 px-4 text-center border-b border-border">
          <Package className="w-10 h-10 text-muted mx-auto mb-3" aria-hidden />
          <p className="text-muted">No upcoming deliveries.</p>
          <p className="text-sm text-muted mt-1">Filled contracts with future delivery dates appear here.</p>
        </section>
      ) : (
        <>
          <section className="border-b border-border">
            <div className="px-4 sm:px-6 py-3 flex items-center gap-2 bg-muted-bg/30 border-b border-border">
              <Package className="w-5 h-5 text-primary shrink-0" aria-hidden />
              <div>
                <h2 className="text-base font-semibold text-foreground">Receiving crops</h2>
                <p className="text-xs text-muted mt-0.5">You are the buyer · crops coming to you</p>
              </div>
            </div>
            {receiving.length === 0 ? (
              <p className="px-4 sm:px-6 py-8 text-sm text-muted text-center">Nothing scheduled.</p>
            ) : (
              <ul className="divide-y divide-border">{receiving.map((o, i) => renderOrderCard(o, 'buying', i))}</ul>
            )}
          </section>

          <section className="border-b border-border">
            <div className="px-4 sm:px-6 py-3 flex items-center gap-2 bg-muted-bg/30 border-b border-border">
              <Package className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden />
              <div>
                <h2 className="text-base font-semibold text-foreground">Delivering crops</h2>
                <p className="text-xs text-muted mt-0.5">You are the seller · you supply the crops</p>
              </div>
            </div>
            {delivering.length === 0 ? (
              <p className="px-4 sm:px-6 py-8 text-sm text-muted text-center">Nothing scheduled.</p>
            ) : (
              <ul className="divide-y divide-border">{delivering.map((o, i) => renderOrderCard(o, 'selling', i))}</ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
