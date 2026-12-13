/* Daily example member: fill .hint-example[data-example-user] buttons with a
   real Disc-Tools community member ID. Each tool gets a different member,
   rotating once a day (Berlin midnight). The static ID in the HTML stays
   as fallback if this fails. */
(function () {
    'use strict';
    var els = document.querySelectorAll('.hint-example[data-example-user]');
    if (!els.length) return;
    var match = window.location.pathname.match(/\/tools\/([a-z0-9-]+)\/?/);
    var tool = match ? match[1] : '';
    fetch('/api/example-member' + (tool ? '?tool=' + encodeURIComponent(tool) : ''), { cache: 'default' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
            if (!data) return;
            var pick = data.tools ? (data.tools[tool] || {}) : data;
            Array.prototype.forEach.call(els, function (el) {
                var id = el.getAttribute('data-example-user') === '2' ? pick.userId2 : pick.userId;
                if (/^\d{17,20}$/.test(id || '')) {
                    el.setAttribute('data-id', id);
                    el.textContent = id;
                }
            });
        })
        .catch(function () { /* keep static fallback */ });
})();
