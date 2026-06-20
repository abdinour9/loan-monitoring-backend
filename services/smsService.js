// services/smsService.js
const axios = require('axios');

class SmsService {
  constructor() {
    this.baseURL = 'https://sms.tabaarak.com';
    this.username = 'dl-Monit';
    this.password = 'Dl-Monit@02';
    this.token = null;
    this.tokenExpiry = null;
  }

  /**
   * Authenticate with Tabaarak SMS Gateway
   */
  async authenticate() {
    try {
      console.log('🔐 Authenticating with Tabaarak SMS Gateway...');
      
      // The API requires Name field - use the username as Name
      const response = await axios.post(`${this.baseURL}/Auth/SMSLogin`, {
        Username: this.username,
        Password: this.password,
        Name: this.username  // ← FIX: Added required Name field
      }, {
        headers: {
          'Content-Type': 'application/json'
        }
      });

      if (response.data && response.data.success) {
        this.token = response.data.data.token;
        // Token expires in 24 hours, set expiry to 23 hours for safety
        this.tokenExpiry = Date.now() + (23 * 60 * 60 * 1000);
        console.log('✅ Tabaarak SMS authentication successful');
        console.log('   Account Type:', response.data.data.accountType);
        console.log('   Balance:', response.data.data.balance);
        return this.token;
      } else {
        throw new Error('Authentication failed: ' + JSON.stringify(response.data));
      }
    } catch (error) {
      console.error('❌ Tabaarak SMS authentication failed:', error.response?.data || error.message);
      throw new Error('SMS service authentication failed: ' + (error.response?.data?.title || error.message));
    }
  }

  /**
   * Ensure valid token before making requests
   */
  async ensureToken() {
    if (!this.token || !this.tokenExpiry || Date.now() >= this.tokenExpiry) {
      await this.authenticate();
    }
    return this.token;
  }

  /**
   * Validate and format a single phone number
   * @param {string} phone - Raw phone number
   * @returns {Object} - { valid, formatted, error }
   */
  validatePhoneNumber(phone) {
    if (!phone) {
      return { valid: false, formatted: null, error: 'Phone number is empty' };
    }

    // Remove any non-digit characters
    let cleaned = phone.toString().replace(/\D/g, '');
    
    // Check if empty after cleaning
    if (!cleaned) {
      return { valid: false, formatted: null, error: 'No valid digits found' };
    }

    // Remove country code if present (252 for Somalia)
    if (cleaned.startsWith('252')) {
      cleaned = cleaned.substring(3);
    }

    // Remove leading zero if present
    if (cleaned.startsWith('0')) {
      cleaned = cleaned.substring(1);
    }

    // Check length - valid Somali phone numbers should be 9 digits (61 + 7 digits) or 7-9 digits
    if (cleaned.length < 7 || cleaned.length > 9) {
      return { valid: false, formatted: null, error: `Invalid length: ${cleaned.length} digits (expected 7-9 digits)` };
    }

    // Ensure it starts with 61 (Hormuud format)
    if (!cleaned.startsWith('61')) {
      // If it's 7 digits, add 61 prefix
      if (cleaned.length === 7) {
        cleaned = '61' + cleaned;
      } 
      // If it's 8 digits and starts with other numbers, check if it should be 61
      else if (cleaned.length === 8 && !cleaned.startsWith('61')) {
        // Try to fix common formats
        if (cleaned.startsWith('7')) {
          cleaned = '61' + cleaned;
        } else {
          return { valid: false, formatted: null, error: `Invalid prefix: ${cleaned.substring(0, 2)} (expected 61)` };
        }
      }
      // If it's 9 digits but doesn't start with 61
      else if (cleaned.length === 9 && !cleaned.startsWith('61')) {
        return { valid: false, formatted: null, error: `Invalid prefix: ${cleaned.substring(0, 2)} (expected 61)` };
      }
    }

    // Final validation: should be exactly 9 digits starting with 61
    if (cleaned.length !== 9) {
      return { valid: false, formatted: null, error: `Final length should be 9 digits, got ${cleaned.length}` };
    }

    if (!cleaned.startsWith('61')) {
      return { valid: false, formatted: null, error: `Must start with 61, got ${cleaned.substring(0, 2)}` };
    }

    return { valid: true, formatted: cleaned, error: null };
  }

  /**
   * Validate and format multiple phone numbers
   * @param {Array} phoneNumbers - Array of phone numbers
   * @returns {Object} - { valid, formatted, invalid, validCount, invalidCount }
   */
  validatePhoneNumbers(phoneNumbers) {
    const valid = [];
    const invalid = [];

    for (const phone of phoneNumbers) {
      const result = this.validatePhoneNumber(phone);
      if (result.valid) {
        valid.push(result.formatted);
      } else {
        invalid.push({ original: phone, error: result.error });
      }
    }

    return {
      valid,
      invalid,
      validCount: valid.length,
      invalidCount: invalid.length
    };
  }

