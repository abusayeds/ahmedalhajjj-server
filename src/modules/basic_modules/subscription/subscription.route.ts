import { Router } from "express";
import {
  getSubscriptions,
  getSubscriptionDetail,
  createSubscription,
  updateSubscription,
  deleteSubscription,
  getTrialConfigHandler,
  updateTrialConfigHandler,
  getUserSubscriptions,
  getCurrentSubscription,
  getTrialStatus,
  initiatePurchase,
  verifyCheckout,
} from "./subscription.controller";
import { authMiddleware } from "../../../middlewares/auth";
import { role } from "../../../utils/role";

const router = Router();

// Public routes
router.get("/", getSubscriptions);
router.get("/trial-config", getTrialConfigHandler);
router.get("/:id", getSubscriptionDetail);

// Admin / Management routes
router.post("/create", authMiddleware(role.admin), createSubscription);
router.patch("/trial-config", authMiddleware(role.admin), updateTrialConfigHandler);
router.post("/trial-config", authMiddleware(role.admin), updateTrialConfigHandler);
router.patch("/:id", authMiddleware(role.admin), updateSubscription);
router.delete("/:id", authMiddleware(role.admin), deleteSubscription);

// Protected user routes
router.get("/user/purchases", authMiddleware(), getUserSubscriptions);
router.get("/user/current", authMiddleware(), getCurrentSubscription);
router.get("/user/trial-status", authMiddleware(), getTrialStatus);
router.post("/purchase/initiate", authMiddleware(), initiatePurchase);
router.get("/purchase/verify/:sessionId", authMiddleware(), verifyCheckout);

export const subscriptionRoutes = router;
