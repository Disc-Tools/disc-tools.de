const { isIP } = require('node:net');

function getClientIp(req) {
    const ip = String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    return isIP(ip) ? ip : 'unknown';
}

function ipv6Prefix(ip) {
    if (isIP(ip) !== 6) return ip;
    const address = ip.split('%')[0];
    const halves = address.split('::');
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
    const parts = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
    const bytes = [];
    for (let i = 0; i < 4; i++) {
        const value = parseInt(parts[i] || '0', 16) || 0;
        bytes.push(value >> 8, value & 0xff);
    }
    return 'v6:' + bytes.map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function getIpPrefix(ip) {
    return ipv6Prefix(ip);
}

function getRateLimitKey(req) {
    return getIpPrefix(getClientIp(req));
}

module.exports = { getClientIp, getIpPrefix, getRateLimitKey };
