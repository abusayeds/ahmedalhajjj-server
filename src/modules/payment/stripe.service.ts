import Stripe from "stripe";
import mongoose from "mongoose";
import { Request, Response } from "express";
import { FRONTEND_URL, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET } from "../../config";
import { UserModel } from "../../modules/basic_modules/user/user.model";
import { PurchaseModel, SubscriptionModel } from "../../modules/basic_modules/subscription/subscription.model";
import { IPurchase } from "../../modules/basic_modules/subscription/subscription.interface";
import { CouponModel } from "../../modules/basic_modules/coupon/coupon.model";
import { buildPlanSnapshot } from "../../utils/planSnapshot";
import { deactivateOtherPurchases, cancelOtherStripeSubscriptions } from "../../utils/purchaseHelper";
import { stripe, addBillingPeriod, BillingCycle } from "../../utils/stripeClient";

const DAY_MS = 24 * 60 * 60 * 1000;

const resolveSubscriptionType = (name?: string) => {
  const value = (name || "").toLowerCase();
  if (value.includes("forex")) return "Forex";
  if (value.includes("crypto")) return "Crypto";
  return "VIP";
};

const idOf = (value: unknown): string | undefined => {
  if (!value) return undefined;
  if (typeof value === "string") return value;
  return (value as { id?: string }).id;
};

// `invoice.subscription` moved to `invoice.parent.subscription_details` in newer
// Stripe API versions; the webhook endpoint's version decides which one we get.
const getInvoiceSubscriptionId = (invoice: any): string | undefined =>
  idOf(invoice.subscription) || idOf(invoice.parent?.subscription_details?.subscription);

/** Updates the user only while this purchase is their current one. */
const syncUserIfCurrent = async (purchase: IPurchase, update: Record<string, unknown>) => {
  await UserModel.updateOne(
    { _id: purchase.userId, currentSubscription: purchase._id },
    { $set: update },
  );
};

const incrementCouponUse = async (couponCode?: string) => {
  if (!couponCode) return;
  const coupon = await CouponModel.findOne({ code: couponCode.toUpperCase() });
  if (!coupon) return;
  coupon.used = (coupon.used || 0) + 1;
  if (coupon.used >= coupon.limit) {
    coupon.status = "Exhausted";
  }
  await coupon.save();
};

/**
 * The one place a paid period is calculated. Buying the same plan while it is
 * still running extends it from its current end date (renewal); any other
 * purchase starts on the payment date (unused days of the old plan are not carried over).
 */
export const computePaidPeriod = async (
  userId: string,
  planName: string,
  billingCycle: BillingCycle = "monthly",
  excludePurchaseId?: string,
) => {
  const now = new Date();
  const filter: Record<string, unknown> = {
    userId,
    isActive: true,
    paymentStatus: "completed",
    isFreeTrial: false,
    subscriptionName: planName,
    endDate: { $gt: now },
  };
  if (excludePurchaseId) filter._id = { $ne: excludePurchaseId };

  const current = await PurchaseModel.findOne(filter).sort({ endDate: -1 });
  const base = current ? new Date(current.endDate) : now;

  return {
    startDate: now,
    endDate: addBillingPeriod(base, billingCycle),
    isRenewal: Boolean(current),
  };
};

interface PaidCheckoutInfo {
  sessionId: string;
  customerId?: string;
  stripeSubscriptionId?: string;
  amountPaid?: number;
  couponCode?: string;
}

/**
 * Switches the user to a paid purchase. Idempotent: the purchase is claimed
 * atomically, so a retried webhook, the reconcile job and the verify endpoint
 * can all call it and only the first one applies it.
 */
