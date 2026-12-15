import type { Document, Types } from "mongoose";

export const TICKET_STATUSES = ["open", "in_progress", "resolved", "closed"] as const;
export type TTicketStatus = (typeof TICKET_STATUSES)[number];

export type TSupportCategory = { id: string; label: string };
export type TSupportFaq = { question: string; answer: string };

export type TSupportSettings = {
  email?: string;
  whatsapp?: string;
  responseTime?: string;
  categories: TSupportCategory[];
  faqs: TSupportFaq[];
} & Document;

export type TTicketReply = {
  message: string;
  sentBy?: Types.ObjectId;
  sentAt: Date;
};

export type TSupportTicket = {
  ticketNumber: string;
  user?: Types.ObjectId | null;
  name: string;
  email: string;
  category: string;
  subject: string;
  message: string;
  platform?: "ios" | "android";
  appVersion?: string;
  status: TTicketStatus;
  adminNotes?: string;
  replies: TTicketReply[];
  ip?: string;
  createdAt: Date;
  updatedAt: Date;
} & Document;
