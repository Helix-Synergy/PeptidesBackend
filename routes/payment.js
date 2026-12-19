const express = require('express');
const router = express.Router();
const Razorpay = require('razorpay');
const crypto = require('crypto');
const { Student, Faculty } = require('../models/FormSchemas');
const requireAdmin = require('../middleware/requireAdmin');

// Initialize Razorpay
const razorpay = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET
});

// 1. Create Order
router.post('/create-order', async (req, res) => {
    try {
        const { amount, currency = 'INR', receipt } = req.body || {};
        const amountInRupees = Number(amount);
        if (!Number.isFinite(amountInRupees) || amountInRupees < 1 || amountInRupees > 1000000) {
            return res.status(400).json({ message: 'Amount must be between INR 1 and INR 10,00,000' });
        }
        if (currency !== 'INR') {
            return res.status(400).json({ message: 'Only INR payments are enabled for this checkout' });
        }
        const amountPaise = Math.round(amountInRupees * 100);
        if (!Number.isSafeInteger(amountPaise) || amountPaise < 100) {
            return res.status(400).json({ message: 'Invalid payment amount' });
        }

        const options = {
            amount: amountPaise,
            currency: 'INR',
            ...(typeof receipt === 'string' && receipt.length <= 40 ? { receipt } : {}),
        };

        const order = await razorpay.orders.create(options);

        res.json({
            success: true,
            order
        });
    } catch (error) {
        console.error('Error creating Razorpay order:', error);
        res.status(500).json({ message: 'Something went wrong', error: error.message });
    }
});

// 2. Verify Payment
router.post('/verify-payment', async (req, res) => {
    try {
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
        if (!razorpay_order_id || !razorpay_payment_id || typeof razorpay_signature !== 'string') {
            return res.status(400).json({ message: 'Missing payment details' });
        }
        if (!process.env.RAZORPAY_KEY_SECRET) {
            return res.status(503).json({ message: 'Payment verification is not configured' });
        }

        const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
            .update(razorpay_order_id + '|' + razorpay_payment_id)
            .digest();
        const supplied = Buffer.from(razorpay_signature, 'hex');
        if (supplied.length !== expected.length || !crypto.timingSafeEqual(expected, supplied)) {
            return res.status(400).json({ success: false, message: 'Invalid signature' });
        }

        // Confirm the transaction with Razorpay rather than trusting checkout data alone.
        const [order, payment] = await Promise.all([
            razorpay.orders.fetch(razorpay_order_id),
            razorpay.payments.fetch(razorpay_payment_id),
        ]);
        if (payment.order_id !== order.id ||
            payment.order_id !== razorpay_order_id ||
            payment.status !== 'captured' ||
            payment.amount !== order.amount ||
            payment.currency !== order.currency) {
            return res.status(400).json({ success: false, message: 'Payment is not captured or does not match the Razorpay order' });
        }

        return res.json({
            success: true,
            message: 'Payment verified successfully',
            data: {
                razorpay_order_id,
                razorpay_payment_id,
                amount: payment.amount,
                currency: payment.currency,
                status: payment.status
            }
        });
    } catch (error) {
        console.error('Error verifying payment:', error.message);
        return res.status(500).json({ message: 'Verification failed' });
    }
});

const { sendEmail } = require('../utils/emailSender'); // Import email sender
const { paymentReceiptTemplate } = require('../utils/emailTemplates'); // Import receipt template

// ... (existing imports)

