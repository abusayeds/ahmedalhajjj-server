import httpStatus from "http-status";
import { Types } from "mongoose";

import { Nodemailer_GMAIL, SUPPORT_EMAIL } from "../../../config";
import AppError from "../../../errors/AppError";
import paginationBuilder from "../../../utils/paginationBuilder";
import type { IUser } from "../user/user.interface";
import { sendTeamNotification, sendTicketReply, sendUserConfirmation } from "./support.email";
import { TICKET_STATUSES, type TSupportCategory, type TSupportFaq } from "./support.interface";
import { SupportCounterModel, SupportSettingsModel, SupportTicketModel } from "./support.model";

export const DEFAULT_CATEGORIES: TSupportCategory[] = [
  { id: "account", label: "Account & login" },
  { id: "subscription", label: "Subscription & billing" },
  { id: "signals", label: "Signals" },
  { id: "technical", label: "App problem" },
  { id: "other", label: "Something else" },
];
const DEFAULT_RESPONSE_TIME = "24 hours";

// First ticket is ET-10001.
const TICKET_NUMBER_START = 10000;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const RATE_LIMIT_MAX = 5;

export type TSupportInfo = {
  email: string;
  whatsapp: string;
  responseTime: string;
  categories: TSupportCategory[];
  faqs: TSupportFaq[];
  updatedAt: Date | null;
};

export const getSupportInfo = async (): Promise<TSupportInfo> => {
  const settings: any = await SupportSettingsModel.findOne({}).lean();
  return {
    email: settings?.email || SUPPORT_EMAIL,
    whatsapp: settings?.whatsapp || "",
    responseTime: settings?.responseTime || DEFAULT_RESPONSE_TIME,
    categories: settings?.categories?.length ? settings.categories : DEFAULT_CATEGORIES,
    faqs: settings?.faqs || [],
    updatedAt: settings?.updatedAt || null,
  };
};

export const updateSupportSettings = async (payload: Partial<Omit<TSupportInfo, "updatedAt">>) => {
  await SupportSettingsModel.updateOne({}, { $set: payload }, { upsert: true, runValidators: true });
  return getSupportInfo();
};

const nextTicketNumber = async () => {
  const counter = await SupportCounterModel.findOneAndUpdate(
    { _id: "supportTicket" },
    { $inc: { seq: 1 } },
    { new: true, upsert: true },
  );
  return `ET-${TICKET_NUMBER_START + counter.seq}`;
};

type CreateTicketInput = {
  name: string;
  email: string;
  category: string;
  subject: string;
  message: string;
  platform?: "ios" | "android";
  appVersion?: string;
};

export const createTicket = async (input: CreateTicketInput, user: IUser | null, ip: string) => {
  const email = input.email.toLowerCase();
  const since = new Date(Date.now() - RATE_LIMIT_WINDOW_MS);
  const [byIp, byEmail] = await Promise.all([
    ip ? SupportTicketModel.countDocuments({ ip, createdAt: { $gte: since } }) : 0,
    SupportTicketModel.countDocuments({ email, createdAt: { $gte: since } }),
  ]);
  if (byIp >= RATE_LIMIT_MAX || byEmail >= RATE_LIMIT_MAX) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      "Please wait a few minutes before sending another request.",
    );
  }

  const info = await getSupportInfo();
  const category = info.categories.find((c) => c.id === input.category);
  if (!category) {
    throw new AppError(httpStatus.BAD_REQUEST, "Please choose a valid topic.");
  }

  const ticket = await SupportTicketModel.create({
    ...input,
    email,
    ticketNumber: await nextTicketNumber(),
    user: user?._id || null,
    ip,
  });

  // Fire and forget: the user gets their ticket number even if mail is slow or down.
  const userInfo = user
    ? {
        id: String(user._id),
        plan: user.subscriptionType || "Free",
        subscriptionStatus: user.subscriptionStatus || "none",
      }
    : null;
  void sendTeamNotification(info.email || Nodemailer_GMAIL || "", ticket, category.label, userInfo);
  void sendUserConfirmation(ticket, info.responseTime, info.email);

  return {
    _id: ticket._id,
    ticketNumber: ticket.ticketNumber,
    status: ticket.status,
    createdAt: ticket.createdAt,
  };
};

type ListQuery = {
  status?: string;
  category?: string;
  search?: string;
  page?: string;
  limit?: string;
};

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const listTickets = async (query: ListQuery) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const filter: Record<string, unknown> = {};
  if (query.status && (TICKET_STATUSES as readonly string[]).includes(query.status)) {
    filter.status = query.status;
  }
  if (query.category) filter.category = query.category;
  if (query.search?.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [{ ticketNumber: rx }, { name: rx }, { email: rx }, { subject: rx }];
  }

  const [tickets, total, statusCounts] = await Promise.all([
    SupportTicketModel.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("user", "name firstName lastName email subscriptionType subscriptionStatus")
      .lean(),
    SupportTicketModel.countDocuments(filter),
    SupportTicketModel.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
  ]);

  const counts: Record<string, number> = Object.fromEntries(TICKET_STATUSES.map((s) => [s, 0]));
  for (const row of statusCounts) counts[row._id] = row.count;

  return {
    tickets,
    counts,
    pagination: { ...paginationBuilder({ totalData: total, currentPage: page, limit }), limit },
  };
};

const findTicketOr404 = async (id: string) => {
  if (!Types.ObjectId.isValid(id)) throw new AppError(httpStatus.NOT_FOUND, "Ticket not found.");
  const ticket = await SupportTicketModel.findById(id).populate(
    "user",
    "name firstName lastName email subscriptionType subscriptionStatus",
  );
  if (!ticket) throw new AppError(httpStatus.NOT_FOUND, "Ticket not found.");
  return ticket;
};

export const getTicket = (id: string) => findTicketOr404(id);

export const updateTicket = async (id: string, payload: { status?: string; adminNotes?: string }) => {
  const ticket = await findTicketOr404(id);
  if (payload.status !== undefined) ticket.status = payload.status;
  if (payload.adminNotes !== undefined) ticket.adminNotes = payload.adminNotes;
  await ticket.save();
  return ticket;
};

export const replyToTicket = async (
  id: string,
  payload: { message: string; status?: string },
  admin: IUser,
) => {
  const ticket = await findTicketOr404(id);
  const info = await getSupportInfo();
  try {
    await sendTicketReply(ticket, payload.message, info.email);
  } catch (error: any) {
    throw new AppError(httpStatus.BAD_GATEWAY, `The reply email could not be sent: ${error?.message}`);
  }
  ticket.replies.push({ message: payload.message, sentBy: admin._id, sentAt: new Date() });
  ticket.status = payload.status || (ticket.status === "open" ? "in_progress" : ticket.status);
  await ticket.save();
  return ticket;
};
