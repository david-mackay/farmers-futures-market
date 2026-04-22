export enum OrderType {
  BID = 'BID',
  ASK = 'ASK',
}

export enum OrderStatus {
  OPEN = 'OPEN',
  FILLED = 'FILLED',
  CANCELLED = 'CANCELLED',
}

export enum UserRole {
  FARMER = 'FARMER',
  TRADER = 'TRADER',
}

/** Settlement rail an order travels on. */
export enum PaymentRail {
  CRYPTO = 'CRYPTO',
  STRIPE = 'STRIPE',
}

/** Lifecycle kind for a Payment row. */
export enum PaymentKind {
  ESCROW_FUND = 'ESCROW_FUND',
  RELEASE = 'RELEASE',
  REFUND = 'REFUND',
}

export enum PaymentStatus {
  PENDING = 'PENDING',
  SUCCEEDED = 'SUCCEEDED',
  FAILED = 'FAILED',
  CANCELLED = 'CANCELLED',
}

/**
 * One persisted record per rail-side operation:
 * - Stripe: PaymentIntent / Transfer / Refund. external_id is the Stripe object id.
 * - Crypto: USDC transfer. external_id is the Solana tx signature.
 */
export interface Payment {
  id: string;
  order_id: string;
  rail: PaymentRail;
  kind: PaymentKind;
  status: PaymentStatus;
  external_id?: string | null;
  amount_units: number;
  /** 'usd' for Stripe (cents), 'usdc' for crypto (USDC smallest unit). */
  currency: string;
  idempotency_key?: string | null;
  user_id?: string | null;
  error?: string | null;
  created_at: string;
  updated_at: string;
}

/** Jamaican crops from jamaican_crops.json (common_name in UPPER_SNAKE). */
export enum CropType {
  ACKEE = 'ACKEE',
  BANANA = 'BANANA',
  PLANTAIN = 'PLANTAIN',
  COFFEE = 'COFFEE',
  PIMENTO = 'PIMENTO',
  COCOA = 'COCOA',
  COCONUT = 'COCONUT',
  BREADFRUIT = 'BREADFRUIT',
  MANGO = 'MANGO',
  GUAVA = 'GUAVA',
  SOURSOP = 'SOURSOP',
  PAPAYA = 'PAPAYA',
  PINEAPPLE = 'PINEAPPLE',
  WATERMELON = 'WATERMELON',
  PUMPKIN = 'PUMPKIN',
  TOMATO = 'TOMATO',
  CALLALOO = 'CALLALOO',
  SWEET_POTATO = 'SWEET_POTATO',
  YAM = 'YAM',
  CASSAVA = 'CASSAVA',
  DASHEEN = 'DASHEEN',
  GINGER = 'GINGER',
  TURMERIC = 'TURMERIC',
  HOT_PEPPER_SCOTCH_BONNET = 'HOT_PEPPER_SCOTCH_BONNET',
  OKRA = 'OKRA',
  THYME = 'THYME',
  SCALLION = 'SCALLION',
  SORREL = 'SORREL',
  PEANUT = 'PEANUT',
  GUNGO_PEA = 'GUNGO_PEA',
}

export interface User {
  id: string;
  address: string;
  email?: string | null;
  display_name: string;
  role: UserRole;
  /** True if farmer, false if buyer (stored in DB as is_farmer). */
  is_farmer: boolean;
  is_verified: boolean;
  verification_submitted_at?: string | null;
  /** Delivery address for buyers (wholesale). */
  delivery_address?: string | null;
  /** Farmer: total acreage. */
  acreage?: number | null;
  /** Farmer: crop types produced (e.g. "WHEAT,CORN"). */
  crops_produced?: string | null;
  /** Stripe Customer id (buyer-side). Created lazily on first Stripe charge. */
  stripe_customer_id?: string | null;
  /** Stripe Connect Custom account id (seller-side). Created at onboarding. */
  stripe_account_id?: string | null;
  /** Webhook-driven from `account.updated`: payouts_enabled && charges_enabled. */
  stripe_seller_eligible: boolean;
  /** Default true; gated only if we explicitly suspend Stripe charging for this user. */
  stripe_buyer_eligible: boolean;
  created_at: string;
}

export interface Order {
  id: string;
  creator_id: string;
  crop_type: CropType;
  type: OrderType;
  price: number;
  quantity: number;
  delivery_date: string;
  status: OrderStatus;
  filled_by?: string;
  filled_at?: string;
  /** When buyer placed funds in escrow (dev: in-app action). */
  escrow_funded_at?: string | null;
  /** When seller attested delivery. */
  delivered_at?: string | null;
  /** When buyer contested delivery (dispute). */
  contested_at?: string | null;
  /** When funds were released to seller. */
  funds_released_at?: string | null;
  /** When dispute was resolved with refund to buyer. */
  refunded_at?: string | null;
  /** Total order amount in USDC smallest unit (6 decimals). Set when filled. */
  total_amount_usdc?: number | null;
  /** Optional source contract order id when this order is a relist/transfer listing. */
  relist_source_order_id?: string | null;
  /** Settlement rail this order travels on. Defaults to CRYPTO for legacy rows. */
  payment_rail: PaymentRail;
  created_at: string;
}

export interface FutureVoucher {
  id: string;
  original_order_id: string;
  owner_id: string;
  crop_type: CropType;
  quantity: number;
  delivery_date: string;
  purchase_price: number;
  listed_price?: number;
  is_listed: boolean;
  created_at: string;
}

export interface CreateOrderRequest {
  crop_type: CropType;
  type: OrderType;
  price: number;
  quantity: number;
  delivery_date: string;
  relist_source_order_id?: string;
}

export interface FillOrderRequest {
  order_id: string;
}

export interface ListVoucherRequest {
  voucher_id: string;
  listed_price: number;
}

export interface HeatMapCell {
  crop_type: CropType;
  delivery_month: string;
  total_bid_quantity: number;
  total_ask_quantity: number;
  gap: number;
  avg_bid_price: number;
  avg_ask_price: number;
}

export interface PlantRecommendation {
  crop_type: CropType;
  total_demand: number;
  avg_bid_price: number;
  projected_revenue_per_acre: number;
  yield_per_acre: number;
  demand_supply_ratio: number;
}

export interface HedgeFlowCalculation {
  crop_type: CropType;
  acreage: number;
  expected_yield: number;
  recommended_price: number;
  projected_revenue: number;
}

/** One row of an optimized farm plan (knapsack-style allocation). */
export interface OptimizedPlanRow {
  crop_type: CropType;
  acres: number;
  estimated_kg: number;
  estimated_revenue: number;
  price_per_kg: number;
  days_to_harvest: number;
  /** Latest plant-by date to meet the target delivery (best bid). */
  plant_by_date: string;
  delivery_date: string;
  /** True if plant_by_date is in the past — delivery may be too soon to fulfill. */
  delivery_too_soon?: boolean;
}

export interface OptimizedPlan {
  total_acres_used: number;
  total_estimated_revenue: number;
  rows: OptimizedPlanRow[];
}

/** Socket.io: events the server emits to the client. */
export interface ServerToClientEvents {
  'order:created': (order: Order) => void;
  'order:filled': (order: Order) => void;
  'order:cancelled': (order: Order) => void;
  'voucher:listed': (voucher: FutureVoucher) => void;
  'voucher:sold': (voucher: FutureVoucher) => void;
}

/** Socket.io: events the client sends to the server. */
export interface ClientToServerEvents {
  'subscribe:orderbook': (filters?: { crop_type?: string; delivery_date?: string }) => void;
  'unsubscribe:orderbook': () => void;
}
