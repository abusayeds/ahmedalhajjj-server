import express from "express";

import { authMiddleware } from "../../../middlewares/auth";
import { optionalAuth } from "../../../middlewares/optionalAuth";
import { role } from "../../../utils/role";
import { supportController } from "./support.controller";

const router = express.Router();

// Public (the app opens Help & Support before sign-up too)
router.get("/info", supportController.getInfo);
router.post("/tickets", optionalAuth, supportController.createTicket);

// Admin dashboard
router.put("/settings", authMiddleware(role.admin), supportController.updateSettings);
router.get("/tickets", authMiddleware(role.admin), supportController.listTickets);
router.get("/tickets/:id", authMiddleware(role.admin), supportController.getTicket);
router.patch("/tickets/:id", authMiddleware(role.admin), supportController.updateTicket);
router.post("/tickets/:id/reply", authMiddleware(role.admin), supportController.replyToTicket);

export const supportRoutes = router;
