import { PurchaseModel } from "../modules/basic_modules/subscription/subscription.model";
import { IPurchase } from "../modules/basic_modules/subscription/subscription.interface";
import { stripe } from "./stripeClient";

/**
 * Ends every other active purchase of the user. Purchases still running are cut
 * off at `now`, so history and dashboard counts show when the old plan ended.
 */
export const deactivateOtherPurchases = async (
  userId: string,
  keepPurchaseId: string,
  now: Date = new Date(),
) => {
  const base = { userId, _id: { $ne: keepPurchaseId }, isActive: true };
  await PurchaseModel.updateMany(
    { ...base, endDate: { $gt: now } },
    { $set: { isActive: false, endDate: now } },
  );
  await PurchaseModel.updateMany(base, { $set: { isActive: false } });
};

/**
 * Cancels the user's other Stripe subscriptions so they are never billed for
 * two plans at once (plan switch, renewal through a new checkout, admin change).
 */
export const cancelOtherStripeSubscriptions = async (
  userId: string,
  keepStripeSubscriptionId?: string | null,
) => {
  if (!stripe) return;

  const exclude: (string | null)[] = [null, ""];
  if (keepStripeSubscriptionId) exclude.push(keepStripeSubscriptionId);

  const ids: string[] = await PurchaseModel.distinct("stripeSubscriptionId", {
    userId,
    stripeSubscriptionId: { $exists: true, $nin: exclude },
    autoRenew: { $ne: false },
  });

  for (const id of ids) {
    try {
      const existing = await stripe.subscriptions.retrieve(id);
      if (existing.status !== "canceled") {
        await stripe.subscriptions.cancel(id);
        console.log(`Cancelled old Stripe subscription ${id} for user ${userId}`);
      }
    } catch (error: any) {
      if (error?.code !== "resource_missing") {
        console.error(`Failed to cancel Stripe subscription ${id}:`, error?.message);
        continue;
      }
    }
    await PurchaseModel.updateMany({ stripeSubscriptionId: id }, { $set: { autoRenew: false } });
  }
};

/**
 * Records a purchase that is active right away (free trial, 100% coupon, admin
 * assignment) as a new document, and ends the user's other purchases.
 * Never overwrites an existing purchase, so payment history is kept.
 */
export const activateNewPurchase = async (
  userId: string,
  data: Partial<IPurchase>,
): Promise<IPurchase> => {
  const created = await PurchaseModel.create({
    autoRenew: true,
    renewalAttempts: 0,
    ...data,
    userId,
  });

  await deactivateOtherPurchases(userId, String(created._id));
  try {
    await cancelOtherStripeSubscriptions(userId, data.stripeSubscriptionId);
  } catch (error: any) {
    console.error("Failed to cancel old Stripe subscriptions:", error?.message);
  }

  return created;
};
