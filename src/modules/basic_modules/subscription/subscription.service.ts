import { SubscriptionModel, PurchaseModel, TrialConfigModel } from "./subscription.model";
import { ISubscription, IPurchase, ITrialConfig } from "./subscription.interface";
import { UserModel } from "../user/user.model";
import { validateAndApplyCoupon } from "../coupon/coupon.service";
import {
  computePaidPeriod,
  createCheckoutSession,
  reconcilePendingPurchases,
} from "../../payment/stripe.service";
import { buildPlanSnapshot } from "../../../utils/planSnapshot";
import { findActivePurchase, resolveUserAccess } from "../../../utils/subscriptionAccess";
import { BillingCycle, buildPlanPricing, resolvePlanPrice } from "../../../utils/stripeClient";
import {
  getPromoClaimedCount,
  getOrCreateTrialConfig,
  resolveVerificationOrderForUser,
  resolveWelcomeTrialForOrder,
  syncVerifiedUserCountIfNeeded,
} from "../../../utils/welcomeTrial";
import { activateNewPurchase } from "../../../utils/purchaseHelper";

// A paid plan can be bought again only in the last days before it ends (renewal).
const RENEWAL_WINDOW_DAYS = 7;
import AppError from "../../../errors/AppError";
import httpStatus from "http-status";

// Subscription Services
const withPricing = (doc: any) => {
  const plan = typeof doc?.toObject === "function" ? doc.toObject() : doc;
  return { ...plan, pricing: buildPlanPricing(plan) };
};

/**
 * Plans with a `pricing` object for monthly and yearly. With billingCycle, only
 * plans offered on that cycle are returned, each with `selectedPricing`.
 */
export const getAllSubscriptions = async (
  includeDisabled: boolean = false,
  billingCycle?: BillingCycle,
) => {
  const plans = await SubscriptionModel.find(includeDisabled ? {} : { isActive: { $ne: false } });
  const priced = plans.map(withPricing);
  if (!billingCycle) return priced;

  return priced
    .filter((plan: any) => plan.pricing[billingCycle].available)
    .map((plan: any) => ({ ...plan, selectedPricing: plan.pricing[billingCycle] }));
};

export const getSubscriptionById = async (id: string) => {
  const plan = await SubscriptionModel.findById(id);
  return plan ? withPricing(plan) : null;
};

export const createSubscriptionPlan = async (data: Partial<ISubscription>) => {
  const subscription = new SubscriptionModel(data);
  return await subscription.save();
};

export const updateSubscriptionPlan = async (
  id: string,
  data: Partial<ISubscription>
) => {
  return await SubscriptionModel.findByIdAndUpdate(id, data, { new: true });
};

export const deleteSubscriptionPlan = async (id: string) => {
  return await SubscriptionModel.findByIdAndDelete(id);
};

// Trial & Promo Configuration Services
export const getTrialConfig = async () => {
  let config = await getOrCreateTrialConfig();
  config = await syncVerifiedUserCountIfNeeded(config);

  const claimedCount = getPromoClaimedCount(config);

  const subscriptionStats = await getSubscriptionStats();

  return {
    ...config,
    claimedCount,
    verifiedUserCount: config.verifiedUserCount || 0,
    subscriptionStats,
  };
};

export const getSubscriptionStats = async () => {
  const baseFilter = {
    role: "user",
    isDeleted: false,
    status: { $ne: "blocked" },
    subscriptionStatus: { $in: ["active", "trial"] },
  };

  const [vip, forex, crypto, total] = await Promise.all([
    UserModel.countDocuments({ ...baseFilter, subscriptionType: "VIP" }),
    UserModel.countDocuments({ ...baseFilter, subscriptionType: "Forex" }),
    UserModel.countDocuments({ ...baseFilter, subscriptionType: "Crypto" }),
    UserModel.countDocuments({ role: "user", isDeleted: false }),
  ]);

  return { vip, forex, crypto, total };
};

