import express from "express";

import { managementController } from "./management.controller";
import { authMiddleware } from "../../../middlewares/auth";
import { role } from "../../../utils/role";

const router = express.Router();
router.post("/create", authMiddleware(role.admin), managementController.createManagement);
router.get("/:type", managementController.getManagement);
export const managementRoutes = router;
