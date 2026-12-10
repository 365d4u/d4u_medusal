(function() {
        const container = document.getElementById('myshop-recent-orders-container');
        const toggleBtn = document.getElementById('myshop-recent-orders-toggle');
        const chatBubble = document.getElementById('myshop-chat-bubble');
        const chatBubbleClose = document.getElementById('myshop-chat-bubble-close');
        const chatBtn = document.getElementById('myshop-chat-btn');
        const chatBubbleSessionKey = 'myshopChatBubbleClosed';
        if (!container || !toggleBtn) return;
        function alignChatBubbleTop() {
            if (!chatBubble || !chatBtn) return;
            var btnRect = chatBtn.getBoundingClientRect();
            chatBubble.style.top = Math.round(btnRect.top) + 'px';
            chatBubble.style.bottom = 'auto';
        }
        function isChatBubbleClosed() {
            try {
                return sessionStorage.getItem(chatBubbleSessionKey) === '1';
            } catch(e) {
                return false;
            }
        }
        function closeChatBubble() {
            if (!chatBubble) return;
            chatBubble.classList.remove('show');
            try {
                sessionStorage.setItem(chatBubbleSessionKey, '1');
            } catch(e) {}
        }
        if (chatBubble) {
            if (!isChatBubbleClosed()) {
                var chatDelay = Math.floor(Math.random() * 4001) + 1000;
                setTimeout(function() {
                    alignChatBubbleTop();
                    chatBubble.classList.add('show');
                }, chatDelay);
            }
            if (chatBubbleClose) {
                chatBubbleClose.addEventListener('click', function(e) {
                    e.preventDefault();
                    e.stopPropagation();
                    closeChatBubble();
                });
            }
        }
        function setCollapsed(val) {
            if (val) { container.classList.add('collapsed'); } else { container.classList.remove('collapsed'); }
            try {
                localStorage.setItem('myshopOrdersCollapsed', val ? '1' : '0');
                if (val) {
                    localStorage.setItem('myshopOrdersCollapsedUntil', String(Date.now() + 3 * 60 * 60 * 1000));
                } else {
                    localStorage.removeItem('myshopOrdersCollapsedUntil');
                }
            } catch(e) {}
        }
        function repositionToggle() {
            var rect = container.getBoundingClientRect();
            var btnH = toggleBtn.offsetHeight || 32;
            var top;
            var edgeGap = window.innerWidth <= 768 ? 10 : 20;
            if (container.classList.contains('collapsed') || rect.height === 0) {
                top = Math.max(0, (window.innerHeight || document.documentElement.clientHeight) - 104 - btnH - edgeGap);
            } else {
                top = Math.max(0, rect.top - btnH - edgeGap);
            }
            toggleBtn.style.top = Math.round(top) + 'px';
            toggleBtn.style.bottom = 'auto';
        }
        let collapsedInit = false;
        try {
            var untilStr = localStorage.getItem('myshopOrdersCollapsedUntil');
            var until = untilStr ? Number(untilStr) : 0;
            if (until && Date.now() <= until) {
                collapsedInit = localStorage.getItem('myshopOrdersCollapsed') === '1';
            } else {
                collapsedInit = false;
                localStorage.removeItem('myshopOrdersCollapsed');
                localStorage.removeItem('myshopOrdersCollapsedUntil');
            }
        } catch(e) { collapsedInit = false; }
        setCollapsed(collapsedInit);
        repositionToggle();
        toggleBtn.addEventListener('click', function() { setCollapsed(!container.classList.contains('collapsed')); repositionToggle(); });
        window.addEventListener('resize', function() {
            repositionToggle();
            alignChatBubbleTop();
        });
        const placeholderImg = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSI0MCIgdmlld0JveD0iMCAwIDQwIDQwIj48cmVjdCB3aWR0aD0iNDAiIGhlaWdodD0iNDAiIGZpbGw9IiNlZWVlZWUiLz48dGV4dCB4PSI1MCUiIHk9IjUwJSIgZHk9Ii4zZW0iIGZpbGw9IiM5OTk5OTkiIGZvbnQtc2l6ZT0iMTAiIHRleHQtYW5jaG9yPSJtaWRkbGUiPlByZDwvdGV4dD48L3N2Zz4=';
        let shipments = [];
        let currentIndex = 0;
        function formatRelativeTime(ms) {
            const d = new Date(Number(ms));
            if (isNaN(d.getTime())) return '';
            const diff = Math.max(0, Date.now() - d.getTime());
            const s = Math.floor(diff / 1000);
            if (s < 60) return 'Just now';
            const m = Math.floor(s / 60);
            if (m < 60) return m + (m === 1 ? ' min ago' : ' mins ago');
            const h = Math.floor(m / 60);
            if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
            const dnum = Math.floor(h / 24);
            return dnum + (dnum === 1 ? ' day ago' : ' days ago');
        }
        function cleanUrl(u) {
            if (!u) return '';
            return String(u).replace(/[`\s]+/g, '').trim();
        }
        function maskEmail(email) {
            const s = String(email || '');
            const at = s.indexOf('@');
            if (at > 0) {
                const name = s.slice(0, at);
                const domain = s.slice(at);
                const head = name.slice(0, Math.min(2, name.length));
                const tail = name.length > 2 ? name.slice(-1) : '';
                return head + '***' + tail + domain;
            } else {
                const head = s.slice(0, Math.min(2, s.length));
                const tail = s.length > 2 ? s.slice(-1) : '';
                return head + '***' + tail;
            }
        }
        function showNextShipment() {
            if (!shipments.length) return;
            const shipment = shipments[currentIndex];
            if (container.classList.contains('collapsed')) {
                currentIndex = (currentIndex + 1) % shipments.length;
                const nextDelay = Math.floor(Math.random() * (6000 - 3000 + 1) + 3000);
                setTimeout(showNextShipment, nextDelay);
                return;
            }
            const toast = document.createElement('div');
            toast.className = 'myshop-order-toast';
            const imgSrc = shipment.image || placeholderImg;
            toast.innerHTML = `
                <img src="${imgSrc}" class="myshop-toast-img" alt="Order">
                <div class="myshop-toast-content">
                    <span class="myshop-toast-order-id">Order #${shipment.id}</span>
                    ${shipment.customer && shipment.customer !== 'no email address' ? ('<div class="myshop-toast-customer">Customer: ' + shipment.customer + '</div>') : ''}
                    <span class="myshop-toast-time">${shipment.time}</span>
                </div>
            `;
            container.appendChild(toast);
            repositionToggle();
            while (container.children.length > 1) {
                const oldToast = container.firstElementChild;
                oldToast.remove();
            }
            repositionToggle();
            toast.addEventListener('click', function() {
                var url = "/timeline";
                window.location.href = url;
            });
            setTimeout(() => {
                if (toast.parentElement) {
                    toast.classList.add('hide');
                    setTimeout(() => {
                        if (toast.parentElement) toast.remove();
                    }, 500);
                }
            }, 15000);
            currentIndex = (currentIndex + 1) % shipments.length;
            const nextDelay = Math.floor(Math.random() * (6000 - 3000 + 1) + 3000);
            setTimeout(showNextShipment, nextDelay);
        }
        function mapItems(items) {
            return items.map(function(item) {
                const f = item && item.fields ? item.fields : {};
                const noArr = Array.isArray(f['产品编号']) ? f['产品编号'] : [];
                const id = noArr.length && noArr[0] && noArr[0].text ? String(noArr[0].text).trim() : (item.record_id || '');
                const tField = f['时间'];
                let time = '';
                let ts = null;
                if (typeof tField === 'number' || typeof tField === 'string') {
                    ts = Number(tField);
                } else if (Array.isArray(tField) && tField.length) {
                    ts = Number(tField[0]);
                } else if (tField && Array.isArray(tField.value) && tField.value.length) {
                    ts = Number(tField.value[0]);
                }
                if (!isNaN(ts) && ts > 0) {
                    time = formatRelativeTime(ts);
                }
                const eField = f['邮箱'];
                let emails = [];
                if (eField && Array.isArray(eField.value) && eField.value.length) {
                    for (let i = 0; i < eField.value.length; i++) {
                        const v = eField.value[i];
                        let raw = '';
                        if (v && v.text) {
                            raw = String(v.text).trim();
                        } else if (v && v.link) {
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
                }
                const masked = emails.length ? maskEmail(emails[0]) : 'no email address';
                const media = Array.isArray(f['每日出货素材']) ? f['每日出货素材'] : [];
                let image = '';
                for (let i = 0; i < media.length; i++) {
                    const m = media[i];
                    if (m && m.type === 'image') {
                        image = cleanUrl(m.media_url || m.url || m.tmp_url || '');
                        if (image) break;
                    }
                }
                return { id: id, customer: masked, time: time, image: image };
            }).filter(function(x) { return x.id || x.customer || x.time || x.image; });
        }
        const apiUrl = "/api/catalog?action=feishu_daily_shipments";
        fetch(apiUrl).then(function(r) { return r.json(); }).then(function(d) {
            const items = d && d.data && d.data.data && Array.isArray(d.data.data.items) ? d.data.data.items : [];
            shipments = mapItems(items);
            if (shipments.length) {
                setTimeout(showNextShipment, 2000);
            }
        }).catch(function() {});
    })();
