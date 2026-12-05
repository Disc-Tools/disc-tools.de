export async function loadAnnouncementNotifications(notifications) {
    const notificationList = document.getElementById('announcement-notification-list');
    const markAll = document.getElementById('announcement-mark-all');
    const summary = notifications.querySelector('summary');
    const badge = document.createElement('span');
    badge.className = 'announcement-notification-count';
    badge.setAttribute('aria-hidden', 'true');
    badge.hidden = true;
    summary.append(badge);
    const storageKey = 'disc-tools-announcements-read';
    let announcementIds = [];

    function savedRead() {
        try {
            const value = JSON.parse(localStorage.getItem(storageKey));
            return new Set(Array.isArray(value) ? value.filter(id => typeof id === 'string') : []);
        } catch {
            return new Set();
        }
    }

    let read = savedRead();

    function textElement(tag, text) {
        const element = document.createElement(tag);
        element.textContent = text;
        return element;
    }

    function updateReadState() {
        for (const button of notificationList.querySelectorAll('[data-mark-read]')) {
            const isRead = read.has(button.dataset.markRead);
            button.textContent = isRead ? 'Read' : 'Mark as read';
            button.setAttribute('aria-disabled', String(isRead));
        }
        const unread = announcementIds.filter(id => !read.has(id)).length;
        badge.hidden = unread === 0;
        badge.textContent = unread > 99 ? '99+' : String(unread);
        summary.setAttribute('aria-label', unread ? `Announcement notifications, ${unread} unread` : 'Announcement notifications');
        markAll.setAttribute('aria-disabled', String(unread === 0));
    }

    function markRead(ids) {
        read = new Set([...read, ...savedRead(), ...ids]);
        try {
            localStorage.setItem(storageKey, JSON.stringify([...read]));
        } catch {
            // Keep the read state for this visit if storage is unavailable.
        }
        updateReadState();
    }

    function showNotifications(entries) {
        const latest = [...entries].sort((a, b) =>
            (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0)
        ).slice(0, 3);
        announcementIds = entries.map(entry => String(entry.id));
        notificationList.replaceChildren(...latest.map(entry => {
            const item = document.createElement('li');
            const link = textElement('a', entry.title || 'Untitled');
            link.href = '/announcements/' + encodeURIComponent(entry.id);
            const button = textElement('button', 'Mark as read');
            button.type = 'button';
            button.dataset.markRead = String(entry.id);
            button.addEventListener('click', () => {
                if (!read.has(button.dataset.markRead)) markRead([button.dataset.markRead]);
            });
            item.append(link, button);
            return item;
        }));
        if (!latest.length) notificationList.append(textElement('li', 'No announcements yet.'));
        updateReadState();
    }

    markAll.addEventListener('click', () => {
        if (announcementIds.some(id => !read.has(id))) markRead(announcementIds);
    });
    window.addEventListener('storage', event => {
        if (event.key !== storageKey) return;
        read = savedRead();
        updateReadState();
    });

    try {
        const response = await fetch('/api/announcements', { signal: AbortSignal.timeout(6000) });
        if (!response.ok) throw new Error('Announcements unavailable');
        const data = await response.json();
        const entries = data.filter(entry => /^[A-Za-z0-9_-]{1,80}$/.test(String(entry.id)));
        showNotifications(entries);
    } catch {
        notificationList.replaceChildren(textElement('li', 'Could not load announcements.'));
    }
}
