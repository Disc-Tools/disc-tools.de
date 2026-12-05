const assert = require('node:assert/strict');
const { test } = require('node:test');
const { cleanLink } = require('../routes/link-cleaner');

test('preserves ambiguous identifiers from the sample', () => {
    const input = 'https://example.com/?utm_source=test&fbclid=123&gclid=456&msclkid=789&ttclid=abc&twclid=xyz&li_fat_id=123&_ga=456&_gl=789&mc_cid=abc&mc_eid=def&session_id=123&visitor_id=456&campaign_id=789&ad_id=123&pixel_id=456';
    const result = cleanLink(input);
    assert.equal(result.url, 'https://example.com/?session_id=123&visitor_id=456&campaign_id=789&ad_id=123&pixel_id=456');
    assert.equal(result.stats.total, 11);
    assert.equal(result.stats.categories.google, 3);
    assert.deepEqual(result.candidates, ['session_id', 'visitor_id', 'campaign_id', 'ad_id', 'pixel_id']);
});

test('handles 100 mixed-case, encoded, duplicate and empty tracking keys', () => {
    const query = ['UTM_SOURCE', '%66bclid=', 'gclid=1', 'gclid=2'].join('&');
    const result = cleanLink('https://example.com/?' + Array(25).fill(query).join('&') + '&q=a%20b&x=~#route?utm_source=keep');
    assert.equal(result.url, 'https://example.com/?q=a%20b&x=~#route?utm_source=keep');
    assert.equal(result.stats.total, 3);
    assert.equal(result.stats.occurrences, 100);
    assert.deepEqual(result.removed, ['UTM_SOURCE', 'fbclid', 'gclid']);
});

test('cleans two levels of encoded URLs and preserves fragments', () => {
    const dest = 'https://example.org/?id=5&utm_source=test#anchor';
    const redirect = 'https://example.net/?next=' + encodeURIComponent(dest) + '&mc_cid=abc';
    const result = cleanLink('https://example.com/?url=' + encodeURIComponent(encodeURIComponent(redirect)));
    const middle = new URL(decodeURIComponent(new URL(result.url).searchParams.get('url')));
    assert.equal(middle.searchParams.get('next'), 'https://example.org/?id=5#anchor');
    assert.deepEqual(result.removed, ['utm_source', 'mc_cid']);
});

test('protects signed URLs and OAuth destinations', () => {
    for (const url of [
        'https://example.com/?X-Amz-Signature=abc&utm_source=test',
        'https://example.com/?redirect_uri=https%3A%2F%2Fexample.org%2F%3Futm_source%3Dx&state=123'
    ]) assert.equal(cleanLink(url).url, url);
});

test('limits platform rules to the correct host and product context', () => {
    assert.equal(cleanLink('https://youtu.be/123?si=test&t=15').url, 'https://youtu.be/123?t=15');
    assert.equal(cleanLink('https://youtube.com.evil.test/?si=test').removed.length, 0);
    assert.equal(cleanLink('https://amazon.de/dp/B0C1234567?tag=track&ref=share&smid=seller').url, 'https://amazon.de/dp/B0C1234567?smid=seller');
    assert.equal(cleanLink('https://amazon.de/search?ref=product').removed.length, 0);
    assert.equal(cleanLink('https://www.tiktok.com/video?web_id=123&source=video').url, 'https://www.tiktok.com/video?source=video');
    assert.equal(cleanLink('https://youtu.be/123?si=test&gclid=x', { social: true }).url, 'https://youtu.be/123?si=test');
});

test('preserves non-tracking URLs, international names and IP literals', () => {
    for (const url of ['https://bébé.example/path?foo=%2B#end', 'https://[2001:db8::1]:8443/path', 'http://192.0.2.10/?a&b=&a=1']) {
        assert.equal(cleanLink(url).url, url);
        assert.equal(cleanLink(url + (url.includes('#') ? '' : url.includes('?') ? '&' : '?') + (url.includes('#') ? '' : 'utm_source=x')).removed.length, url.includes('#') ? 0 : 1);
    }
});

