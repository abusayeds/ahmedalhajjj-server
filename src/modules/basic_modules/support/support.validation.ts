import { z } from "zod";

import { TICKET_STATUSES } from "./support.interface";

const trimmed = (field: string, min: number, max: number) =>
  z
    .string({ required_error: `${field} is required.`, invalid_type_error: `${field} must be text.` })
    .trim()
    .min(min, `${field} must be at least ${min} characters.`)
    .max(max, `${field} must be at most ${max} characters.`);

export const createTicketSchema = z.object({
  name: trimmed("Name", 2, 80),
  email: z
    .string({ required_error: "Email is required." })
    .trim()
    .email("Please enter a valid email address."),
  category: z.string({ required_error: "Please choose a topic." }).trim().min(1, "Please choose a topic."),
  subject: trimmed("Subject", 3, 120),
  message: trimmed("Message", 20, 1000),
  platform: z.enum(["ios", "android"], { errorMap: () => ({ message: "Platform must be ios or android." }) }).optional(),
  appVersion: z.string().trim().max(40).optional(),
});

export const updateSettingsSchema = z
  .object({
    email: z.union([z.literal(""), z.string().trim().email("Support email must be a valid email address.")]),
    whatsapp: z.union([
      z.literal(""),
      z
        .string()
        .trim()
        .regex(/^\+[1-9]\d{6,14}$/, "WhatsApp must be in international format, e.g. +15551234567."),
    ]),
    responseTime: z.string().trim().max(60),
    categories: z
      .array(
        z.object({
          id: z
            .string()
            .trim()
            .regex(/^[a-z0-9_-]{1,40}$/, "Category id may contain only lowercase letters, numbers, - and _."),
          label: z.string().trim().min(1, "Category label is required.").max(60),
        }),
      )
      .max(20)
      .refine((list) => new Set(list.map((c) => c.id)).size === list.length, "Category ids must be unique."),
    faqs: z
      .array(
        z.object({
          question: z.string().trim().min(1, "FAQ question is required.").max(200),
          answer: z.string().trim().min(1, "FAQ answer is required.").max(2000),
        }),
      )
      .max(50),
  })
  .partial();

export const updateTicketSchema = z.object({
  status: z.enum(TICKET_STATUSES).optional(),
  adminNotes: z.string().max(5000).optional(),
});

export const replyTicketSchema = z.object({
  message: trimmed("Reply", 1, 5000),
  status: z.enum(TICKET_STATUSES).optional(),
});