export const activatePaidPurchase = async (purchase: IPurchase, info: PaidCheckoutInfo) => {
  if (purchase.paymentStatus === "completed") {
    return { purchase, alreadyProcessed: true };
  }

  const userId = String(purchase.userId);
  const billingCycle = purchase.billingCycle || "monthly";
  const { startDate, endDate } = await computePaidPeriod(
    userId,
    purchase.subscriptionName,
    billingCycle,
    String(purchase._id),
  );

  const subscription = purchase.subscriptionId
    ? await SubscriptionModel.findById(purchase.subscriptionId)
    : null;

  const set: Record<string, unknown> = {
    paymentStatus: "completed",
    isActive: true,
    isFreeTrial: false,
    autoRenew: true,
    renewalAttempts: 0,
    startDate,
    endDate,
    stripeSessionId: info.sessionId,
  };
  if (subscription) set.planSnapshot = buildPlanSnapshot(subscription, billingCycle);
  if (info.customerId) set.stripeCustomerId = info.customerId;
  if (info.stripeSubscriptionId) set.stripeSubscriptionId = info.stripeSubscriptionId;
  if (info.amountPaid && info.amountPaid > 0) set.amount = info.amountPaid;

  const claimed = await PurchaseModel.findOneAndUpdate(
    { _id: purchase._id, paymentStatus: { $ne: "completed" } },
    { $set: set, $unset: { cancelledAt: "", freeTrialEndDate: "" } },
    { new: true },
  );

  if (!claimed) {
    return { purchase: await PurchaseModel.findById(purchase._id), alreadyProcessed: true };
  }

  await deactivateOtherPurchases(userId, String(claimed._id), startDate);

  await UserModel.findByIdAndUpdate(userId, {
    subscriptionType: resolveSubscriptionType(claimed.subscriptionName),
    subscriptionStatus: "active",
    subscriptionEndDate: endDate,
    currentSubscription: claimed._id,
  });

  try {
    await cancelOtherStripeSubscriptions(userId, info.stripeSubscriptionId);
  } catch (error: any) {
    console.error("Failed to cancel old Stripe subscriptions:", error?.message);
  }

  await incrementCouponUse(info.couponCode);

  console.log(`Activated purchase ${claimed._id} (${claimed.subscriptionName}) for user ${userId}`);
  return { purchase: claimed, alreadyProcessed: false };
};

/** Finds (or, for a session we have no record of, creates) the purchase a checkout pays for. */
const findPurchaseForSession = async (session: Stripe.Checkout.Session) => {
  const bySession = await PurchaseModel.findOne({ stripeSessionId: session.id });
  if (bySession) return bySession;

  const meta = session.metadata || {};

  // Checkouts started before stripeSessionId existed point at a reused purchase
  // record. Take it only if it is still waiting for this payment.
  if (meta.purchaseId && mongoose.isValidObjectId(meta.purchaseId)) {
    const legacy = await PurchaseModel.findById(meta.purchaseId);
    if (
      legacy &&
      String(legacy.userId) === String(meta.userId) &&
      !legacy.stripeSessionId &&
      legacy.paymentStatus !== "completed"
    ) {
      return legacy;
    }
  }

  if (!meta.userId || !meta.subscriptionId || !mongoose.isValidObjectId(meta.subscriptionId)) {
    return null;
  }

  // The payment is real but its purchase record was overwritten or lost:
  // rebuild it from the session so the user still gets what they paid for.
  const subscription = await SubscriptionModel.findById(meta.subscriptionId);
  const billingCycle: BillingCycle = meta.billingCycle === "yearly" ? "yearly" : "monthly";
  const now = new Date();

  return PurchaseModel.create({
    userId: meta.userId,
    subscriptionId: meta.subscriptionId,
    subscriptionName: subscription?.name || meta.subscriptionName || "VIP",
    planSnapshot: subscription ? buildPlanSnapshot(subscription, billingCycle) : undefined,
    billingCycle,
    isFreeTrial: false,
    paymentStatus: "pending",
    isActive: false,
    amount: (session.amount_total || 0) / 100,
    startDate: now,
    endDate: now,
    stripeSessionId: session.id,
  });
};

export const handlePaidCheckoutSession = async (session: Stripe.Checkout.Session) => {
  if (session.payment_status !== "paid") {
    console.log(`Checkout ${session.id} completed with payment_status=${session.payment_status}; not activating.`);
    return null;
  }

  const purchase = await findPurchaseForSession(session);
  if (!purchase) {
    console.error(`No purchase found for paid checkout session ${session.id}`);
    return null;
  }

  return activatePaidPurchase(purchase, {
    sessionId: session.id,
    customerId: idOf(session.customer),
    stripeSubscriptionId: idOf(session.subscription),
    amountPaid: (session.amount_total || 0) / 100,
    couponCode: session.metadata?.couponCode || undefined,
  });
};

/** Marks an unpaid checkout as closed. Never touches the user's current access. */
const closePendingSession = async (sessionId: string, status: "expired" | "failed") => {
  await PurchaseModel.updateOne(
    { stripeSessionId: sessionId, paymentStatus: "pending" },
    { $set: { paymentStatus: status, isActive: false } },
  );
};