test('rejects malformed, unsafe and oversized URLs', () => {
    for (const url of ['ftp://example.com', 'javascript:alert(1)', 'https://[::1', 'https://user:pw@example.com', 'https://@example.com', 'https:///example.com', 'https://host\\test', 'https://example.com/\n', 'https://example.com/?q=' + 'x'.repeat(4096)]) {
        assert.throws(() => cleanLink(url));
    }
});

test('recursive cleaning can be disabled independently of tracker categories', () => {
    const destination = encodeURIComponent('https://example.net/?gclid=1');
    const input = 'https://example.com/?next=' + destination + '&utm_source=share';
    assert.equal(cleanLink(input, undefined, { recursive: false }).url, 'https://example.com/?next=' + destination);
    assert.equal(new URL(cleanLink(input).url).searchParams.get('next'), 'https://example.net/');
});

test('classifies ambiguous names and validates statistics against removed', () => {
    const result = cleanLink('https://example.com/?gclid=1&gclid=2&fbclid=&session_id=1&aff_sub3=2&tracker_ref=3&ad_id=4');
    assert.deepEqual(result.candidate_details, [
        { name: 'session_id', category: 'session' },
        { name: 'aff_sub3', category: 'affiliate' },
        { name: 'tracker_ref', category: 'analytics' },
        { name: 'ad_id', category: 'advertising' }
    ]);
    assert.equal(result.stats.total, result.removed.length);
    assert.equal(Object.values(result.stats.categories).reduce((sum, count) => sum + count, 0), result.removed.length);
    assert.equal(result.stats.occurrences, 3);
});

test('cleans every in-scope level and preserves session identifiers and depth-four trackers', () => {
    let url = 'https://example.net/?gclid=below-limit&session_id=KEEP789';
    for (let level = 3; level >= 0; level--) {
        url = 'https://example.net/?gclid=' + level + '&utm_source=share&session_id=KEEP789&next=' + encodeURIComponent(url);
    }

    const result = cleanLink(url);
    let current = new URL(result.url);
    for (let level = 0; level <= 3; level++) {
        assert.equal(current.searchParams.has('gclid'), false);
        assert.equal(current.searchParams.has('utm_source'), false);
        assert.equal(current.searchParams.get('session_id'), 'KEEP789');
        current = new URL(current.searchParams.get('next'));
    }
    assert.equal(current.searchParams.get('gclid'), 'below-limit');
    assert.deepEqual(result.candidate_details, [{ name: 'session_id', category: 'session' }]);
    assert.deepEqual(result.stats, { total: 2, occurrences: 8, categories: { google: 1, utm: 1 } });
    assert.deepEqual(result.removed, ['gclid', 'utm_source']);
});

test('cleans multiply encoded destinations and tracker names while preserving encoding layers', () => {
    function wrap(value, layers) {
        for (let layer = 0; layer < layers; layer++) value = encodeURIComponent(value);
        return value;
    }
    const nested = 'https://bücher.example/?%252566bclid=1&q=%F0%9F%98%80#résumé';
    const clean = 'https://bücher.example/?q=%F0%9F%98%80#résumé';
    for (const layers of [1, 2, 3, 4]) {
        const result = cleanLink('https://example.net/?next=' + wrap(nested, layers));
        assert.equal(result.url, 'https://example.net/?next=' + wrap(clean, layers));
        assert.deepEqual(result.removed, ['fbclid']);
    }
    const tooDeep = 'https://example.net/?next=' + wrap(nested, 5);
    assert.equal(cleanLink(tooDeep).url, tooDeep);
});

