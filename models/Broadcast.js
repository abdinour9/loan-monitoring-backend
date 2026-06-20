// backend/models/Broadcast.js
const mongoose = require("mongoose");

const broadcastSchema = new mongoose.Schema(
  {
    subject: {
      type: String,
      required: true,
      trim: true
    },
    message: {
      type: String,
      required: true
    },
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    senderName: {
      type: String,
      required: true
    },
    targetRoles: [{
      type: String,
      enum: ['borrowers', 'guarantors', 'admins'],
      required: true
    }],
    channels: [{
      type: String,
      enum: ['email', 'sms'],
      required: true
    }],
    // Recipients tracking array
    recipients: [{
      userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User"
      },
      name: String,
      email: String,
      phone: String,
      role: String,
      emailSent: {
        type: Boolean,
        default: false
      },
      smsSent: {
        type: Boolean,
        default: false
      },
      status: {
        type: String,
        enum: ['pending', 'sent', 'failed', 'partial'],
        default: 'pending'
      },
      error: {
        type: String,
        default: null
      },
      sentAt: {
        type: Date,
        default: null
      }
    }],
    recipientCount: {
      type: Number,
      default: 0
    },
    successCount: {
      type: Number,
      default: 0
    },
    failedCount: {
      type: Number,
      default: 0
    },
    scheduledFor: {
      type: Date,
      default: null
    },
    status: {
      type: String,
      enum: ['draft', 'scheduled', 'sending', 'sent', 'failed', 'partial', 'cancelled'],
      default: 'draft'
    },
    sentAt: {
      type: Date
    },
    completedAt: {
      type: Date
    },
    metadata: {
      ip: String,
      userAgent: String
    }
  },
  {
    timestamps: true
  }
);

// Indexes for efficient querying
broadcastSchema.index({ sender: 1, createdAt: -1 });
broadcastSchema.index({ status: 1, scheduledFor: 1 });
broadcastSchema.index({ createdAt: -1 });
broadcastSchema.index({ 'recipients.userId': 1 });
broadcastSchema.index({ 'recipients.status': 1 });

const Broadcast = mongoose.model("Broadcast", broadcastSchema);

module.exports = Broadcast;