export const updateTrialConfig = async (data: Partial<ITrialConfig>) => {
  let config = await TrialConfigModel.findOne({});
  if (!config) {
    config = new TrialConfigModel(data);
  } else {
    Object.assign(config, data);
  }
  return await config.save();
};

// Purchase Services
export const getUserPurchases = async (userId: string) => {
  return await PurchaseModel.find({ userId }).populate("subscriptionId");
};

/**
 * What plan the user is on right now: paid, free trial or promo. Uses the same
 * lookup as signal access, so the two always agree.
 */
export const getUserActiveSubscription = async (userId: string) => {
  try {
    await reconcilePendingPurchases({ userId });
  } catch (error: any) {
    console.error("Reconcile on current subscription failed:", error?.message);
  }

  const user = await UserModel.findById(userId);
  if (!user) return null;

  const purchase = await findActivePurchase(user);
  if (!purchase) return null;

  const [populated, access] = await Promise.all([
    PurchaseModel.findById(purchase._id).populate("subscriptionId"),
    resolveUserAccess(user),
  ]);
  if (!populated) return null;

  return {
    ...populated.toObject(),
    isFreeTrial: Boolean(populated.isFreeTrial),
    accessType: access.accessType,
    hasActiveAccess: access.hasActiveAccess,
  };
};

/**
 * Called by the app's checkout success page: applies the payment straight away
 * if the webhook has not arrived yet.
 */
export const verifyCheckoutSession = async (userId: string, sessionId: string) => {
  const purchase = await PurchaseModel.findOne({ userId, stripeSessionId: sessionId });
  if (!purchase) {
    throw new AppError(httpStatus.NOT_FOUND, "Checkout session not found for this account.");
  }

  if (purchase.paymentStatus === "pending") {
    await reconcilePendingPurchases({ _id: purchase._id });
  }

  const latest = await PurchaseModel.findById(purchase._id).select("paymentStatus");
  return {
    paymentStatus: latest?.paymentStatus || purchase.paymentStatus,
    subscription: await getUserActiveSubscription(userId),
  };
};

export const createPurchase = async (purchaseData: Partial<IPurchase>) => {
  if (purchaseData.userId) {
    return activateNewPurchase(String(purchaseData.userId), purchaseData);
  }

  const purchase = new PurchaseModel(purchaseData);
  return await purchase.save();
};

export const updatePurchaseStatus = async (
  purchaseId: string,
  status: "pending" | "completed" | "failed" | "cancelled"
) => {
  return await PurchaseModel.findByIdAndUpdate(
    purchaseId,
    { paymentStatus: status },
    { new: true }
  );
};

export const cancelPurchase = async (purchaseId: string) => {
  return await PurchaseModel.findByIdAndUpdate(
    purchaseId,
    { isActive: false, cancelledAt: new Date() },
    { new: true }
  );
};

export const getUserTrialStatus = async (userId: string) => {
  const eligibility = await getFreeTrialEligibility(userId);
  const purchase = await PurchaseModel.findOne({
    userId,
    isFreeTrial: true,
    paymentStatus: "completed",
  }).sort({ createdAt: -1 });

  if (!purchase) {
    return {
      hasUsedFreeTrial: eligibility.hasUsedFreeTrial,
      canStartFreeTrial: eligibility.canStart,
      reason: eligibility.reason,
    };
  }

  const now = new Date();
  const trialEnded = purchase.freeTrialEndDate && purchase.freeTrialEndDate < now;

  return {
    hasUsedFreeTrial: true,
    isTrialActive: !trialEnded,
    trialEndDate: purchase.freeTrialEndDate,
    canStartFreeTrial: eligibility.canStart,
    reason: eligibility.reason,
  };
};