test('preserves literal Unicode, confusable keys and invalid encodings', () => {
    const raw = 'https://bücher.example/😀?utm_source=1&utm_sourcе=2&tracKing_id=3&q=%E0%A4%A&caf%C3%A9=✅#片段';
    const result = cleanLink(raw);
    assert.equal(result.url, raw.replace('utm_source=1&', ''));
    assert.equal(result.candidates.length, 0);
    assert.throws(() => cleanLink('https://example.net/?next=\ud800'));
});

test('preserves prototype-like query names and protects encoded signatures', () => {
    const raw = 'https://example.net/?__proto__=keep&constructor=ok&prototype=123&toString=stay&%255F%255Fproto%255F%255F=x&utm_source=test';
    const result = cleanLink(raw);
    assert.equal(result.url, raw.replace('&utm_source=test', ''));
    assert.deepEqual(result.stats.categories, { utm: 1 });
    assert.equal(Object.getPrototypeOf(result.stats.categories), Object.prototype);
    assert.deepEqual(result.candidates, []);
    const signed = 'https://example.net/?%2573ig=keep&utm_source=test';
    assert.equal(cleanLink(signed).url, signed);
});

test('preserves the original encoding in a literal nested URL', () => {
    const input = 'https://example.net/?target=https://example.org/a%20b?utm_source=test';
    assert.equal(cleanLink(input).url, 'https://example.net/?target=https://example.org/a%20b');
});

test('reports all six trackers in the signed example without modifying signed bytes', () => {
    const input = 'https://example.test/?signature=x&sig=y&token=z&expires=123&utm_source=s&gclid=g&utm_medium=m&fbclid=f&ttclid=t&utm_campaign=c#original';
    const result = cleanLink(input);
    assert.equal(result.url, input);
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.stats, { total: 0, categories: {}, occurrences: 0 });
    assert.deepEqual(result.protected_urls, [{ depth: 0, parameters: ['signature', 'sig'] }]);
    assert.deepEqual(result.retained.map(item => item.name), ['utm_source', 'gclid', 'utm_medium', 'fbclid', 'ttclid', 'utm_campaign']);
    assert.ok(result.retained.every(item => item.reason === 'signed_url' && item.depth === 0));
});

test('reports encoded signature markers even when there are no trackers', () => {
    const input = 'https://example.test/?%2573ig=S%2b%2f&token=Q&expires=123&id=7';
    const result = cleanLink(input);
    assert.equal(result.url, input);
    assert.deepEqual(result.retained, []);
    assert.deepEqual(result.protected_urls, [{ depth: 0, parameters: ['sig'] }]);
});

test('inspects but does not rewrite a nested target inside a signed parent', () => {
    const destination = 'https://example.test/?utm_source=a&id=7';
    const input = 'https://example.test/?signature=x&next=' + encodeURIComponent(destination);
    const result = cleanLink(input);
    assert.equal(result.url, input);
    assert.deepEqual(result.retained, [{ name: 'utm_source', category: 'utm', depth: 1, reason: 'signed_ancestor' }]);
    assert.deepEqual(result.removed, []);
    assert.deepEqual(cleanLink(input, undefined, { recursive: false }).retained, []);
});

test('cleans unsigned surroundings but preserves a signed nested value verbatim', () => {
    const signed = encodeURIComponent('https://example.test/?sig=S%2f&utm_source=a');
    const unsigned = encodeURIComponent('https://example.test/?gclid=x&id=7');
    const input = 'https://example.test/?next=' + signed + '&target=' + unsigned + '&utm_source=outer';
    const result = cleanLink(input);
    assert.equal(result.url, 'https://example.test/?next=' + signed + '&target=' + encodeURIComponent('https://example.test/?id=7'));
    assert.deepEqual(result.removed, ['gclid', 'utm_source']);
    assert.deepEqual(result.retained, [{ name: 'utm_source', category: 'utm', depth: 1, reason: 'signed_url' }]);
    assert.deepEqual(result.protected_urls, [{ depth: 1, parameters: ['sig'] }]);
});
