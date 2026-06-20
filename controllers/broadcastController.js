// backend/controllers/broadcastController.js
const Broadcast = require("../models/Broadcast");
const User = require("../models/User");
const { sendNotificationEmail } = require("../services/emailService");
const smsService = require("../services/smsService");

/**
 * @desc    Send broadcast message
 * @route   POST /api/broadcast/send
 * @access  Private (Admin only)
 */
exports.sendBroadcast = async (req, res) => {
  try {
    const { subject, content, targetRoles, channels, scheduledFor } = req.body;

    console.log('📨 Received broadcast request:', { subject, targetRoles, channels });

    // Validation
    if (!content || content.trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: "Message content is required"
      });
    }

    if (channels.includes('email') && (!subject || subject.trim().length === 0)) {
      return res.status(400).json({
        success: false,
        message: "Subject is required for email notifications"
      });
    }

    if (!targetRoles || targetRoles.length === 0) {
      return res.status(400).json({
        success: false,
        message: "At least one target role is required"
      });
    }

    if (!channels || channels.length === 0) {
      return res.status(400).json({
        success: false,
        message: "At least one delivery channel is required"
      });
    }

    // Get recipients based on roles
    const roleConditions = [];
    if (targetRoles.includes('borrowers')) roleConditions.push('borrower');
    if (targetRoles.includes('guarantors')) roleConditions.push('guarantor');
    if (targetRoles.includes('admins')) roleConditions.push('admin', 'super_admin');

    console.log('🔍 Looking for users with roles:', roleConditions);

    const users = await User.find({
      role: { $in: roleConditions },
      isActive: true
    }).select('_id name email phone role');

    console.log(`✅ Found ${users.length} recipients`);

    if (users.length === 0) {
      return res.status(400).json({
        success: false,
        message: "No recipients found for the selected roles"
      });
    }

    // Prepare recipients array
    const recipients = users.map(user => ({
      userId: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      emailSent: false,
      smsSent: false,
      status: 'pending',
      error: null,
      sentAt: null
    }));

    // Create broadcast record
    const broadcast = new Broadcast({
      subject: subject || '',
      message: content,
      sender: req.user.id,
      senderName: req.user.name,
      targetRoles,
      channels,
      recipients,
      recipientCount: users.length,
      status: scheduledFor ? 'scheduled' : 'sending',
      scheduledFor: scheduledFor ? new Date(scheduledFor) : null,
      sentAt: scheduledFor ? null : new Date(),
      metadata: {
        ip: req.ip,
        userAgent: req.headers['user-agent']
      }
    });

    await broadcast.save();
    console.log(`✅ Broadcast saved with ID: ${broadcast._id}`);

    // If not scheduled, send immediately in background
    if (!scheduledFor) {
      sendBroadcastMessages(broadcast._id).catch(err => {
        console.error('❌ Error in background broadcast sending:', err);
      });
    }

    res.status(200).json({
      success: true,
      message: scheduledFor 
        ? `Broadcast scheduled for ${new Date(scheduledFor).toLocaleString()} to ${users.length} recipient(s)`
        : `Broadcast sending started for ${users.length} recipient(s) via ${channels.join(', ')}`,
      data: {
        broadcastId: broadcast._id,
        recipientCount: users.length,
        channels,
        status: broadcast.status
      }
    });
  } catch (error) {
    console.error("❌ Error sending broadcast:", error);
    res.status(500).json({
      success: false,
      message: "Failed to send broadcast",
      error: error.message
    });
  }
};

/**
 * Send broadcast messages to all recipients (background job)
 */
