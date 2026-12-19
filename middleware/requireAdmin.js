const crypto = require('crypto');

function requireAdmin(req, res, next) {
    const expected = process.env.ADMIN_API_KEY || '';
    const supplied = req.get('x-admin-key') || '';
    const expectedBuffer = Buffer.from(expected);
    const suppliedBuffer = Buffer.from(supplied);

    if (!expected) {
        return res.status(503).json({ message: 'Admin API is not configured' });
    }
    if (expectedBuffer.length !== suppliedBuffer.length ||
        !crypto.timingSafeEqual(expectedBuffer, suppliedBuffer)) {
        return res.status(401).json({ message: 'Unauthorized' });
    }
    return next();
}

module.exports = requireAdmin;
