import { Router } from "express";
import {
  getCoupons,
  getCouponDetail,
  createCoupon,
  updateCoupon,
  deleteCoupon,
  validateCoupon,
} from "./coupon.controller";
import { authMiddleware } from "../../../middlewares/auth";
import { role } from "../../../utils/role";

const router = Router();

// Admin only: anyone who can create or list coupons could give themselves free plans.
const admin = authMiddleware(role.admin);

router.get("/", admin, getCoupons);
router.get("/:id", admin, getCouponDetail);
router.post("/create", admin, createCoupon);
router.post("/validate", validateCoupon);
router.patch("/:id", admin, updateCoupon);
router.delete("/:id", admin, deleteCoupon);

export const couponRoutes = router;
