let orders = [];
    const DEFAULT_POSTER = (function(){
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">'
            + '<rect width="100%" height="100%" fill="#000"/>'
            + '<circle cx="80" cy="80" r="34" fill="#fff"/>'
            + '<path d="M72 64 L72 96 L104 80 Z" fill="#000" stroke="#000" stroke-linejoin="round" stroke-width="4"/>'
            + '</svg>';
        return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
    })();
    function maskEmail(email) {
        if (!email || typeof email !== 'string') return 'no email address';
        const s = email.trim();
        if (!s) return 'no email address';
        function maskOne(e){
            const at = e.indexOf('@');
            if (at <= 0) return e;
            const name = e.slice(0, at);
            const domain = e.slice(at);
            const visible = name.slice(0, 2);
            return visible + '****' + domain;
        }
        if (s.indexOf(',') >= 0) {
            const parts = s.split(',');
            for (let i = 0; i < parts.length; i++) {
                const t = String(parts[i]).trim();
                if (t) return maskOne(t);
            }
            return 'no email address';
        }
        return maskOne(s);
    }
    function getTextField(field) {
        if (!field) return '';
        if (Array.isArray(field)) {
            return field.map(x => (x && (x.text || x.name || ''))).filter(Boolean).join('');
        }
        if (typeof field === 'object' && Array.isArray(field.value)) {
            return field.value.map(x => (x && (x.text || x.name || ''))).filter(Boolean).join('');
        }
        return '';
    }
    function getEmail(field) {
        if (!field || typeof field !== 'object' || !Array.isArray(field.value)) return '';
        const emails = [];
        for (let i = 0; i < field.value.length; i++) {
            const v = field.value[i];
            let raw = '';
            if (v.text) {
                raw = String(v.text).trim();
            } else if (v.link) {
                const m = String(v.link).trim();
                raw = m.startsWith('mailto:') ? m.slice(7) : m;
            }
            if (raw) {
                raw.split(',').forEach(function(part){
                    const t = String(part).trim();
                    if (t) emails.push(t);
                });
            }
        }
        return emails.join(',');
    }
    function getTime(field) {
        let ts = null;
        if (typeof field === 'number' || typeof field === 'string') {
            ts = Number(field);
        } else if (Array.isArray(field)) {
            ts = Number(field[0]);
        } else if (field.value.length > 0) {
            ts = Number(field.value[0]);
        }
        if (!isNaN(ts) && ts > 0) {
            const d = new Date(ts);
            const y = d.getFullYear();
            const m = String(d.getMonth() + 1).padStart(2, '0');
            const da = String(d.getDate()).padStart(2, '0');
            const hh = String(d.getHours()).padStart(2, '0');
            const mm = String(d.getMinutes()).padStart(2, '0');
            return `${y}-${m}-${da} ${hh}:${mm}`;
        }
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, '0');
        const da = String(now.getDate()).padStart(2, '0');
        return `${y}-${m}-${da} 00:00`;
    }
    function mapMedia(arr) {
        const out = [];
        if (Array.isArray(arr)) {
            arr.forEach(it => {
                if (it && it.media_url) {
                    const t = (it.type || '').toLowerCase();
                    const isVideo = t === 'video';
                    const obj = { type: isVideo ? 'video' : 'image', url: it.media_url };
                    if (isVideo) { obj.thumbnail = DEFAULT_POSTER; }
                    out.push(obj);
                }
            });
        }
        return out;
    }
    async function loadData() {
        try {
            const r = await fetch('/api/catalog?action=feishu_daily_shipments', { method: 'GET' });
            const j = await r.json();
            const items = j && j.data && j.data.data && Array.isArray(j.data.data.items) ? j.data.data.items : [];
            orders = items.map(it => {
                const f = it.fields || {};
                const sku = getTextField(f['产品编号']);
                const email = getEmail(f['邮箱']);
                const date = getTime(f['时间']);
                const media = mapMedia(f['每日出货素材']);
                return {
                    id: sku || it.record_id || '',
                    date: date || '',
                    status: media.length ? 'Completed' : 'Processing',
                    statusClass: media.length ? 'status-completed' : 'status-processing',
                    customer: email || '',
                    customerMasked: maskEmail(email || ''),
                    description: '',
                    media: media
                };
            });
        } catch(e) {
            orders = [];
        }
        renderTimeline();
    }
    function renderTimeline() {
        const container = document.getElementById('timeline-container');
        let html = '';
        orders.forEach(order => {
            let mediaHtml = '';
            if (order.media && order.media.length > 0) {
                mediaHtml = '<div class="media-grid">';
                order.media.forEach(item => {
                    const badge = item.type === 'video' ? '<span class="media-badge">Video</span>' : '';
                    // For video type, using thumbnail image for display
                    const imgUrl = item.type === 'video' ? (item.thumbnail || DEFAULT_POSTER) : item.url;
                    mediaHtml += `
                        <div class="media-item" onclick="openPreview('${item.type}', '${item.url}')">
                            <img decoding="async" src="${imgUrl}" alt="Media">
                            ${badge}
                        </div>
                    `;
                });
                mediaHtml += '</div>';
            }
            html += `
                <div class="timeline-item">
                    <div class="timeline-dot"></div>
                    <div class="timeline-content">
                        <div class="order-header">
                            <div>
                                <div class="order-id">${order.id}</div>
                                <div class="order-time">${order.date} ( UTC+8 )</div>
                            </div>
                            <span class="order-status ${order.statusClass}">${order.status}</span>
                        </div>
                        ${order.customerMasked && order.customerMasked !== 'no email address' ? ('<div class="order-desc"><strong>' + order.customerMasked + '</strong></div>') : ''}
                        ${mediaHtml}
                    </div>
                </div>
            `;
        });
        container.innerHTML = html;
    }
    function openPreview(type, url) {
        const modal = document.getElementById('media-modal');
        const container = document.getElementById('modal-content-container');
        modal.style.display = "block";
        document.body.style.overflow = 'hidden'; // Prevent scrolling
        if (type === 'video') {
            container.innerHTML = `<video controls autoplay style="width:100%"><source src="${url}" type="video/mp4">Your browser does not support the video tag.</video>`;
        } else {
            container.innerHTML = `<img decoding="async" src="${url}" alt="Preview">`;
        }
    }
    function closePreview() {
        const modal = document.getElementById('media-modal');
        const container = document.getElementById('modal-content-container');
        modal.style.display = "none";
        container.innerHTML = ''; // Stop video
        document.body.style.overflow = '';
    }
    // Close on clicking outside
    window.onclick = function (event) {
        const modal = document.getElementById('media-modal');
        if (event.target == modal) {
            closePreview();
        }
    }
    // Initialize
    loadData();