// 4. Create Payment Link (Admin initiated)
router.post('/create-payment-link', requireAdmin, async (req, res) => {
    try {
        const { type, formData, amount, source } = req.body || {};
        const amountInRupees = Number(amount);
        if (!['student', 'faculty'].includes(type) || !formData ||
            typeof formData.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email) ||
            !Number.isFinite(amountInRupees) || amountInRupees < 1 || amountInRupees > 1000000) {
            return res.status(400).json({ message: 'A valid registration type, email, and amount are required' });
        }

        const Model = type === 'student' ? Student : Faculty;

        // 1. Create Record in DB
        const newRecord = new Model({
            ...formData,
            amount: amountInRupees,
            payment_status: 'PendingLink',
            source: source || 'Peptides'
        });
        await newRecord.save();

        // 2. Create Razorpay Payment Link
        const linkOptions = {
            amount: Math.round(amountInRupees * 100),
            currency: "INR",
            accept_partial: false,
            description: `Registration Fee for ${type}`,
            customer: {
                name: `${formData.firstName} ${formData.lastName}`,
                email: formData.email,
                contact: formData.mobile || formData.phone
            },
            notify: {
                sms: true,
                email: true
            },
            reminder_enable: true,
            notes: {
                record_id: newRecord._id.toString(),
                type: type
            },
            callback_url: `${process.env.CLIENT_URL}/payment-success`, // Redirect here after payment
            callback_method: "get"
        };

        const paymentLink = await razorpay.paymentLink.create(linkOptions);

        // 3. Update Record with Link Details
        newRecord.razorpay_order_id = paymentLink.id; // Using order_id field to store link id for simplicity or add new field
        // Actually, let's use a specific field if schema allows, otherwise map to existing.
        // Schema has razorpay_order_id, razorpay_payment_id. 
        // We'll store link ID in razorpay_order_id for now to track unique ref.
        newRecord.paymentLinkId = paymentLink.id; // If we add this to schema it's better, but let's stick to existing or use mixed.
        // The schema doesn't have paymentLinkId. I will add it dynamically or use razorpay_order_id.
        // Let's use razorpay_order_id for the Link ID as it's a unique identifier string.
        newRecord.razorpay_order_id = paymentLink.id;
        newRecord.shortUrl = paymentLink.short_url; // We might need to save this to show in UI. 
        // Schema doesn't have shortUrl. I probably need to update schema or just return it to UI.
        // I will return it to UI. Saving it would require schema update which I can do if strictly needed.
        // Let's try to update the record with whatever fields we have.

        await newRecord.save();

        res.json({
            success: true,
            message: 'Payment Link Generated',
            short_url: paymentLink.short_url,
            paymentLinkId: paymentLink.id
        });

    } catch (error) {
        console.error('Error creating payment link:', error);
        res.status(500).json({ message: 'Failed to create link', error: error.message });
    }
});

// 5. Sync Payment Status (Admin initiated)
router.post('/sync-payment-status', requireAdmin, async (req, res) => {
    try {
        const { paymentLinkId, type } = req.body || {};
        if (!paymentLinkId) return res.status(400).json({ message: 'paymentLinkId is required' });
        if (type && !['student', 'Student', 'faculty', 'Faculty'].includes(type)) return res.status(400).json({ message: 'Invalid registration type' });

        // If specific ID provided
        if (paymentLinkId) {
            const linkDetails = await razorpay.paymentLink.fetch(paymentLinkId);

            if (linkDetails.status === 'paid') {
                // Update DB
                // We need to find the record. We stored linkId in razorpay_order_id
                // We need to search both collections if type not known, or use type.
                // Find record in either Student or Faculty collection
                let record = null;
                let foundType = type;

                if (type) {
                    const Model = (type === 'student' || type === 'Student') ? Student : Faculty;
                    record = await Model.findOne({ razorpay_order_id: paymentLinkId });
                } else {
                    // Try Student first
                    record = await Student.findOne({ razorpay_order_id: paymentLinkId });
                    foundType = 'student';
                    if (!record) {
                        record = await Faculty.findOne({ razorpay_order_id: paymentLinkId });
                        foundType = 'faculty';
                    }
                }

                if (record && record.payment_status !== 'Paid' && Number(linkDetails.amount_paid) === Math.round(Number(record.amount) * 100)) {
                    record.payment_status = 'Paid';
                    record.razorpay_payment_id = linkDetails.payments[0]?.payment_id; // Get actual payment ID
                    await record.save();

                    // Send Receipt Email
                    const receiptData = {
                        invoiceNo: `PKP${Date.now().toString().slice(-6)}`,
                        date: new Date().toLocaleDateString('en-IN'),
                        recipientName: `${record.firstName} ${record.lastName}`,
                        recipientAddress: record.address || '', // Assuming address field exists
                        itemDescription: `Registration Fee for ${foundType || type || 'registration'}`,
                        amount: record.amount,
                        paymentId: record.razorpay_payment_id
                    };
                    const emailContent = paymentReceiptTemplate(receiptData);

                    await sendEmail(record.email, "Payment Receipt - Peptides Knowledge Park", emailContent);

                    return res.json({ success: true, status: 'paid', message: 'Status updated to Paid' });
                }
            }
            return res.json({ success: true, status: linkDetails.status, message: 'Status synced' });
        }

        // Bulk Sync impl (optional)
        res.json({ success: true, message: 'Sync complete' });

    } catch (error) {
        console.error('Error syncing status:', error);
        res.status(500).json({ message: 'Sync failed', error: error.message });
    }
});