export const getFreeTrialEligibility = async (userId: string) => {
  const user = await UserModel.findById(userId);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found.");
  }

  const configDoc = await TrialConfigModel.findOne({});
  const config = configDoc || {
    promoOn: true,
    promoLimit: 100,
    promoDuration: "1 Month (30 Days)",
    trialOn: true,
    trialDuration: "2 Days",
  };

  const trialPurchase = await PurchaseModel.findOne({
    userId,
    isFreeTrial: true,
    paymentStatus: "completed",
  });

  const hasUsedFreeTrial = Boolean(trialPurchase);

  const activePaidPurchase = await PurchaseModel.findOne({
    userId,
    isFreeTrial: false,
    paymentStatus: "completed",
    isActive: true,
    endDate: { $gte: new Date() },
  });

  const hasActivePaidSubscription =
    Boolean(activePaidPurchase) ||
    (user.subscriptionStatus === "active" &&
      Boolean(user.subscriptionEndDate) &&
      new Date(user.subscriptionEndDate) >= new Date());

  const hasActiveTrial =
    user.subscriptionStatus === "trial" &&
    Boolean(user.subscriptionEndDate) &&
    new Date(user.subscriptionEndDate) >= new Date();

  if (hasUsedFreeTrial || hasActiveTrial || user.hasUsedFreeAccess) {
    return {
      canStart: false,
      reason: "You have already used your free trial on this account.",
      hasUsedFreeTrial: true,
      hasActivePaidSubscription,
      hasUsedFreeAccess: user.hasUsedFreeAccess,
    };
  }

  if (hasActivePaidSubscription) {
    return {
      canStart: false,
      reason:
        "You already have an active paid subscription. Free trial is available only before your first paid plan or after it expires.",
      hasUsedFreeTrial: false,
      hasActivePaidSubscription: true,
      hasUsedFreeAccess: user.hasUsedFreeAccess,
    };
  }

  const verificationOrder = await resolveVerificationOrderForUser(userId);
  const isPromoEligible =
    config.promoOn && verificationOrder > 0 && verificationOrder <= (config.promoLimit || 100);

  if (!isPromoEligible && !config.trialOn) {
    return {
      canStart: false,
      reason: "Free trial is currently unavailable.",
      hasUsedFreeTrial: false,
      hasActivePaidSubscription: false,
      hasUsedFreeAccess: user.hasUsedFreeAccess,
    };
  }

  return {
    canStart: true,
    reason: null,
    hasUsedFreeTrial: false,
    hasActivePaidSubscription: false,
    hasUsedFreeAccess: user.hasUsedFreeAccess,
    verificationOrder,
    isPromoEligible,
    trialOn: config.trialOn,
  };
};

const calculateDiscountedAmount = (price: number, coupon: any) => {
  if (!coupon) return price;

  if (coupon.discountType === "fixed") {
    return Math.max(0, price - Number(coupon.discount));
  }

  return Math.max(0, price * (1 - Number(coupon.discount) / 100));
};

const resolveTrialAccess = async (userId: string, verificationOrder?: number) => {
  const user = await UserModel.findById(userId).select("isVerify");
  if (!user?.isVerify) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Please verify your email before starting a free trial.",
    );
  }

  const eligibility = await getFreeTrialEligibility(userId);

  if (!eligibility.canStart) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      eligibility.reason || "Free trial is not available for this account.",
    );
  }

  const order =
    verificationOrder || (await resolveVerificationOrderForUser(userId));

  if (!order) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Verification order not found. Please verify your email first.",
    );
  }

  const trialAccess = await resolveWelcomeTrialForOrder(order);

  if (!trialAccess) {
    throw new AppError(httpStatus.BAD_REQUEST, "Free trial is currently unavailable.");
  }

  return trialAccess;
};