const handleInvoicePaid = async (invoice: Stripe.Invoice) => {
  // The first invoice is the checkout itself; checkout.session.completed handles it.
  if (invoice.billing_reason !== "subscription_cycle") return;

  const stripeSubscriptionId = getInvoiceSubscriptionId(invoice);
  if (!stripeSubscriptionId) return;

  const purchase = await PurchaseModel.findOne({
    stripeSubscriptionId,
    paymentStatus: "completed",
  }).sort({ createdAt: -1 });

  if (!purchase || purchase.lastInvoiceId === invoice.id) return;

  if (!purchase.isActive) {
    console.error(
      `Renewal invoice ${invoice.id} paid for inactive purchase ${purchase._id}; not extending. Check for a duplicate Stripe subscription.`,
    );
    return;
  }

  const now = new Date();
  const base = purchase.endDate && new Date(purchase.endDate) > now ? new Date(purchase.endDate) : now;
  const endDate = addBillingPeriod(base, purchase.billingCycle || "monthly");

  const updated = await PurchaseModel.findOneAndUpdate(
    { _id: purchase._id, lastInvoiceId: { $ne: invoice.id } },
    { $set: { endDate, renewalAttempts: 0, lastInvoiceId: invoice.id } },
    { new: true },
  );
  if (!updated) return;

  await syncUserIfCurrent(updated, { subscriptionStatus: "active", subscriptionEndDate: endDate });
  console.log(`Renewed purchase ${updated._id} until ${endDate.toISOString()}`);
};

const handleInvoicePaymentFailed = async (invoice: Stripe.Invoice) => {
  const stripeSubscriptionId = getInvoiceSubscriptionId(invoice);
  if (!stripeSubscriptionId) return;

  // Access is not extended, so it ends at the paid period's end date. Stripe
  // retries the charge and sends customer.subscription.deleted if it gives up.
  await PurchaseModel.updateMany(
    { stripeSubscriptionId, isActive: true },
    { $inc: { renewalAttempts: 1 } },
  );
};

const handleSubscriptionUpdated = async (subscription: Stripe.Subscription) => {
  await PurchaseModel.updateMany(
    { stripeSubscriptionId: subscription.id },
    {
      $set: {
        autoRenew: subscription.status !== "canceled" && !subscription.cancel_at_period_end,
      },
    },
  );
};

const handleSubscriptionDeleted = async (subscription: Stripe.Subscription) => {
  const reason = (subscription as any).cancellation_details?.reason;
  // Cancelled at period end: the paid time is used up, keep access until endDate.
  // Unpaid, disputed or cancelled immediately: remove access now.
  const removeNow =
    reason === "payment_failed" ||
    reason === "payment_disputed" ||
    !subscription.cancel_at_period_end;

  const now = new Date();
  const purchases = await PurchaseModel.find({ stripeSubscriptionId: subscription.id });

  for (const purchase of purchases) {
    const set: Record<string, unknown> = { autoRenew: false };
    if (!purchase.cancelledAt) set.cancelledAt = now;

    const endsAccess = purchase.isActive && removeNow;
    if (endsAccess) {
      set.isActive = false;
      if (purchase.endDate && new Date(purchase.endDate) > now) set.endDate = now;
    }

    await PurchaseModel.updateOne({ _id: purchase._id }, { $set: set });

    if (endsAccess) {
      await syncUserIfCurrent(purchase, { subscriptionStatus: "cancelled", subscriptionEndDate: now });
    }
  }
};

const processStripeEvent = async (event: Stripe.Event) => {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      await handlePaidCheckoutSession(event.data.object as Stripe.Checkout.Session);
      break;

    case "checkout.session.expired":
      await closePendingSession((event.data.object as Stripe.Checkout.Session).id, "expired");
      break;

    case "checkout.session.async_payment_failed":
      await closePendingSession((event.data.object as Stripe.Checkout.Session).id, "failed");
      break;

    case "invoice.paid":
    case "invoice.payment_succeeded":
      await handleInvoicePaid(event.data.object as Stripe.Invoice);
      break;

    case "invoice.payment_failed":
      await handleInvoicePaymentFailed(event.data.object as Stripe.Invoice);
      break;

    case "customer.subscription.updated":
      await handleSubscriptionUpdated(event.data.object as Stripe.Subscription);
      break;

    case "customer.subscription.deleted":
      await handleSubscriptionDeleted(event.data.object as Stripe.Subscription);
      break;

    default:
      console.log(`Ignored Stripe event type: ${event.type}`);
  }
};

