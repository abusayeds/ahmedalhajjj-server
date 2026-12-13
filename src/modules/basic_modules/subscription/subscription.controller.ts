import { Request, Response } from "express";
import catchAsync from "../../../utils/catchAsync";
import sendResponse from "../../../utils/sendResponse";
import { AuthRequest } from "../../../middlewares/auth";
import {
  getAllSubscriptions,
  getSubscriptionById,
  createSubscriptionPlan,
  updateSubscriptionPlan,
  deleteSubscriptionPlan,
  getTrialConfig,
  updateTrialConfig,
  getUserPurchases,
  getUserActiveSubscription,
  getUserTrialStatus,
  initiateSubscriptionPurchase,
  getFreeTrialEligibility,
  verifyCheckoutSession,
} from "./subscription.service";

export const getSubscriptions = catchAsync(async (req: Request, res: Response) => {
  const isAdmin = (req as any).user?.role === "admin";
  const includeDisabled = req.query.includeDisabled === "true" || isAdmin;
  const billingCycle = req.query.billingCycle as string | undefined;

  if (billingCycle && billingCycle !== "monthly" && billingCycle !== "yearly") {
    return sendResponse(res, {
      statusCode: 400,
      success: false,
      message: 'billingCycle must be "monthly" or "yearly"',
      data: null,
    });
  }

  const subscriptions = await getAllSubscriptions(includeDisabled, billingCycle as any);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Subscriptions retrieved successfully",
    data: subscriptions,
  });
});

export const getSubscriptionDetail = catchAsync(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const subscription = await getSubscriptionById(id);

    if (!subscription) {
      return sendResponse(res, {
        statusCode: 404,
        success: false,
        message: "Subscription not found",
        data: null,
      });
    }

    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Subscription retrieved successfully",
      data: subscription,
    });
  }
);

export const createSubscription = catchAsync(
  async (req: Request, res: Response) => {
    const subscription = await createSubscriptionPlan(req.body);
    sendResponse(res, {
      statusCode: 201,
      success: true,
      message: "Subscription plan created successfully",
      data: subscription,
    });
  }
);

export const updateSubscription = catchAsync(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const subscription = await updateSubscriptionPlan(id, req.body);

    if (!subscription) {
      return sendResponse(res, {
        statusCode: 404,
        success: false,
        message: "Subscription plan not found",
        data: null,
      });
    }

    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Subscription plan updated successfully",
      data: subscription,
    });
  }
);

export const deleteSubscription = catchAsync(
  async (req: Request, res: Response) => {
    const { id } = req.params;
    const subscription = await deleteSubscriptionPlan(id);

    if (!subscription) {
      return sendResponse(res, {
        statusCode: 404,
        success: false,
        message: "Subscription plan not found",
        data: null,
      });
    }

    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Subscription plan deleted successfully",
      data: subscription,
    });
  }
);

export const getTrialConfigHandler = catchAsync(
  async (req: Request, res: Response) => {
    const config = await getTrialConfig();
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Trial and Promo configuration retrieved successfully",
      data: config,
    });
  }
);

export const updateTrialConfigHandler = catchAsync(
  async (req: Request, res: Response) => {
    const config = await updateTrialConfig(req.body);
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Trial and Promo configuration updated successfully",
      data: config,
    });
  }
);

export const getUserSubscriptions = catchAsync(
  async (req: AuthRequest, res: Response) => {
    const userId = String(req.user?._id || "");

    if (!userId) {
      return sendResponse(res, {
        statusCode: 401,
        success: false,
        message: "Unauthorized",
        data: null,
      });
    }

    const purchases = await getUserPurchases(userId);
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "User subscriptions retrieved",
      data: purchases,
    });
  }
);

export const getCurrentSubscription = catchAsync(
  async (req: AuthRequest, res: Response) => {
    const userId = String(req.user?._id || "");

    if (!userId) {
      return sendResponse(res, {
        statusCode: 401,
        success: false,
        message: "Unauthorized",
        data: null,
      });
    }

    const subscription = await getUserActiveSubscription(userId);
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: subscription
        ? "Active subscription found"
        : "No active subscription",
      data: subscription,
    });
  }
);

export const getTrialStatus = catchAsync(async (req: AuthRequest, res: Response) => {
  const userId = req.user?._id as string;

  if (!userId) {
    return sendResponse(res, {
      statusCode: 401,
      success: false,
      message: "Unauthorized",
      data: null,
    });
  }

  const trialStatus = await getUserTrialStatus(userId);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Trial status retrieved",
    data: trialStatus,
  });
});

export const initiatePurchase = catchAsync(
  async (req: AuthRequest, res: Response) => {
    const userId = String(req.user?._id || "");
    const { subscriptionId, isFreeTrial, couponCode, billingCycle } = req.body;

    if (!userId) {
      return sendResponse(res, {
        statusCode: 401,
        success: false,
        message: "Unauthorized",
        data: null,
      });
    }

    if (!subscriptionId) {
      return sendResponse(res, {
        statusCode: 400,
        success: false,
        message: "Subscription ID is required",
        data: null,
      });
    }

    if (isFreeTrial) {
      const eligibility = await getFreeTrialEligibility(userId);
      if (!eligibility.canStart) {
        return sendResponse(res, {
          statusCode: 400,
          success: false,
          message: eligibility.reason || "Free trial is not available for this account.",
          data: eligibility,
        });
      }
    }

    const result = await initiateSubscriptionPurchase(userId, subscriptionId, {
      isFreeTrial: Boolean(isFreeTrial),
      couponCode,
      billingCycle,
    });

    sendResponse(res, {
      statusCode: 201,
      success: true,
      message: result.paymentRequired
        ? "Purchase initiated. Complete Stripe payment, then webhook will activate subscription."
        : "Subscription activated successfully.",
      data: result,
    });
  }
);

export const verifyCheckout = catchAsync(async (req: AuthRequest, res: Response) => {
  const userId = String(req.user?._id || "");
  const sessionId = String(req.params.sessionId || req.query.session_id || "");

  if (!sessionId) {
    return sendResponse(res, {
      statusCode: 400,
      success: false,
      message: "sessionId is required",
      data: null,
    });
  }

  const result = await verifyCheckoutSession(userId, sessionId);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message:
      result.paymentStatus === "completed"
        ? "Payment confirmed. Subscription is active."
        : `Payment status: ${result.paymentStatus}`,
    data: result,
  });
});
