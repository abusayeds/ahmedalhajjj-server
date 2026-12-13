import Stripe from "stripe";
import { STRIPE_SECRET_KEY } from "../config";

// Shared Stripe client. Null when no secret key is configured (local dev without Stripe).
export const stripe: Stripe | null = STRIPE_SECRET_KEY
  ? new Stripe(STRIPE_SECRET_KEY, { apiVersion: "2024-04-10" as any })
  : null;

export type BillingCycle = "monthly" | "yearly";

export const addBillingPeriod = (from: Date, billingCycle: BillingCycle = "monthly") => {
  const end = new Date(from);
  end.setMonth(end.getMonth() + (billingCycle === "yearly" ? 12 : 1));
  return end;
};

// Yearly price when the admin has not set one. The dashboard shows the same default.
export const DEFAULT_YEARLY_MULTIPLIER = 10;

const parsePrice = (value: unknown): number | null => {
  const n = Number(String(value ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
};

type PricedPlan = { price: number; yearly?: string; yearlyEnabled?: boolean; isActive?: boolean };

/** Price for a billing cycle, or null when that cycle is not offered. Used for display and checkout. */
export const resolvePlanPrice = (subscription: PricedPlan, billingCycle: BillingCycle): number | null => {
  const monthly = parsePrice(subscription.price);
  if (billingCycle === "monthly") return monthly;
  if (subscription.yearlyEnabled === false) return null;
  const yearly = parsePrice(subscription.yearly);
  if (yearly) return yearly;
  return monthly ? Math.round(monthly * DEFAULT_YEARLY_MULTIPLIER * 100) / 100 : null;
};

/** Monthly and yearly pricing for the app, in one predictable shape. */
export const buildPlanPricing = (subscription: PricedPlan) => {
  const monthlyPrice = resolvePlanPrice(subscription, "monthly");
  const yearlyPrice = resolvePlanPrice(subscription, "yearly");
  const yearlyFullPrice = monthlyPrice ? monthlyPrice * 12 : null;

  return {
    currency: "usd",
    monthly: {
      available: monthlyPrice !== null,
      billingCycle: "monthly" as const,
      interval: "month",
      price: monthlyPrice,
    },
    yearly: {
      available: yearlyPrice !== null,
      billingCycle: "yearly" as const,
      interval: "year",
      price: yearlyPrice,
      pricePerMonth: yearlyPrice !== null ? Math.round((yearlyPrice / 12) * 100) / 100 : null,
      savings:
        yearlyPrice !== null && yearlyFullPrice
          ? Math.max(0, Math.round((yearlyFullPrice - yearlyPrice) * 100) / 100)
          : null,
      savingsPercent:
        yearlyPrice !== null && yearlyFullPrice
          ? Math.max(0, Math.round((1 - yearlyPrice / yearlyFullPrice) * 100))
          : null,
    },
  };
};