// 3. Get All Payments (For Admin) - Keeping existing logic but ensuring we see PendingLink too
// fetching from Students and Faculty collections where paymentStatus is Paid or exists
router.get('/all', requireAdmin, async (req, res) => {
    try {
        // Fetch Students with payments or links
        const students = await Student.find({
            $or: [
                { razorpay_payment_id: { $exists: true } },
                { payment_status: { $in: ['Paid', 'PendingLink'] } }
            ]
        }).select('firstName lastName email phone amount razorpay_payment_id payment_status createdAt razorpay_order_id');

        // Fetch Faculty with payments or links
        const faculty = await Faculty.find({
            $or: [
                { razorpay_payment_id: { $exists: true } },
                { payment_status: { $in: ['Paid', 'PendingLink'] } }
            ]
        }).select('firstName lastName email phone amount razorpay_payment_id payment_status createdAt razorpay_order_id');

        // Combine and sort
        const payments = [
            ...students.map(s => ({ ...s.toObject(), type: 'student' })), // normalized type lower case
            ...faculty.map(f => ({ ...f.toObject(), type: 'faculty' }))
        ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

        res.json({ success: true, payments });
    } catch (error) {
        console.error('Error fetching payments:', error);
        res.status(500).json({ message: 'Error fetching payments', error: error.message });
    }
});
// 6. Razorpay Webhook Endpoint (For Production Automation)
router.post('/webhook', async (req, res) => {
    try {
        const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
        const signature = req.headers['x-razorpay-signature'];
        if (!secret) {
            console.error('RAZORPAY_WEBHOOK_SECRET is not configured');
            return res.status(503).json({ message: 'Webhook is not configured' });
        }
        if (!Buffer.isBuffer(req.rawBody) || typeof signature !== 'string') {
            return res.status(400).json({ message: 'Raw webhook body and signature are required' });
        }

        const expected = crypto.createHmac('sha256', secret).update(req.rawBody).digest();
        const supplied = Buffer.from(signature, 'hex');
        if (supplied.length !== expected.length || !crypto.timingSafeEqual(expected, supplied)) {
            return res.status(400).json({ message: 'Invalid webhook signature' });
        }

        let event;
        try {
            event = JSON.parse(req.rawBody.toString('utf8'));
        } catch {
            return res.status(400).json({ message: 'Invalid webhook payload' });
        }

        if (event.event === 'payment_link.paid') {
            const paymentLink = event.payload?.payment_link?.entity;
            const linkId = paymentLink?.id;
            const type = paymentLink?.notes?.type;
            if (!linkId || !['student', 'faculty'].includes(type)) {
                return res.status(400).json({ message: 'Webhook payment link metadata is invalid' });
            }

            const Model = type === 'student' ? Student : Faculty;
            const record = await Model.findOne({
                _id: paymentLink.notes.record_id,
                razorpay_order_id: linkId,
            });

            if (record && record.payment_status !== 'Paid') {
                const expectedAmount = Math.round(Number(record.amount) * 100);
                if (!Number.isSafeInteger(expectedAmount) || Number(paymentLink.amount_paid) !== expectedAmount) {
                    return res.status(400).json({ message: 'Paid amount does not match registration amount' });
                }

                record.payment_status = 'Paid';
                const paymentId = event.payload?.payment?.entity?.id;
                if (paymentId) record.razorpay_payment_id = paymentId;
                await record.save();

                const receiptData = {
                    invoiceNo: 'PKP' + Date.now().toString().slice(-6),
                    date: new Date().toLocaleDateString('en-IN'),
                    recipientName: [record.firstName, record.lastName].filter(Boolean).join(' '),
                    recipientAddress: record.address || '',
                    itemDescription: 'Registration Fee for ' + type,
                    amount: record.amount,
                    paymentId: paymentId || linkId,
                    record,
                };
                try {
                    const emailContent = paymentReceiptTemplate(receiptData);
                    await sendEmail(record.email, 'Payment Receipt - Peptides Knowledge Park', emailContent);
                } catch (emailError) {
                    // Payment is already committed; log mail failure without making Razorpay replay it.
                    console.error('Receipt email failed:', emailError.message);
                }
            }
        }

        return res.status(200).json({ status: 'ok' });
    } catch (error) {
        console.error('Webhook processing failed:', error.message);
        return res.status(500).json({ message: 'Webhook processing failed' });
    }
});

module.exports = router;
