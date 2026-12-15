import type { Request, Response } from "express";
import httpStatus from "http-status";

import type { AuthRequest } from "../../../middlewares/auth";
import catchAsync from "../../../utils/catchAsync";
import sendResponse from "../../../utils/sendResponse";
import * as service from "./support.service";
import {
  createTicketSchema,
  replyTicketSchema,
  updateSettingsSchema,
  updateTicketSchema,
} from "./support.validation";

const getInfo = catchAsync(async (_req: Request, res: Response) => {
  const { updatedAt, ...data } = await service.getSupportInfo();
  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Support info retrieved successfully.",
    data,
  });
});

const updateSettings = catchAsync(async (req: Request, res: Response) => {
  const payload = updateSettingsSchema.parse(req.body);
  const data = await service.updateSupportSettings(payload);
  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Support settings updated successfully.",
    data,
  });
});

const createTicket = catchAsync(async (req: AuthRequest, res: Response) => {
  const payload = createTicketSchema.parse(req.body);
  const data = await service.createTicket(payload, req.user || null, req.ip || "");
  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Your request has been received.",
    data,
  });
});

const listTickets = catchAsync(async (req: Request, res: Response) => {
  const { tickets, counts, pagination } = await service.listTickets(req.query as Record<string, string>);
  res.status(httpStatus.OK).json({
    success: true,
    statusCode: httpStatus.OK,
    message: "Support tickets retrieved successfully.",
    pagination,
    data: { tickets, counts },
  });
});

const getTicket = catchAsync(async (req: Request, res: Response) => {
  const data = await service.getTicket(req.params.id);
  sendResponse(res, { success: true, statusCode: httpStatus.OK, message: "Ticket retrieved successfully.", data });
});

const updateTicket = catchAsync(async (req: Request, res: Response) => {
  const payload = updateTicketSchema.parse(req.body);
  const data = await service.updateTicket(req.params.id, payload);
  sendResponse(res, { success: true, statusCode: httpStatus.OK, message: "Ticket updated successfully.", data });
});

const replyToTicket = catchAsync(async (req: AuthRequest, res: Response) => {
  const payload = replyTicketSchema.parse(req.body);
  const data = await service.replyToTicket(req.params.id, payload, req.user!);
  sendResponse(res, { success: true, statusCode: httpStatus.OK, message: "Reply sent to the user.", data });
});

export const supportController = {
  getInfo,
  updateSettings,
  createTicket,
  listTickets,
  getTicket,
  updateTicket,
  replyToTicket,
};
