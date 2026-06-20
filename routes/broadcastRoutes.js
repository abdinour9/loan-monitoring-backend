// backend/routes/broadcastRoutes.js
const express = require("express");
const router = express.Router();
const { protect, authorize } = require("../middleware/authMiddleware");
const {
  sendBroadcast,
  getBroadcastHistory,
  getBroadcastDetails,
  getSmsBalance,
  getRecipientCount,
  cancelBroadcast,
  retryBroadcast,
  deleteBroadcast,
  getBroadcastStats
} = require("../controllers/broadcastController");

// All routes require authentication and admin role
router.use(protect);
router.use(authorize("super_admin", "admin"));

// Statistics route (must come before /:id routes)
router.get("/stats", getBroadcastStats);

// Broadcast endpoints
router.post("/send", sendBroadcast);
router.get("/history", getBroadcastHistory);
router.get("/sms-balance", getSmsBalance);
router.post("/recipient-count", getRecipientCount);

// Single broadcast routes (place after specific routes)
router.get("/:id", getBroadcastDetails);
router.put("/:id/cancel", cancelBroadcast);
router.post("/:id/retry", retryBroadcast);
router.delete("/:id", deleteBroadcast);

module.exports = router;