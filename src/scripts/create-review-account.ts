/**
 * Creates (or refreshes) the App Store reviewer account: verified, no OTP, active VIP plan.
 *
 *   npm run review:account
 *   REVIEW_EMAIL=appreview@elitetradersignals.com REVIEW_PASSWORD='...' npm run review:account
 *
 * Without REVIEW_PASSWORD a strong password is generated and printed once in this
 * terminal. Send it to the app owner privately; it is not stored anywhere else.
 * Safe to run again: it resets the password and renews VIP for another year.
 */
import crypto from "crypto";
import mongoose from "mongoose";

import { DATABASE_URL } from "../config";
import { SubscriptionModel } from "../modules/basic_modules/subscription/subscription.model";
import { OTPModel, UserModel } from "../modules/basic_modules/user/user.model";
import { buildPlanSnapshot } from "../utils/planSnapshot";
import { activateNewPurchase } from "../utils/purchaseHelper";

const EMAIL = (process.env.REVIEW_EMAIL || "appreview@elitetradersignals.com").toLowerCase();
const PASSWORD = process.env.REVIEW_PASSWORD || `Rv-${crypto.randomBytes(9).toString("base64url")}`;
const PLAN = "VIP";
const DAYS = 365;

async function main() {
  await mongoose.connect(DATABASE_URL as string);

  const plan = await SubscriptionModel.findOne({ name: PLAN, isActive: { $ne: false } });
  if (!plan) throw new Error(`No active "${PLAN}" plan found. Create it in the dashboard first.`);

  let user = await UserModel.findOne({ email: EMAIL });
  if (user?.role === "admin") throw new Error(`${EMAIL} is an admin account; use another email.`);

  if (!user) {
    user = await UserModel.create({
      email: EMAIL,
      firstName: "App",
      lastName: "Review",
      password: PASSWORD, // hashed by the schema setter
      role: "user",
      isVerify: true,
      hasUsedFreeAccess: true,
    });
  } else {
    user.password = PASSWORD;
    user.isVerify = true;
    user.isDeleted = false;
    user.status = "active";
    await user.save();
  }
  await OTPModel.deleteMany({ email: EMAIL });

  const startDate = new Date();
  const endDate = new Date(startDate.getTime() + DAYS * 24 * 60 * 60 * 1000);
  const purchase = await activateNewPurchase(String(user._id), {
    subscriptionId: plan._id,
    subscriptionName: plan.name,
    planSnapshot: buildPlanSnapshot(plan, "yearly"),
    isFreeTrial: false,
    paymentStatus: "completed",
    isActive: true,
    amount: 0,
    autoRenew: false,
    startDate,
    endDate,
    billingCycle: "yearly",
  });

  await UserModel.updateOne(
    { _id: user._id },
    {
      subscriptionType: PLAN,
      subscriptionStatus: "active",
      subscriptionEndDate: endDate,
      currentSubscription: purchase._id,
    },
  );

  console.log("\nApp Review account ready (send privately to the app owner):");
  console.log(`  Email:    ${EMAIL}`);
  console.log(`  Password: ${PASSWORD}`);
  console.log(`  Plan:     ${PLAN}, active until ${endDate.toDateString()}\n`);
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error("Failed:", error.message);
  await mongoose.disconnect();
  process.exit(1);
});