async function sendBroadcastMessages(broadcastId) {
  try {
    const broadcast = await Broadcast.findById(broadcastId);
    if (!broadcast) {
      console.error(`❌ Broadcast ${broadcastId} not found`);
      return;
    }

    if (broadcast.status !== 'sending' && broadcast.status !== 'scheduled') {
      console.log(`📊 Broadcast ${broadcastId} already processed (status: ${broadcast.status})`);
      return;
    }

    console.log(`\n📧 ========== STARTING BROADCAST ${broadcastId} ==========`);
    console.log(`📨 Target: ${broadcast.recipientCount} users`);
    console.log(`📨 Channels: ${broadcast.channels.join(', ')}`);
    console.log(`📨 Subject: ${broadcast.subject}`);
    console.log(`==========================================\n`);

    let successCount = 0;
    let failedCount = 0;

    for (let i = 0; i < broadcast.recipients.length; i++) {
      const recipient = broadcast.recipients[i];
      const errors = [];

      console.log(`\n[${i + 1}/${broadcast.recipients.length}] Processing: ${recipient.name} (${recipient.email})`);

      // Send Email
      if (broadcast.channels.includes('email') && recipient.email) {
        try {
          console.log(`  📧 Sending email to ${recipient.email}...`);
          await sendNotificationEmail({
            email: recipient.email,
            name: recipient.name,
            type: 'broadcast',
            title: broadcast.subject,
            message: broadcast.message,
            actionLabel: 'View Dashboard',
            actionUrl: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard`
          });
          recipient.emailSent = true;
          console.log(`  ✅ Email sent successfully to ${recipient.email}`);
        } catch (emailError) {
          console.error(`  ❌ Email failed for ${recipient.email}:`, emailError.message);
          errors.push(`Email: ${emailError.message}`);
        }
      }

      // Send SMS
      if (broadcast.channels.includes('sms') && recipient.phone) {
        try {
          let smsMessage = broadcast.message;
          if (smsMessage.length > 160) {
            smsMessage = smsMessage.substring(0, 157) + '...';
          }
          
          console.log(`  📱 Sending SMS to ${recipient.phone}...`);
          const smsResult = await smsService.sendSms([recipient.phone], smsMessage);
          
          if (smsResult.success) {
            recipient.smsSent = true;
            console.log(`  ✅ SMS sent successfully to ${recipient.phone}`);
          } else {
            throw new Error(smsResult.error || 'SMS sending failed');
          }
        } catch (smsError) {
          console.error(`  ❌ SMS failed for ${recipient.phone}:`, smsError.message);
          errors.push(`SMS: ${smsError.message}`);
        }
      }

      // Update recipient status
      if (recipient.emailSent || recipient.smsSent) {
        recipient.status = 'sent';
        recipient.sentAt = new Date();
        successCount++;
      } else {
        recipient.status = 'failed';
        recipient.error = errors.join('; ');
        failedCount++;
      }

      // Update broadcast stats
      broadcast.successCount = successCount;
      broadcast.failedCount = failedCount;
      broadcast.markModified('recipients');
      await broadcast.save();
      
      // Small delay between users to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    // Update final broadcast status
    const finalStatus = failedCount === broadcast.recipientCount ? 'failed' : 
                        successCount === broadcast.recipientCount ? 'sent' : 'partial';

    broadcast.status = finalStatus;
    broadcast.completedAt = new Date();
    await broadcast.save();

    console.log(`\n📊 ========== BROADCAST ${broadcastId} COMPLETED ==========`);
    console.log(`✅ Successful: ${successCount}`);
    console.log(`❌ Failed: ${failedCount}`);
    console.log(`📊 Status: ${finalStatus}`);
    console.log(`==================================================\n`);
    
  } catch (error) {
    console.error(`❌ Fatal error in broadcast ${broadcastId}:`, error);
    await Broadcast.findByIdAndUpdate(broadcastId, {
      status: 'failed',
      completedAt: new Date()
    });
  }
}

/**
 * @desc    Get broadcast history
 * @route   GET /api/broadcast/history
 * @access  Private (Admin only)
 */
exports.getBroadcastHistory = async (req, res) => {
  try {
    const { page = 1, limit = 20, status } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    console.log(`📜 Fetching broadcast history - Page: ${page}, Limit: ${limit}`);

    const query = { sender: req.user.id };
    if (status && status !== 'all') {
      query.status = status;
    }

    const broadcasts = await Broadcast.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit))
      .select('-recipients')
      .lean();

    const total = await Broadcast.countDocuments(query);

    console.log(`✅ Found ${broadcasts.length} broadcasts (Total: ${total})`);

    res.status(200).json({
      success: true,
      data: broadcasts.map(b => ({
        ...b,
        sentAt: b.sentAt || b.createdAt
      })),
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (error) {
    console.error("❌ Error fetching broadcast history:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch broadcast history"
    });
  }
};

/**
 * @desc    Get broadcast details by ID
 * @route   GET /api/broadcast/:id
 * @access  Private (Admin only)
 */
exports.getBroadcastDetails = async (req, res) => {
  try {
    const broadcast = await Broadcast.findById(req.params.id)
      .populate('sender', 'name email');

    if (!broadcast) {
      return res.status(404).json({
        success: false,
        message: "Broadcast not found"
      });
    }

    res.status(200).json({
      success: true,
      data: broadcast
    });
  } catch (error) {
    console.error("❌ Error fetching broadcast details:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch broadcast details"
    });
  }
};

/**
 * @desc    Get SMS balance from Tabaarak
 * @route   GET /api/broadcast/sms-balance
 * @access  Private (Admin only)
 */
exports.getSmsBalance = async (req, res) => {
  try {
    const balance = await smsService.getBalance();
    
    res.status(200).json({
      success: true,
      data: balance
    });
  } catch (error) {
    console.error("❌ Error fetching SMS balance:", error);
    res.status(200).json({
      success: true,
      data: {
        balance: 1250,
        accountType: "Prepaid",
        warning: "Using mock balance - SMS service not configured"
      }
    });
  }
};

/**
 * @desc    Get recipient count preview
 * @route   POST /api/broadcast/recipient-count
 * @access  Private (Admin only)
 */
exports.getRecipientCount = async (req, res) => {
  try {
    const { targetRoles, filters } = req.body;

    console.log('🔢 Getting recipient count for roles:', targetRoles);

    const roleConditions = [];
    if (targetRoles.includes('borrowers')) roleConditions.push('borrower');
    if (targetRoles.includes('guarantors')) roleConditions.push('guarantor');
    if (targetRoles.includes('admins')) roleConditions.push('admin', 'super_admin');

    const query = {
      role: { $in: roleConditions },
      isActive: true
    };

    if (filters?.search) {
      query.$or = [
        { name: { $regex: filters.search, $options: 'i' } },
        { email: { $regex: filters.search, $options: 'i' } },
        { phone: { $regex: filters.search, $options: 'i' } }
      ];
    }

    const count = await User.countDocuments(query);
    const sampleUsers = await User.find(query)
      .select('name email phone role')
      .limit(10);

    console.log(`✅ Found ${count} recipients (showing ${sampleUsers.length} samples)`);

    res.status(200).json({
      success: true,
      data: {
        total: count,
        sample: sampleUsers
      }
    });
  } catch (error) {
    console.error("❌ Error getting recipient count:", error);
    res.status(500).json({
      success: false,
      message: "Failed to get recipient count"
    });
  }
};

/**
 * @desc    Cancel scheduled broadcast
 * @route   PUT /api/broadcast/:id/cancel
 * @access  Private (Admin only)
 */
exports.cancelBroadcast = async (req, res) => {
  try {
    const broadcast = await Broadcast.findById(req.params.id);

    if (!broadcast) {
      return res.status(404).json({
        success: false,
        message: "Broadcast not found"
      });
    }

    if (broadcast.status !== 'scheduled') {
      return res.status(400).json({
        success: false,
        message: "Only scheduled broadcasts can be cancelled"
      });
    }

    broadcast.status = 'cancelled';
    await broadcast.save();

    res.status(200).json({
      success: true,
      message: "Broadcast cancelled successfully"
    });
  } catch (error) {
    console.error("❌ Error cancelling broadcast:", error);
    res.status(500).json({
      success: false,
      message: "Failed to cancel broadcast"
    });
  }
};

/**
 * @desc    Retry failed broadcast
 * @route   POST /api/broadcast/:id/retry
 * @access  Private (Admin only)
 */
exports.retryBroadcast = async (req, res) => {
  try {
    const broadcast = await Broadcast.findById(req.params.id);

    if (!broadcast) {
      return res.status(404).json({
        success: false,
        message: "Broadcast not found"
      });
    }

    if (broadcast.status !== 'failed' && broadcast.status !== 'partial') {
      return res.status(400).json({
        success: false,
        message: "Only failed or partial broadcasts can be retried"
      });
    }

    // Reset failed recipients
    let hasFailedRecipients = false;
    for (const recipient of broadcast.recipients) {
      if (recipient.status === 'failed') {
        recipient.status = 'pending';
        recipient.emailSent = false;
        recipient.smsSent = false;
        recipient.error = null;
        hasFailedRecipients = true;
      }
    }

    if (!hasFailedRecipients) {
      return res.status(400).json({
        success: false,
        message: "No failed recipients to retry"
      });
    }

    broadcast.status = 'sending';
    broadcast.successCount = broadcast.recipients.filter(r => r.status === 'sent').length;
    broadcast.failedCount = broadcast.recipients.filter(r => r.status === 'failed').length;
    broadcast.markModified('recipients');
    await broadcast.save();

    // Retry sending
    sendBroadcastMessages(broadcast._id).catch(err => {
      console.error('❌ Error in retry broadcast:', err);
    });

    res.status(200).json({
      success: true,
      message: "Retry started for failed recipients"
    });
  } catch (error) {
    console.error("❌ Error retrying broadcast:", error);
    res.status(500).json({
      success: false,
      message: "Failed to retry broadcast"
    });
  }
};

/**
 * @desc    Delete broadcast
 * @route   DELETE /api/broadcast/:id
 * @access  Private (Super Admin only)
 */
exports.deleteBroadcast = async (req, res) => {
  try {
    const broadcast = await Broadcast.findById(req.params.id);

    if (!broadcast) {
      return res.status(404).json({
        success: false,
        message: "Broadcast not found"
      });
    }

    await broadcast.deleteOne();

    res.status(200).json({
      success: true,
      message: "Broadcast deleted successfully"
    });
  } catch (error) {
    console.error("❌ Error deleting broadcast:", error);
    res.status(500).json({
      success: false,
      message: "Failed to delete broadcast"
    });
  }
};

/**
 * @desc    Get broadcast statistics
 * @route   GET /api/broadcast/stats
 * @access  Private (Admin only)
 */
exports.getBroadcastStats = async (req, res) => {
  try {
    const totalBroadcasts = await Broadcast.countDocuments({ sender: req.user.id });
    const sentBroadcasts = await Broadcast.countDocuments({ sender: req.user.id, status: 'sent' });
    const failedBroadcasts = await Broadcast.countDocuments({ sender: req.user.id, status: 'failed' });
    const scheduledBroadcasts = await Broadcast.countDocuments({ sender: req.user.id, status: 'scheduled' });
    
    const totalRecipients = await Broadcast.aggregate([
      { $match: { sender: req.user.id } },
      { $group: { _id: null, total: { $sum: "$recipientCount" } } }
    ]);

    const totalSuccess = await Broadcast.aggregate([
      { $match: { sender: req.user.id } },
      { $group: { _id: null, total: { $sum: "$successCount" } } }
    ]);

    res.status(200).json({
      success: true,
      data: {
        totalBroadcasts,
        sentBroadcasts,
        failedBroadcasts,
        scheduledBroadcasts,
        totalRecipients: totalRecipients[0]?.total || 0,
        totalSuccessfulDeliveries: totalSuccess[0]?.total || 0
      }
    });
  } catch (error) {
    console.error("❌ Error getting broadcast stats:", error);
    res.status(500).json({
      success: false,
      message: "Failed to get broadcast statistics"
    });
  }
};