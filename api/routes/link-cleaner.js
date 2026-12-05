(function () {
    'use strict';

    const groups = {
        google: 'gclid gclsrc dclid gbraid wbraid _ga _gl _gac gad gad_source gad_campaignid srsltid',
        meta: 'fbclid fb_action_ids fb_action_types fb_source fb_ref fb_comment_id igsh igshid',
        tiktok: 'ttclid _tt_chain_track _ttp tt_medium tt_content',
        ads: 'msclkid twclid tw_click_id li_fat_id li_sugr yclid epik sccid rdt_cid tblci ob_click_id',
        email: 'mc_cid mc_eid mkt_tok elqtrackid elqtrack vero_conv vero_id _hsenc hsenc _hsmi hsctatracking _kx oly_anon_id oly_enc_id rb_clickid',
        affiliate: 'irclickid irgwc zanpid awc sscid cjevent',
        analytics: '_openstat wickedid sc_cid at_medium at_campaign at_content mtm_campaign mtm_kwd mtm_source mtm_medium pk_campaign pk_kwd piwik_campaign piwik_kwd'
    };
    const flags = {
        google: 'social', meta: 'social', ads: 'social', email: 'other',
        affiliate: 'other', analytics: 'other'
    };
    const exact = new Map(Object.entries(groups).flatMap(([category, names]) =>
        names.split(' ').map(name => [name, { category, flag: flags[category] || 'social' }])
    ));
    const contextual = [
        {
            host: /(?:^|\.)tiktok\.com$/,
            category: 'tiktok',
            names: new Set('is_from_webapp sender_device sender_web_id web_id is_copy_url u_code ugbiz_name share_app_id sharer_language share_author_id social_sharing _r _d _t from_webapp sender_type enter_from previous_page from_page'.split(' '))
        },
        {
            host: /(?:^|\.)youtube\.com$|(?:^|\.)youtu\.be$/,
            category: 'youtube',
            names: new Set('si feature pp embeds_referring_euri embeds_referring_origin source_ve_path'.split(' '))
        },
        {
            host: /(?:^|\.)amazon\.(?:com|de|co\.uk|fr|it|es|nl|se|pl|ca|com\.au|co\.jp|in|com\.br|com\.mx|sg|ae|sa|com\.tr|com\.be|ie|eg|cn)$/,
            path: /^\/(?:[^/]+\/)?(?:dp|gp\/product)\/[a-z0-9]{10}(?:\/|$)/i,
            category: 'amazon',
            names: new Set(['tag', 'ref', 'linkcode', 'linkid']),
            prefix: /^(?:pf_rd_|pd_rd_|ref_|__mk_)/
        }
    ];
    const protectedNames = new Set('id source token session code state redirect_uri access_token client_id response_type scope v t list index start end smid psc'.split(' '));
    const candidatePatterns = {
        affiliate: /^(?:affiliate(?:_id)?|aff_[a-z0-9_]+|partner_id)$/,
        attribution: /^(?:ref|referrer|rid|click_?id|source_id)$/,
        session: /^session_?id$/,
        identity: /^(?:visitor_?id|device_id|uid|uuid)$/,
        advertising: /^(?:campaign_id|ad_id|pixel_id|campaign_[a-z0-9_]+)$/,
        analytics: /^(?:tracking|tracker|analytics)_[a-z0-9_]+$/
    };
    const signed = /^(?:sig|signature|hmac|hash|policy|key-pair-id|x-amz-.*|x-goog-.*|oauth_signature|samlrequest|samlresponse|relaystate)$/;
    const destinations = new Set(['url', 'redirect', 'redirect_url', 'redirect_to', 'destination', 'target', 'next', 'continue', 'u']);
    const MAX_LENGTH = 4096;
    const MAX_DEPTH = 3;
    const MAX_ENCODING_LAYERS = 4;
    const invalidLink = 'Provide an absolute HTTP or HTTPS URL without credentials, up to 4096 characters.';

    function decode(value) {
        try {
            return decodeURIComponent(value.replace(/\+/g, ' '));
        } catch {
            return null;
        }
    }

    function decodeName(raw) {
        let decoded = decode(raw);
        if (decoded === null) return null;
        for (let layer = 1; layer < MAX_ENCODING_LAYERS && /%[0-9a-f]{2}/i.test(decoded); layer++) {
            const next = decode(decoded);
            if (next === null || next === decoded) break;
            decoded = next;
        }
        return decoded;
    }

    function decodeDestination(raw) {
        let value = raw;
        for (let layers = 0; layers <= MAX_ENCODING_LAYERS; layers++) {
            if (/^https?:\/\//i.test(value)) return { value, layers };
            const next = decode(value);
            if (next === null || next === value) break;
            value = next;
        }
        return null;
    }

    function parse(raw) {
        if (typeof raw !== 'string' || raw.length > MAX_LENGTH ||
            !/^https?:\/\/[^/]/i.test(raw) || /[\u0000-\u0020\u007f\uD800-\uDFFF\\]/u.test(raw)) throw new Error(invalidLink);
        const url = new URL(raw);
        if (url.username || url.password || /^[^/]+\/\/[^/?#]*@/.test(raw)) throw new Error(invalidLink);
        return url;
    }

    function cleanLink(raw, options, { recursive = true } = {}) {
        const removed = new Map();
        const candidates = new Map();
        const categories = new Map();
        const retained = [];
        const protectedUrls = [];
        let occurrences = 0;

        function visit(input, url, depth, protectedAncestor = false) {
            const hash = input.indexOf('#');
            const beforeHash = hash < 0 ? input : input.slice(0, hash);
            const query = beforeHash.indexOf('?');
            if (query < 0) return input;
            const pairs = beforeHash.slice(query + 1).split('&').map(pair => {
                const separator = pair.indexOf('=');
                const name = decodeName(separator < 0 ? pair : pair.slice(0, separator));
                const key = name && /^[\x21-\x7e]+$/.test(name) ? name.toLowerCase() : undefined;
                return { pair, name, key, separator };
            });
            const signatureParameters = [...new Set(pairs.filter(({ key }) => key && signed.test(key)).map(({ name }) => name))];
            const protectedHere = signatureParameters.length > 0;
            if (protectedHere) protectedUrls.push({ depth, parameters: signatureParameters });
            const protectedUrl = protectedAncestor || protectedHere;
            const host = url.hostname.toLowerCase().replace(/\.$/, '');
            const rules = contextual.filter(rule => rule.host.test(host) && (!rule.path || rule.path.test(url.pathname)));
            const kept = [];
            let changed = false;
            for (const { pair, name, key, separator } of pairs) {
                let rule;
                if (key && !protectedNames.has(key)) {
                    const contextualRule = rules.find(item => item.names.has(key) || item.prefix?.test(key));
                    if (contextualRule) rule = { category: contextualRule.category, flag: contextualRule.category };
                    else if (/^utm_[a-z_]+$/.test(key)) rule = { category: 'utm', flag: 'utm' };
                    else if (/^_gac_ua-[0-9-]+$/.test(key)) rule = { category: 'google', flag: 'social' };
                    else rule = exact.get(key);
                }
                if (rule && protectedUrl) {
                    retained.push({ name, category: rule.category, depth, reason: protectedHere ? 'signed_url' : 'signed_ancestor' });
                } else if (rule && (!options || options[rule.flag])) {
                    if (!removed.has(name)) removed.set(name, rule.category);
                    occurrences++;
                    changed = true;
                    continue;
                }
                if (!rule && key && !candidates.has(name)) {
                    const match = Object.entries(candidatePatterns).find(([, pattern]) => pattern.test(key));
                    if (match) candidates.set(name, match[0]);
                }
                if (recursive && depth < MAX_DEPTH && separator >= 0 && destinations.has(key)) {
                    const destination = decodeDestination(pair.slice(separator + 1));
                    if (destination) {
                        const { value, layers } = destination;
                        let parsed;
                        try { parsed = parse(value); } catch { /* Preserve malformed destinations. */ }
                        if (parsed) {
                            const cleaned = visit(value, parsed, depth + 1, protectedUrl);
                            if (cleaned !== value) {
                                let encoded = cleaned;
                                for (let layer = 0; layer < layers; layer++) encoded = encodeURIComponent(encoded);
                                kept.push(pair.slice(0, separator + 1) + encoded);
                                changed = true;
                                continue;
                            }
                        }
                    }
                }
                kept.push(pair);
            }
            if (protectedUrl || !changed) return input;
            const remaining = kept.join('&');
            return beforeHash.slice(0, query) + (remaining ? '?' + remaining : '') + (hash < 0 ? '' : input.slice(hash));
        }

        const url = visit(raw, parse(raw), 0);
        for (const category of removed.values()) {
            categories.set(category, (categories.get(category) || 0) + 1);
        }
        return {
            url,
            removed: [...removed.keys()],
            stats: { total: removed.size, categories: Object.fromEntries(categories), occurrences },
            candidates: [...candidates.keys()],
            candidate_details: Array.from(candidates, ([name, category]) => ({ name, category })),
            ...(protectedUrls.length ? { protected_urls: protectedUrls, retained } : {})
        };
    }

    const api = { cleanLink, invalidLink };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else globalThis.DiscToolsLinkCleaner = api;
})();
