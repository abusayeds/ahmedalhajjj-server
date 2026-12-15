import bcrypt from "bcrypt";
import crypto from "crypto";
import fs from "fs/promises";
import httpStatus from "http-status";
import path from "path";

import AppError from "../../../errors/AppError";
import { logger } from "../../../logger/logger";
import { cancelOtherStripeSubscriptions } from "../../../utils/purchaseHelper";
import { NotificationReadModel } from "../notification/notificationRead.model";
import { PostModel } from "../post/post.model";
import { PostCommentLikeModel, PostCommentModel, PostLikeModel } from "../post/postComment.model";
import { SignalAlertModel, SignalFavoriteModel } from "../signal/signalUser.model";
import { PurchaseModel } from "../subscription/subscription.model";
import { SupportTicketModel } from "../support/support.model";
import { OTPModel, UserModel } from "./user.model";

/** Removes an uploaded profile photo, only if it lives inside the project folder. */
const removeProfilePhoto = async (filePath?: string) => {
  if (!filePath) return;
  const resolved = path.resolve(process.cwd(), filePath);
  if (!resolved.startsWith(process.cwd() + path.sep)) return;
  await fs.unlink(resolved).catch(() => undefined);
};

/**
 * Permanently deletes a user's account at their own request (App Store guideline 5.1.1(v)).
 *
 * - Cancels every Stripe subscription immediately, so the user is never billed again.
 * - Deletes their comments, likes, favourites, alerts, notification state, OTPs and support tickets.
 * - Anonymises the user document: all personal data is removed and the email is freed, so the
 *   same address can register again. The anonymised document is kept only so purchase
 *   records (needed for accounting and Stripe reconciliation) do not point at nothing.
 */
export const deleteOwnAccount = async (userId: string, password: string) => {
  const user = await UserModel.findById(userId).select("+password");
  if (!user || user.isDeleted) {
    throw new AppError(httpStatus.NOT_FOUND, "Account not found.");
  }
  if (user.role === "admin") {
    throw new AppError(httpStatus.FORBIDDEN, "Admin accounts cannot be deleted from the app.");
  }
  if (!password || !(await bcrypt.compare(password, user.password as string))) {
    throw new AppError(httpStatus.BAD_REQUEST, "Incorrect password.");
  }

  // 1. Stop billing first: if Stripe fails, nothing has been deleted yet and the user can retry.
  let stillBilling = 0;
  try {
    await cancelOtherStripeSubscriptions(userId, null);
    // The helper logs and skips subscriptions it could not cancel; those keep autoRenew.
    stillBilling = await PurchaseModel.countDocuments({
      userId,
      stripeSubscriptionId: { $exists: true, $nin: [null, ""] },
      autoRenew: { $ne: false },
    });
  } catch (error: any) {
    logger.error(`Account deletion: Stripe cancel failed for ${userId}: ${error?.message}`);
    stillBilling = 1;
  }
  if (stillBilling > 0) {
    throw new AppError(
      httpStatus.BAD_GATEWAY,
      "We couldn't cancel your subscription right now. Please try again in a few minutes.",
    );
  }
  await PurchaseModel.updateMany({ userId, isActive: true }, { $set: { isActive: false, autoRenew: false } });

  // 2. Likes the user gave: remove them and keep the cached counters right.
  const postLikes = await PostLikeModel.find({ userId }).select("postId").lean();
  for (const like of postLikes as any[]) {
    await PostModel.updateOne({ _id: like.postId, likes: { $gt: 0 } }, { $inc: { likes: -1 } });
  }
  await PostLikeModel.deleteMany({ userId });

  const commentLikes = await PostCommentLikeModel.find({ userId }).select("commentId").lean();
  for (const like of commentLikes as any[]) {
    await PostCommentModel.updateOne({ _id: like.commentId, likes: { $gt: 0 } }, { $inc: { likes: -1 } });
  }
  await PostCommentLikeModel.deleteMany({ userId });

  // 3. Comments the user wrote, and the likes others gave those comments.
  const comments = await PostCommentModel.find({ userId }).select("_id postId").lean();
  if (comments.length) {
    const perPost = new Map<string, number>();
    for (const c of comments as any[]) perPost.set(String(c.postId), (perPost.get(String(c.postId)) || 0) + 1);
    await PostCommentLikeModel.deleteMany({ commentId: { $in: comments.map((c: any) => c._id) } });
    await PostCommentModel.deleteMany({ userId });
    for (const [postId, count] of perPost) {
      await PostModel.updateOne({ _id: postId }, [
        { $set: { commentsCount: { $max: [0, { $subtract: ["$commentsCount", count] }] } } },
      ]);
    }
  }

  // 4. Everything else tied to the user.
  await Promise.all([
    SignalFavoriteModel.deleteMany({ userId }),
    SignalAlertModel.deleteMany({ userId }),
    NotificationReadModel.deleteMany({ userId }),
    OTPModel.deleteMany({ email: user.email }),
    SupportTicketModel.deleteMany({ $or: [{ user: userId }, { email: String(user.email).toLowerCase() }] }),
  ]);

  await removeProfilePhoto(user.image?.path);

  // 5. Anonymise the account. The random password means it can never be logged into again.
  await UserModel.updateOne(
    { _id: userId },
    {
      $set: {
        email: `deleted-${userId}@deleted.invalid`,
        password: crypto.randomBytes(32).toString("hex"),
        isDeleted: true,
        status: "blocked",
        currentSubscription: null,
        subscriptionType: null,
        subscriptionStatus: "cancelled",
        subscriptionEndDate: new Date(),
      },
      $unset: { firstName: "", lastName: "", name: "", phone: "", address: "", image: "" },
    },
  );

  logger.info(`Account ${userId} deleted at the user's request.`);
};