const activateFreeTrialPurchase = async (
  userId: string,
  subscription: ISubscription,
  billingCycle: "monthly" | "yearly" = "monthly",
  verificationOrder?: number,
) => {
  const trialAccess = await resolveTrialAccess(userId, verificationOrder);
  const trialEndDate = new Date();
  trialEndDate.setDate(trialEndDate.getDate() + trialAccess.days);

  const purchase = await activateNewPurchase(userId, {
    subscriptionId: subscription._id,
    subscriptionName: subscription.name,
    planSnapshot: buildPlanSnapshot(subscription, billingCycle),
    isFreeTrial: true,
    paymentStatus: "completed",
    isActive: true,
    amount: 0,
    startDate: new Date(),
    endDate: trialEndDate,
    freeTrialEndDate: trialEndDate,
    billingCycle,
    verificationOrder: trialAccess.verificationOrder,
  });

  await UserModel.findByIdAndUpdate(userId, {
    subscriptionType: subscription.name,
    subscriptionStatus: "trial",
    subscriptionEndDate: trialEndDate,
    freeTrialEndDate: trialEndDate,
    hasUsedFreeAccess: true,
    promoAccessUsed: trialAccess.isPromo,
    currentSubscription: purchase._id,
  });

  return { purchase, trialAccess, trialEndDate };
};

export const autoActivateWelcomeTrial = async (
  userId: string,
  verificationOrder?: number,
) => {
  const user = await UserModel.findById(userId);
  if (!user || user.role !== "user" || user.isDeleted) {
    return null;
  }

  const eligibility = await getFreeTrialEligibility(userId);
  if (!eligibility.canStart) {
    return null;
  }

  const subscription =
    (await SubscriptionModel.findOne({ name: "VIP", isActive: { $ne: false } })) ||
    (await SubscriptionModel.findOne({ isActive: { $ne: false } }).sort({ createdAt: 1 }));

  if (!subscription) {
    return null;
  }

  const { purchase, trialAccess } = await activateFreeTrialPurchase(
    userId,
    subscription,
    "monthly",
    verificationOrder,
  );

  return {
    purchase,
    accessType: trialAccess.accessLabel,
    trialDays: trialAccess.days,
    verificationOrder: trialAccess.verificationOrder,
    planName: subscription.name,
  };
};

