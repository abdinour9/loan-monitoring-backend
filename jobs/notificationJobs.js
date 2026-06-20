// jobs/notificationJobs.js
const cron = require('node-cron');
const Loan = require('../models/Loan');
const Broadcast = require('../models/Broadcast');
const { 
  notifyPaymentReminder, 
  notifyPaymentOverdue 
} = require('../controllers/notificationController');
const { sendBroadcastMessages } = require('../controllers/broadcastController');

// ==================== LOAN NOTIFICATION JOB ====================
// Run every day at 8 AM
cron.schedule('0 8 * * *', async () => {
  console.log('🔔 Running daily loan notification checks...');
  console.log(`📅 Time: ${new Date().toLocaleString()}`);
  
  try {
    const today = new Date();
    const thirtyDaysFromNow = new Date();
    thirtyDaysFromNow.setDate(thirtyDaysFromNow.getDate() + 30);
    
    // Find all active loans
    const loans = await Loan.find({
      status: { $in: ['active', 'overdue'] },
      isDeleted: false
    }).populate('borrower.id', 'name email phone')
      .populate('guarantor.id', 'name email phone');

    let reminderCount = 0;
    let overdueCount = 0;

    for (const loan of loans) {
      for (const installment of loan.schedule) {
        if (installment.status === 'pending') {
          const dueDate = new Date(installment.dueDate);
          const daysUntilDue = Math.ceil((dueDate - today) / (1000 * 60 * 60 * 24));
          const daysOverdue = Math.ceil((today - dueDate) / (1000 * 60 * 60 * 24));
          
          // Payment reminders (3, 2, 1 days before due)
          if (daysUntilDue > 0 && daysUntilDue <= 3) {
            await notifyPaymentReminder(loan, {
              ...installment.toObject(),
              daysUntilDue
            });
            reminderCount++;
            console.log(`📧 Payment reminder sent for loan ${loan.loanId} (due in ${daysUntilDue} days)`);
          }
          
          // Overdue notifications
          if (daysOverdue > 0) {
            await notifyPaymentOverdue(loan, {
              ...installment.toObject(),
              daysOverdue
            });
            overdueCount++;
            console.log(`⚠️ Overdue notification sent for loan ${loan.loanId} (${daysOverdue} days overdue)`);
          }
        }
      }
    }
    
    console.log(`✅ Daily loan notifications completed: ${reminderCount} reminders, ${overdueCount} overdue notices`);
  } catch (error) {
    console.error('❌ Error in loan notification jobs:', error);
  }
});

// ==================== SCHEDULED BROADCAST JOB ====================
// Run every minute to check for scheduled broadcasts
cron.schedule('* * * * *', async () => {
  try {
    const now = new Date();
    
    // Find broadcasts scheduled for now or earlier that are still in scheduled status
    const scheduledBroadcasts = await Broadcast.find({
      status: 'scheduled',
      scheduledFor: { $lte: now }
    });

    if (scheduledBroadcasts.length > 0) {
      console.log(`⏰ Found ${scheduledBroadcasts.length} scheduled broadcast(s) to process at ${now.toLocaleString()}`);
      
      for (const broadcast of scheduledBroadcasts) {
        console.log(`📨 Processing scheduled broadcast ${broadcast._id} - Subject: "${broadcast.subject}"`);
        console.log(`   Scheduled for: ${new Date(broadcast.scheduledFor).toLocaleString()}`);
        console.log(`   Target: ${broadcast.targetRoles.join(', ')}`);
        console.log(`   Channels: ${broadcast.channels.join(', ')}`);
        console.log(`   Recipients: ${broadcast.recipientCount}`);
        
        // Process in background (don't await to avoid blocking)
        sendBroadcastMessages(broadcast._id).catch(err => {
          console.error(`❌ Failed to process scheduled broadcast ${broadcast._id}:`, err);
        });
      }
    }
  } catch (error) {
    console.error('❌ Error processing scheduled broadcasts:', error);
  }
});

// ==================== BROADCAST CLEANUP JOB ====================
// Run every day at midnight to clean up old broadcast records (optional)
cron.schedule('0 0 * * *', async () => {
  console.log('🧹 Running broadcast cleanup job...');
  
  try {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    
    // Archive or mark old broadcasts (optional - you can implement soft delete)
    const oldBroadcasts = await Broadcast.updateMany(
      {
        status: { $in: ['sent', 'failed', 'partial'] },
        completedAt: { $lt: thirtyDaysAgo }
      },
      {
        $set: { isArchived: true }
      }
    );
    
    if (oldBroadcasts.modifiedCount > 0) {
      console.log(`📦 Archived ${oldBroadcasts.modifiedCount} old broadcasts`);
    }
  } catch (error) {
    console.error('❌ Error cleaning up broadcasts:', error);
  }
});

