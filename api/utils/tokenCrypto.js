const crypto = require('crypto');
// AES-256-GCM encryption for refresh tokens at rest.
// Format: enc:v1:<iv b64url>:<tag b64url>:<ciphertext b64url>
// Key: TOKEN_ENCRYPTION_KEY env, 32 bytes base64 or 64-char hex.
// Without a key, encryptToken is a no-op (plaintext) so deploys never break;
// decryptToken passes through legacy plaintext values unchanged.
function loadKey() {
    const raw = process.env.TOKEN_ENCRYPTION_KEY;
    if (!raw) return null;
    let key = null;
    if (/^[0-9a-fA-F]{64}$/.test(raw.trim())) key = Buffer.from(raw.trim(), 'hex');
    else { try { key = Buffer.from(raw.trim(), 'base64'); } catch { key = null; } }
    return key && key.length === 32 ? key : null;
}
function encryptToken(value) {
    if (!value || typeof value !== 'string' || value.startsWith('enc:v1:')) return value;
    const key = loadKey();
    if (!key) return value;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `enc:v1:${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${ct.toString('base64url')}`;
}
function decryptToken(value) {
    if (!value || typeof value !== 'string' || !value.startsWith('enc:v1:')) return value;
    const key = loadKey();
    if (!key) return null;
    try {
        const [, , iv, tag, ct] = value.split(':');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
        decipher.setAuthTag(Buffer.from(tag, 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
    } catch { return null; }
}
module.exports = { encryptToken, decryptToken };