export const initiateSubscriptionPurchase = async (
  userId: string,
  subscriptionId: string,
  options: {
    isFreeTrial?: boolean;
    couponCode?: string;
    billingCycle?: "monthly" | "yearly";
  } = {},
) => {
  const normalizedUserId = String(userId);
  const normalizedSubscriptionId = String(subscriptionId);

  const subscription = await SubscriptionModel.findById(normalizedSubscriptionId);
  if (!subscription || subscription.isActive === false) {
    throw new AppError(httpStatus.NOT_FOUND, "Subscription plan not found or inactive.");
  }

  let coupon = null;
  if (options.couponCode) {
    try {
      coupon = await validateAndApplyCoupon(options.couponCode);
      if (
        coupon.applicablePlans &&
        coupon.applicablePlans.length > 0 &&
        !coupon.applicablePlans.includes(subscription.name)
      ) {
        throw new AppError(
          httpStatus.BAD_REQUEST,
          `Coupon is not applicable to ${subscription.name} plan.`,
        );
      }
    } catch (error: any) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        error.message || "Invalid coupon code.",
      );
    }
  }

  const subscriptionName = subscription.name;
  const billingCycle = options.billingCycle || "monthly";

  if (billingCycle !== "monthly" && billingCycle !== "yearly") {
    throw new AppError(httpStatus.BAD_REQUEST, 'billingCycle must be "monthly" or "yearly".');
  }

  if (options.isFreeTrial) {
    const { purchase, trialAccess } = await activateFreeTrialPurchase(
      normalizedUserId,
      subscription,
      billingCycle,
    );

    return {
      purchase,
      checkoutUrl: null,
      sessionId: null,
      finalAmount: 0,
      couponApplied: null,
      paymentRequired: false,
      accessType: trialAccess.accessLabel,
      trialDays: trialAccess.days,
      verificationOrder: trialAccess.verificationOrder,
      nextStep: trialAccess.isPromo
        ? `1-month free access activated for user #${trialAccess.verificationOrder}.`
        : `2-day free trial activated for user #${trialAccess.verificationOrder}.`,
    };
  }

  const planPrice = resolvePlanPrice(subscription, billingCycle);
  if (planPrice === null) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      billingCycle === "yearly"
        ? "Yearly billing is not available for this subscription plan."
        : "This subscription plan has no price set.",
    );
  }

  // Same paid plan still running: only allowed as a renewal near its end date.
  const now = new Date();
  const activeSamePlan = await PurchaseModel.findOne({
    userId: normalizedUserId,
    isActive: true,
    paymentStatus: "completed",
    isFreeTrial: false,
    subscriptionName,
    endDate: { $gt: now },
  }).sort({ endDate: -1 });

  if (activeSamePlan) {
    const renewFrom = new Date(
      new Date(activeSamePlan.endDate).getTime() - RENEWAL_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );
    if (now < renewFrom) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `You already have an active ${subscriptionName} plan until ${new Date(activeSamePlan.endDate).toDateString()}. You can renew it from ${renewFrom.toDateString()}.`,
      );
    }
  }

  const finalAmount = calculateDiscountedAmount(planPrice, coupon);

  if (finalAmount === 0) {
    const { startDate, endDate } = await computePaidPeriod(
      normalizedUserId,
      subscriptionName,
      billingCycle,
    );

    const purchase = await activateNewPurchase(normalizedUserId, {
      subscriptionId: normalizedSubscriptionId,
      subscriptionName,
      planSnapshot: buildPlanSnapshot(subscription, billingCycle),
      isFreeTrial: false,
      paymentStatus: "completed",
      isActive: true,
      amount: 0,
      startDate,
      endDate,
      billingCycle,
    });

    await UserModel.findByIdAndUpdate(normalizedUserId, {
      subscriptionType: subscriptionName,
      subscriptionStatus: "active",
      subscriptionEndDate: endDate,
      currentSubscription: purchase._id,
    });

    if (coupon && options.couponCode) {
      coupon.used = (coupon.used || 0) + 1;
      if (coupon.used >= coupon.limit) {
        coupon.status = "Exhausted";
      }
      await coupon.save();
    }

    return {
      purchase,
      checkoutUrl: null,
      sessionId: null,
      finalAmount,
      couponApplied: coupon?.code || null,
      paymentRequired: false,
      nextStep: "Subscription activated immediately (100% coupon discount).",
    };
  }

  // A checkout gets its own pending purchase. The user's current plan is left
  // untouched until the Stripe webhook confirms the payment, so an abandoned
  // checkout never removes access.
  const purchase = await PurchaseModel.create({
    userId: normalizedUserId,
    subscriptionId: normalizedSubscriptionId,
    subscriptionName,
    planSnapshot: buildPlanSnapshot(subscription, billingCycle),
    isFreeTrial: false,
    paymentStatus: "pending",
    isActive: false,
    autoRenew: true,
    renewalAttempts: 0,
    amount: finalAmount,
    startDate: now,
    endDate: now, // set to the real period when the payment is confirmed
    billingCycle,
  });

  const [user, previousCustomer] = await Promise.all([
    UserModel.findById(normalizedUserId).select("email"),
    PurchaseModel.findOne({
      userId: normalizedUserId,
      stripeCustomerId: { $exists: true, $ne: null },
    })
      .sort({ createdAt: -1 })
      .select("stripeCustomerId"),
  ]);

  let session;
  try {
    session = await createCheckoutSession({
      userId: normalizedUserId,
      subscriptionId: normalizedSubscriptionId,
      subscriptionName,
      amount: finalAmount,
      purchaseId: String(purchase._id),
      billingCycle,
      couponCode: options.couponCode,
      customerId: previousCustomer?.stripeCustomerId || undefined,
      customerEmail: user?.email || undefined,
    });
  } catch (error) {
    await PurchaseModel.updateOne({ _id: purchase._id }, { $set: { paymentStatus: "failed" } });
    throw error;
  }

  purchase.stripeSessionId = session.id;
  await purchase.save();

  return {
    purchase,
    checkoutUrl: session.url,
    sessionId: session.id,
    finalAmount,
    couponApplied: coupon?.code || null,
    paymentRequired: true,
    nextStep:
      "Complete payment on Stripe checkout URL, then Stripe webhook will activate the subscription.",
  };
};
