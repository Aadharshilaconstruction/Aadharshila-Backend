import express, { Router } from "express";
import { Content } from "../models/Content.js";
import { isAdminRequest, requireAdmin } from "./auth.js";

// Visitors never receive unpublished items
const visible = (data: unknown) =>
  Array.isArray(data)
    ? data.filter(
        (item) => (!item?.publishStatus || item.publishStatus === "Published") && item?.status !== "Draft",
      )
    : data;

const PRIVATE_FIELDS: Record<string, string[]> = {
  "aadharshila-admin-settings": ["adminEmail", "adminName", "adminPhoto"],
};

const publicView = (key: string, data: unknown) => {
  const hidden = PRIVATE_FIELDS[key];
  if (!hidden || !data || typeof data !== "object" || Array.isArray(data)) return visible(data);
  const copy = { ...(data as Record<string, unknown>) };
  hidden.forEach((field) => delete copy[field]);
  return copy;
};   

const PRIVATE_KEYS = new Set(["aadharshila-admin-notifications"]);
const router = Router();

router.get("/", async (req, res) => {
  const isAdmin = await isAdminRequest(req);
  const docs = await Content.find().lean();
  const content = Object.fromEntries(
    docs
  .filter((doc) => isAdmin || !PRIVATE_KEYS.has(String(doc._id)))
  .map((doc) => [doc._id, isAdmin ? doc.data : publicView(String(doc._id), doc.data)]),
  );
  res.json({ isAdmin, content });
});

router.put("/:key", requireAdmin, express.json({ limit: "2mb" }), async (req, res) => {
  const key = String(req.params.key);
  if (!/^aadharshila-[a-z-]+$/.test(key) || req.body?.data === undefined) {
    res.status(400).json({ message: "Invalid content" });
    return;
  }
  await Content.findByIdAndUpdate(key, { data: req.body.data }, { upsert: true });
  res.json({ ok: true });
});

export default router;