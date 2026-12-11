const { isIP } = require('node:net');

function getClientIp(req) {
    const peer = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    if (peer === '127.0.0.1' || peer === '::1') {
        const proxyIp = String(req.headers['x-real-ip'] || '').trim();
        if (isIP(proxyIp)) return proxyIp;
    }
    return isIP(peer) ? peer : 'unknown';
}

module.exports = getClientIp;