  /**
   * Send SMS to multiple recipients (only valid phone numbers)
   * @param {Array} phoneNumbers - Array of phone numbers (Somalia format: 61xxxxxxx)
   * @param {string} message - SMS message (max 160 chars per segment)
   * @returns {Promise<Object>} - Sending result
   */
  async sendSms(phoneNumbers, message) {
    try {
      // Validate all phone numbers first
      const validation = this.validatePhoneNumbers(phoneNumbers);
      
      console.log(`📱 Phone number validation:`);
      console.log(`   Valid: ${validation.validCount}`);
      console.log(`   Invalid: ${validation.invalidCount}`);
      
      if (validation.invalid.length > 0) {
        console.log(`   Invalid numbers:`);
        validation.invalid.forEach(inv => {
          console.log(`     - ${inv.original}: ${inv.error}`);
        });
      }

      if (validation.validCount === 0) {
        console.log(`❌ No valid phone numbers to send SMS to`);
        return {
          success: false,
          error: 'No valid phone numbers',
          validCount: 0,
          invalidCount: validation.invalidCount,
          invalidList: validation.invalid
        };
      }

      const token = await this.ensureToken();
      
      console.log(`📱 Sending SMS to ${validation.validCount} valid recipients via Tabaarak...`);
      console.log(`   Message: ${message.substring(0, 100)}${message.length > 100 ? '...' : ''}`);

      const response = await axios.post(`${this.baseURL}/Sms/sendsms`, {
        smsMessage: message,
        mobile: validation.valid
      }, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      });

      if (response.data && response.data.success) {
        console.log(`✅ SMS sent successfully. Accepted: ${response.data.data.acceptedForDelivery}, Total: ${response.data.data.totalNumber}`);
        return {
          success: true,
          acceptedForDelivery: response.data.data.acceptedForDelivery,
          totalNumber: response.data.data.totalNumber,
          validCount: validation.validCount,
          invalidCount: validation.invalidCount,
          invalidList: validation.invalid,
          failedNumbers: response.data.data.failedNumbers || []
        };
      } else {
        throw new Error('SMS sending failed: ' + JSON.stringify(response.data));
      }
    } catch (error) {
      console.error('❌ SMS sending failed:', error.response?.data || error.message);
      return {
        success: false,
        error: error.response?.data?.message || error.message
      };
    }
  }

  /**
   * Get SMS account balance
   */
  async getBalance() {
    try {
      const token = await this.ensureToken();
      
      const response = await axios.get(`${this.baseURL}/sms/GetSmsBalance`, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (response.data && response.data.success) {
        return {
          success: true,
          balance: response.data.data.balance,
          accountType: response.data.data.accountType
        };
      } else {
        throw new Error('Failed to get balance');
      }
    } catch (error) {
      console.error('❌ Failed to get SMS balance:', error.response?.data || error.message);
      return {
        success: false,
        error: error.message,
        balance: 0,
        accountType: 'Unknown'
      };
    }
  }

  /**
   * Send bulk SMS with rate limiting (only valid phone numbers)
   * @param {Array} phoneNumbers - Array of phone numbers
   * @param {string} message - SMS message
   * @param {number} batchSize - Number of SMS per batch (default: 100)
   * @returns {Promise<Object>} - Batch sending results
   */
  async sendBulkSms(phoneNumbers, message, batchSize = 100) {
    // Validate all phone numbers first
    const validation = this.validatePhoneNumbers(phoneNumbers);
    
    if (validation.validCount === 0) {
      return {
        success: false,
        total: phoneNumbers.length,
        validCount: 0,
        invalidCount: validation.invalidCount,
        successful: 0,
        failed: 0,
        invalidList: validation.invalid,
        message: 'No valid phone numbers to send SMS to'
      };
    }

    const results = {
      total: phoneNumbers.length,
      validCount: validation.validCount,
      invalidCount: validation.invalidCount,
      successful: 0,
      failed: 0,
      failedNumbers: [],
      invalidList: validation.invalid
    };

    // Process valid numbers in batches
    for (let i = 0; i < validation.valid.length; i += batchSize) {
      const batch = validation.valid.slice(i, i + batchSize);
      console.log(`📱 Sending batch ${Math.floor(i / batchSize) + 1} of ${Math.ceil(validation.valid.length / batchSize)} (${batch.length} recipients)`);
      
      const result = await this.sendSms(batch, message);
      
      if (result.success) {
        results.successful += result.totalNumber || batch.length;
      } else {
        results.failed += batch.length;
        results.failedNumbers.push(...batch);
      }
      
      // Add delay between batches to avoid rate limiting
      if (i + batchSize < validation.valid.length) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    results.success = results.successful > 0;
    return results;
  }

  /**
   * Send SMS to a single recipient with validation
   * @param {string} phoneNumber - Single phone number
   * @param {string} message - SMS message
   * @returns {Promise<Object>} - Sending result
   */
  async sendSingleSms(phoneNumber, message) {
    const validation = this.validatePhoneNumber(phoneNumber);
    
    if (!validation.valid) {
      console.log(`❌ Invalid phone number: ${phoneNumber} - ${validation.error}`);
      return {
        success: false,
        error: validation.error,
        phone: phoneNumber,
        valid: false
      };
    }

    return this.sendSms([validation.formatted], message);
  }
}

// Export singleton instance
module.exports = new SmsService();