'use client';

import { useMemo, useState, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import { CropType, OrderType, type Order } from '@/shared/types';
import { CROP_LABELS } from '@/shared/constants';
import { useOrders } from '@/hooks/use-orders';
import { OrderForm, type OrderFormLiveSummary } from '@/components/order-book/order-form';
import { Modal } from '@/components/ui/modal';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { formatPrice, formatDeliveryDate, formatKg } from '@/lib/format';

type MarketTab = 'want_buy' | 'want_sell';

/** Sell orders (asks) — people offering crops. Buy tab lists these. */
/** Buy orders (bids) — people wanting to buy. Sell tab lists these. */

function groupOrdersByCrop(orders: Order[]): [CropType, Order[]][] {
  const map = new Map<CropType, Order[]>();
  for (const o of orders) {
    const c = o.crop_type as CropType;
    if (!map.has(c)) map.set(c, []);
    map.get(c)!.push(o);
  }
  for (const arr of map.values()) {
    arr.sort((a, b) => a.delivery_date.localeCompare(b.delivery_date));
  }
  return Array.from(map.entries()).sort((a, b) =>
    CROP_LABELS[a[0]].localeCompare(CROP_LABELS[b[0]]),
  );
}

const emptySummary = (verb: 'buy' | 'sell'): OrderFormLiveSummary => ({
  verb,
  amountKg: 0,
  cropLabel: '…',
  dateFormatted: '…',
});

export default function MarketsPage() {
  const searchParams = useSearchParams();
  const cropFilter = searchParams.get('crop') || '';

  const [marketTab, setMarketTab] = useState<MarketTab>('want_buy');
  const [showBuyModal, setShowBuyModal] = useState(false);
  const [showSellModal, setShowSellModal] = useState(false);
  const [buySummary, setBuySummary] = useState<OrderFormLiveSummary>(() => emptySummary('buy'));
  const [sellSummary, setSellSummary] = useState<OrderFormLiveSummary>(() => emptySummary('sell'));

  const { orders: sellSideOrders, loading: loadingAsks, refetch: refetchAsks } = useOrders({
    status: 'OPEN',
    type: OrderType.ASK,
  });
  const { orders: buySideOrders, loading: loadingBids, refetch: refetchBids } = useOrders({
    status: 'OPEN',
    type: OrderType.BID,
  });

  const refetchAll = useCallback(() => {
    void refetchAsks();
    void refetchBids();
  }, [refetchAsks, refetchBids]);

  const { orders, loading } =
    marketTab === 'want_buy'
      ? { orders: sellSideOrders, loading: loadingAsks }
      : { orders: buySideOrders, loading: loadingBids };

  const grouped = useMemo(() => {
    const filtered = cropFilter
      ? orders.filter((o) => o.crop_type === cropFilter)
      : orders;
    return groupOrdersByCrop(filtered);
  }, [orders, cropFilter]);

  const { showToast } = useToast();

  const openBuyModal = () => {
    setBuySummary(emptySummary('buy'));
    setShowBuyModal(true);
  };

  const openSellModal = () => {
    setSellSummary(emptySummary('sell'));
    setShowSellModal(true);
  };

  const summarySentence = (s: OrderFormLiveSummary) =>
    `You are trying to ${s.verb} ${s.amountKg > 0 ? s.amountKg : '…'} kg of ${s.cropLabel} on the date ${s.dateFormatted}`;

  return (
    <div className="flex flex-col min-h-0 pb-28 md:pb-24">
      <div className="border-b border-border bg-background shrink-0">
        <div className="px-4 sm:px-6 pt-4 pb-2">
          <h1 className="text-xl sm:text-2xl font-bold text-foreground">Markets</h1>
          <p className="text-muted text-xs sm:text-sm mt-0.5">
            Open orders grouped by crop · earliest delivery first
          </p>
        </div>
        <div className="flex border-t border-border">
          <button
            type="button"
            onClick={() => setMarketTab('want_buy')}
            className={`flex-1 px-3 py-3 text-sm font-semibold transition-colors text-center leading-tight ${
              marketTab === 'want_buy'
                ? 'text-primary border-b-2 border-primary -mb-px bg-primary/5'
                : 'text-muted border-b-2 border-transparent hover:text-foreground'
            }`}
          >
            I want to buy
          </button>
          <button
            type="button"
            onClick={() => setMarketTab('want_sell')}
            className={`flex-1 px-3 py-3 text-sm font-semibold transition-colors text-center leading-tight ${
              marketTab === 'want_sell'
                ? 'text-primary border-b-2 border-primary -mb-px bg-primary/5'
                : 'text-muted border-b-2 border-transparent hover:text-foreground'
            }`}
          >
            I want to sell
          </button>
        </div>
        <p className="px-4 sm:px-6 py-2 text-xs text-muted border-t border-border bg-muted-bg/20">
          {marketTab === 'want_buy'
            ? 'Showing sell orders — sellers offering crops you can buy into.'
            : 'Showing buy orders — buyers looking for crops you can supply.'}
        </p>
      </div>

      <div className="flex-1 overflow-auto min-h-0">
        {loading ? (
          <div className="flex flex-col items-center gap-3 py-16">
            <Spinner size="lg" variant="primary" />
            <p className="text-muted text-sm">Loading orders…</p>
          </div>
        ) : grouped.length === 0 ? (
          <div className="px-4 sm:px-6 py-12 text-center text-muted text-sm">
            {cropFilter
              ? `No open orders for ${CROP_LABELS[cropFilter as CropType] ?? cropFilter} in this view.`
              : marketTab === 'want_buy'
                ? 'No open sell orders right now.'
                : 'No open buy orders right now.'}
          </div>
        ) : (
          <div className="divide-y divide-border">
            {grouped.map(([crop, cropOrders]) => (
              <section key={crop} className="bg-card">
                <div className="px-4 sm:px-6 py-2.5 bg-muted-bg/40 border-b border-border/80">
                  <h2 className="text-base font-semibold text-foreground">{CROP_LABELS[crop]}</h2>
                </div>
                <ul className="divide-y divide-border">
                  {cropOrders.map((order) => {
                    const total = order.quantity * order.price;
                    return (
                      <li key={order.id} className="px-4 sm:px-6 py-3.5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs text-muted">
                              {marketTab === 'want_buy' ? 'Sell order' : 'Buy order'} ·{' '}
                              {formatDeliveryDate(order.delivery_date)}
                            </p>
                            <p className="mt-1 font-medium text-foreground tabular-nums">
                              {formatKg(order.quantity)} @ {formatPrice(order.price)}/kg
                            </p>
                          </div>
                          <div className="shrink-0 text-right">
                            <span className="text-xs text-muted block">Notional</span>
                            <span className="font-data font-semibold text-foreground tabular-nums">
                              {formatPrice(total)}
                            </span>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>

      {/* Floating actions — above bottom nav on mobile */}
      <div
        className="fixed bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px)+0.25rem)] left-0 right-0 z-40 px-4 flex gap-3 pointer-events-none md:bottom-8 md:max-w-lg md:left-1/2 md:-translate-x-1/2 md:px-0"
      >
        <button
          type="button"
          onClick={openBuyModal}
          className="pointer-events-auto flex-1 rounded-xl bg-accent-red text-white font-semibold py-3.5 px-4 shadow-lg shadow-accent-red/25 hover:opacity-95 active:scale-[0.98] transition-all min-h-[3rem] touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-red focus-visible:ring-offset-2"
        >
          Create buy order
        </button>
        <button
          type="button"
          onClick={openSellModal}
          className="pointer-events-auto flex-1 rounded-xl bg-emerald-600 text-white font-semibold py-3.5 px-4 shadow-lg shadow-emerald-900/20 hover:opacity-95 active:scale-[0.98] transition-all min-h-[3rem] touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
        >
          Create sell order
        </button>
      </div>

      <Modal open={showBuyModal} onClose={() => setShowBuyModal(false)} title="Create buy order">
        <div
          className="mb-4 rounded-lg border border-border bg-muted-bg/60 px-3 py-2.5 text-sm text-foreground"
          role="status"
          aria-live="polite"
          title="Live summary of your order"
        >
          {summarySentence(buySummary)}
        </div>
        <OrderForm
          forcedOrderType={OrderType.BID}
          onValuesChange={setBuySummary}
          onSuccess={() => {
            setShowBuyModal(false);
            refetchAll();
            showToast('Order placed');
          }}
          autoFocusFirstField
        />
      </Modal>

      <Modal open={showSellModal} onClose={() => setShowSellModal(false)} title="Create sell order">
        <div
          className="mb-4 rounded-lg border border-border bg-muted-bg/60 px-3 py-2.5 text-sm text-foreground"
          role="status"
          aria-live="polite"
          title="Live summary of your order"
        >
          {summarySentence(sellSummary)}
        </div>
        <OrderForm
          forcedOrderType={OrderType.ASK}
          onValuesChange={setSellSummary}
          onSuccess={() => {
            setShowSellModal(false);
            refetchAll();
            showToast('Sell order posted');
          }}
          autoFocusFirstField
        />
      </Modal>
    </div>
  );
}
