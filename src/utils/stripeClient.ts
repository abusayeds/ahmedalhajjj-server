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

/** Price for a billing cycle, or null when that cycle has no usable price. */
export const resolvePlanPrice = (
  subscription: { price: number; yearly?: string; yearlyEnabled?: boolean },
  billingCycle: BillingCycle,
): number | null => {
  if (billingCycle === "monthly") return Number(subscription.price);
  if (subscription.yearlyEnabled === false) return null;
  const yearly = Number(String(subscription.yearly ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(yearly) && yearly > 0 ? yearly : null;
};