// ==================== SMS BALANCE CHECK JOB ====================
// Run every day at 9 AM to check SMS balance and alert if low
cron.schedule('0 9 * * *', async () => {
  console.log('💰 Checking SMS balance...');
  
  try {
    const smsService = require('../services/smsService');
    const { createNotification } = require('../controllers/notificationController');
    const User = require('../models/User');
    
    const balance = await smsService.getBalance();
    
    if (balance.success) {
      console.log(`📱 Current SMS balance: ${balance.balance} SMS (${balance.accountType})`);
      
      // Alert if balance is low (less than 100 SMS)
      if (balance.balance < 100) {
        console.log(`⚠️ Low SMS balance alert: ${balance.balance} SMS remaining`);
        
        // Notify super admins about low balance
        const admins = await User.find({ 
          role: 'super_admin',
          isActive: true 
        }).select('_id name email');
        
        for (const admin of admins) {
          await createNotification({
            userId: admin._id,
            userRole: 'admin',
            type: 'system',
            title: '⚠️ Low SMS Balance Alert',
            message: `Your SMS balance is low (${balance.balance} SMS remaining). Please recharge to avoid service interruption.`,
            priority: 'high',
            action: {
              label: 'View Balance',
              route: '/broadcast'
            }
          });
        }
      }
    } else {
      console.error('❌ Failed to check SMS balance:', balance.error);
    }
  } catch (error) {
    console.error('❌ Error in SMS balance check job:', error);
  }
});

// ==================== RETRY FAILED BROADCASTS JOB ====================
// Run every hour to retry failed broadcasts (optional)
cron.schedule('0 * * * *', async () => {
  console.log('🔄 Checking for failed broadcasts to retry...');
  
  try {
    // Find partial or failed broadcasts from the last 24 hours
    const oneDayAgo = new Date();
    oneDayAgo.setDate(oneDayAgo.getDate() - 1);
    
    const failedBroadcasts = await Broadcast.find({
      status: { $in: ['partial', 'failed'] },
      completedAt: { $gt: oneDayAgo },
      retryCount: { $lt: 3 } // Maximum 3 retries
    });
    
    if (failedBroadcasts.length > 0) {
      console.log(`🔄 Found ${failedBroadcasts.length} failed/partial broadcasts to retry`);
      
      for (const broadcast of failedBroadcasts) {
        // Only retry broadcasts that have failed recipients
        const failedRecipients = broadcast.recipients.filter(r => r.status === 'failed');
        
        if (failedRecipients.length > 0) {
          console.log(`🔄 Retrying ${failedRecipients.length} failed recipients for broadcast ${broadcast._id}`);
          
          // Update retry count
          broadcast.retryCount = (broadcast.retryCount || 0) + 1;
          await broadcast.save();
          
          // Retry only failed recipients
          await retryFailedRecipients(broadcast._id);
        }
      }
    }
  } catch (error) {
    console.error('❌ Error retrying failed broadcasts:', error);
  }
});

// Helper function to retry failed recipients
async function retryFailedRecipients(broadcastId) {
  try {
    const broadcast = await Broadcast.findById(broadcastId);
    if (!broadcast) return;
    
    const failedRecipients = broadcast.recipients.filter(r => r.status === 'failed');
    let retrySuccess = 0;
    
    for (const recipient of failedRecipients) {
      try {
        const user = await require('../models/User').findById(recipient.userId);
        if (!user) continue;
        
        // Retry SMS
        if (broadcast.channels.includes('sms') && user.phone && recipient.error?.includes('SMS')) {
          const smsService = require('../services/smsService');
          let smsMessage = broadcast.message;
          if (smsMessage.length > 160) {
            smsMessage = smsMessage.substring(0, 157) + '...';
          }
          
          const smsResult = await smsService.sendSms([user.phone], smsMessage);
          if (smsResult.success) {
            recipient.status = 'sent';
            recipient.sentAt = new Date();
            recipient.error = null;
            retrySuccess++;
            console.log(`✅ Retry SMS successful for ${user.phone}`);
          }
        }
        
        // Retry Email
        if (broadcast.channels.includes('email') && user.email && recipient.error?.includes('Email')) {
          const { sendNotificationEmail } = require('../services/emailService');
          await sendNotificationEmail({
            email: user.email,
            name: user.name,
            type: 'broadcast',
            title: broadcast.subject,
            message: broadcast.message,
            actionLabel: 'View Dashboard',
            actionUrl: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard`
          });
          
          if (!recipient.status === 'sent') {
            recipient.status = 'sent';
            recipient.sentAt = new Date();
            recipient.error = null;
            retrySuccess++;
          }
          console.log(`✅ Retry Email successful for ${user.email}`);
        }
        
        await new Promise(resolve => setTimeout(resolve, 500)); // Delay between retries
        
      } catch (error) {
        console.error(`❌ Retry failed for recipient ${recipient.userId}:`, error.message);
      }
    }
    
    // Update broadcast statistics
    broadcast.successCount = broadcast.recipients.filter(r => r.status === 'sent').length;
    broadcast.failedCount = broadcast.recipients.filter(r => r.status === 'failed').length;
    broadcast.status = broadcast.failedCount === 0 ? 'sent' : 
                      broadcast.successCount === 0 ? 'failed' : 'partial';
    
    await broadcast.save();
    console.log(`✅ Retry completed: ${retrySuccess} successful, ${broadcast.failedCount} still failed`);
    
  } catch (error) {
    console.error(`❌ Error in retryFailedRecipients for ${broadcastId}:`, error);
  }
}

// ==================== JOB STATUS LOGGING ====================
console.log('⏰ ========== NOTIFICATION JOBS INITIALIZED ==========');
console.log('📅 Daily loan notifications schedule: 8:00 AM');
console.log('📨 Scheduled broadcasts check: Every minute');
console.log('🧹 Broadcast cleanup schedule: Midnight');
console.log('💰 SMS balance check schedule: 9:00 AM');
console.log('🔄 Failed broadcast retry schedule: Every hour');
console.log('==================================================');