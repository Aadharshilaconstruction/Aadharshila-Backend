import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { isValidObjectId } from "mongoose";
import { z } from "zod";
import { Inquiry } from "../models/Inquiry.js";
import { checkEmailDomain } from "../utils/emailCheck.js";
import { sendCustomerConfirmation, sendInquiryEmail } from "../utils/mailer.js";
import { requireAdmin } from "./auth.js";

const router = Router();

const inquiryInput = z.object({
  customerName: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().email().max(150),
  phone: z.string().trim().max(30).refine((v) => v.replace(/\D/g, "").length >= 7),
  service: z.string().trim().min(1).max(100),
  location: z.string().trim().min(2).max(150),
  budget: z.string().trim().max(60).default("Prefer to discuss"),
  message: z.string().trim().min(10).max(3000),
  website: z.string().max(200).optional(), // hidden field: only bots fill it
});

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5 });

router.post("/", limiter, async (req, res) => {
  const parsed = inquiryInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Please check the form fields" });
    return;
  }

  const { website, ...input } = parsed.data;

  // Real visitors never see the hidden field, so a filled one means a bot
  if (website) {
    res.status(201).json({ message: "Inquiry received" });
    return;
  }

  const recent = await Inquiry.countDocuments({
    email: input.email,
    createdAt: { $gt: new Date(Date.now() - 60 * 60 * 1000) },
  });
  if (recent >= 3) {
    res.status(429).json({ message: "You've already contacted us a few times. We'll be in touch soon." });
    return;
  }

  const emailCheck = await checkEmailDomain(input.email);
  if (!emailCheck.ok) {
    res.status(400).json({ message: emailCheck.message });
    return;
  }

  await Inquiry.create(input);

  // The lead is already saved, so email problems must not fail the request
  sendInquiryEmail(input).catch((err) => console.error("Email failed:", err));
  sendCustomerConfirmation(input).catch((err) => console.error("Customer email failed:", err));

  res.status(201).json({ message: "Inquiry received" });
});

router.get("/", requireAdmin, async (_req, res) => {
  res.json(await Inquiry.find().sort({ createdAt: -1 }).lean());
});

router.patch("/:id", requireAdmin, async (req, res) => {
  const status = z
    .enum(["New", "Contacted", "In Discussion", "Completed", "Archived"])
    .safeParse(req.body?.status);
  if (!isValidObjectId(req.params.id) || !status.success) {
    res.status(400).json({ message: "Invalid request" });
    return;
  }
  await Inquiry.findByIdAndUpdate(req.params.id, { status: status.data });
  res.json({ ok: true });
});

router.delete("/:id", requireAdmin, async (req, res) => {
  if (!isValidObjectId(req.params.id)) {
    res.status(400).json({ message: "Invalid request" });
    return;
  }
  await Inquiry.findByIdAndDelete(req.params.id);
  res.json({ ok: true });
});

export default router;