export const handleStripeWebhook = async (req: Request, res: Response) => {
  if (!stripe || !STRIPE_WEBHOOK_SECRET) {
    console.error("Stripe webhook rejected: STRIPE_SECRET_KEY or STRIPE_WEBHOOK_SECRET is not set.");
    return res.status(500).send("Webhook is not configured");
  }

  const sig = req.headers["stripe-signature"];
  if (!sig || typeof sig !== "string") {
    return res.status(400).send("Missing stripe-signature header");
  }

  const rawBody = (req as any).rawBody;
  if (!Buffer.isBuffer(rawBody)) {
    return res.status(400).send("Webhook Error: expected a raw application/json body");
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, sig, STRIPE_WEBHOOK_SECRET);
  } catch (err: any) {
    console.error("Webhook signature verification failed:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    await processStripeEvent(event);
  } catch (err: any) {
    // 500 makes Stripe retry the delivery; handlers are idempotent.
    console.error(`Stripe webhook ${event.type} (${event.id}) failed:`, err);
    return res.status(500).send("Webhook handler failed");
  }

  return res.json({ received: true });
};

/**
 * Fallback for missed or failed webhooks: asks Stripe about pending checkouts
 * and applies paid ones / closes expired ones.
 */
export const reconcilePendingPurchases = async (filter: Record<string, unknown> = {}) => {
  if (!stripe) return 0;

  const pending = await PurchaseModel.find({
    ...filter,
    paymentStatus: "pending",
    stripeSessionId: { $exists: true, $ne: null },
    createdAt: { $gte: new Date(Date.now() - 3 * DAY_MS) },
  }).limit(100);

  let activated = 0;
  for (const purchase of pending) {
    try {
      const session = await stripe.checkout.sessions.retrieve(purchase.stripeSessionId as string);
      if (session.payment_status === "paid") {
        const result = await handlePaidCheckoutSession(session);
        if (result && !result.alreadyProcessed) activated += 1;
      } else if (session.status === "expired") {
        await closePendingSession(session.id, "expired");
      }
    } catch (error: any) {
      console.error(`Reconcile failed for purchase ${purchase._id}:`, error?.message);
    }
  }
  return activated;
};

export interface CheckoutSessionParams {
  userId: string;
  subscriptionId: string;
  subscriptionName: string;
  amount: number;
  purchaseId: string;
  billingCycle: BillingCycle;
  couponCode?: string;
  customerEmail?: string;
  customerId?: string;
}

export const createCheckoutSession = async (params: CheckoutSessionParams) => {
  const unitAmount = Math.max(0, Math.round(params.amount * 100));

  if (!stripe || !STRIPE_SECRET_KEY) {
    return {
      id: `cs_test_${params.purchaseId}`,
      url: null,
    } as unknown as Stripe.Checkout.Session;
  }

  const metadata = {
    userId: String(params.userId),
    subscriptionId: String(params.subscriptionId),
    subscriptionName: String(params.subscriptionName),
    purchaseId: String(params.purchaseId),
    billingCycle: params.billingCycle,
    couponCode: params.couponCode ? String(params.couponCode) : "",
  };
  const baseParams = buildCheckoutParams(params, unitAmount, metadata);
  const client = stripe;

  const create = (customer: { customer?: string; customer_email?: string }) =>
    client.checkout.sessions.create({
      ...baseParams,
      ...customer,
    });

  const customerEmail = params.customerEmail ? { customer_email: params.customerEmail } : {};

  if (params.customerId) {
    try {
      return await create({ customer: params.customerId });
    } catch (error: any) {
      // Saved customer was deleted in Stripe (or keys switched between test/live).
      if (error?.code !== "resource_missing") throw error;
      console.warn(`Stripe customer ${params.customerId} not found; using email instead.`);
    }
  }

  return create(customerEmail);
};

const buildCheckoutParams = (
  params: CheckoutSessionParams,
  unitAmount: number,
  metadata: Record<string, string>,
): Stripe.Checkout.SessionCreateParams => ({
    payment_method_types: ["card"],
    mode: "subscription",
    line_items: [
      {
        price_data: {
          currency: "usd",
          product_data: {
            name: `${params.subscriptionName} Plan${params.billingCycle === "yearly" ? " (Yearly)" : ""}`,
          },
          unit_amount: unitAmount,
          recurring: { interval: params.billingCycle === "yearly" ? "year" : "month" },
        },
        quantity: 1,
      },
    ],
    success_url: `${FRONTEND_URL}/subscription/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${FRONTEND_URL}/subscription/cancelled`,
    client_reference_id: String(params.userId),
    metadata,
    subscription_data: { metadata },
});
