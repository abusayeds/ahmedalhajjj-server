import mongoose, { Schema } from "mongoose";

import { TICKET_STATUSES, type TSupportSettings, type TSupportTicket } from "./support.interface";

const supportSettingsSchema = new Schema<TSupportSettings>(
  {
    email: { type: String, trim: true, default: "" },
    whatsapp: { type: String, trim: true, default: "" },
    responseTime: { type: String, trim: true, default: "" },
    categories: {
      type: [{ _id: false, id: { type: String, required: true }, label: { type: String, required: true } }],
      default: [],
    },
    faqs: {
      type: [{ _id: false, question: { type: String, required: true }, answer: { type: String, required: true } }],
      default: [],
    },
  },
  { timestamps: true },
);

const supportTicketSchema = new Schema<TSupportTicket>(
  {
    ticketNumber: { type: String, required: true, unique: true },
    user: { type: Schema.Types.ObjectId, ref: "User", default: null },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    category: { type: String, required: true },
    subject: { type: String, required: true, trim: true },
    message: { type: String, required: true },
    platform: { type: String, enum: ["ios", "android"] },
    appVersion: { type: String, trim: true },
    status: { type: String, enum: TICKET_STATUSES, default: "open" },
    adminNotes: { type: String, default: "" },
    replies: {
      type: [
        {
          _id: false,
          message: { type: String, required: true },
          sentBy: { type: Schema.Types.ObjectId, ref: "User" },
          sentAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
    // Used only for rate limiting public submissions; never returned to the app.
    ip: { type: String, select: false },
  },
  { timestamps: true },
);

supportTicketSchema.index({ status: 1, createdAt: -1 });
supportTicketSchema.index({ email: 1, createdAt: -1 });
supportTicketSchema.index({ ip: 1, createdAt: -1 });

// Atomic sequence for human-readable ticket numbers (ET-10001, ET-10002, ...).
const counterSchema = new Schema({ _id: { type: String }, seq: { type: Number, default: 0 } });

export const SupportSettingsModel =
  mongoose.models.SupportSettings ||
  mongoose.model<TSupportSettings>("SupportSettings", supportSettingsSchema);
export const SupportTicketModel =
  mongoose.models.SupportTicket || mongoose.model<TSupportTicket>("SupportTicket", supportTicketSchema);
export const SupportCounterModel =
  mongoose.models.SupportCounter || mongoose.model("SupportCounter", counterSchema);
