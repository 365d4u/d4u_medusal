(function () {
        function getEmailFromUrl() {
            var params = new URLSearchParams(window.location.search);
            var email = params.get('email') || '';
            if (email) return email;
            var parts = window.location.pathname.split('/').filter(function (p) { return p; });
            if (parts.length >= 2 && parts[parts.length - 2].toLowerCase() === 'order-preview') {
                return decodeURIComponent(parts[parts.length - 1] || '');
            }
            return '';
        }
        function cleanUrl(u) {
            if (!u) return '';
            var s = String(u).trim();
            s = s.replace(/^`+|`+$/g, '');
            s = s.replace(/^"+|"+$/g, '');
            s = s.replace(/^'+|'+$/g, '');
            return s;
        }
        function selectMedia(product) {
            var mediaUrl = '';
            var mediaType = 'image';
            var productPic = product['PRODUCT PIC'];
            var refPic = product['REFERENCE PIC'];
            if (productPic) {
                if (Array.isArray(productPic)) {
                    if (productPic[0]) {
                        if (typeof productPic[0] === 'string') {
                            mediaUrl = productPic[0];
                        } else if (productPic[0].url) {
                            mediaUrl = productPic[0].url;
                            if (productPic[0].type) {
                                mediaType = productPic[0].type;
                            }
                        }
                    }
                } else if (typeof productPic === 'string') {
                    mediaUrl = productPic;
                }
            }
            if (!mediaUrl && refPic) {
                if (Array.isArray(refPic) && refPic[0] && refPic[0].url) {
                    mediaUrl = refPic[0].url;
                    if (refPic[0].type) {
                        mediaType = refPic[0].type;
                    }
                }
            }
            if (typeof mediaUrl === 'string' && mediaUrl) {
                mediaUrl = cleanUrl(mediaUrl);
                if (mediaType === 'image') {
                    var ext = (mediaUrl.split('?')[0].split('.').pop() || '').toLowerCase();
                    if (['mp4', 'webm', 'ogg', 'mov'].indexOf(ext) !== -1) {
                        mediaType = 'video';
                    }
                }
            }
            return { url: mediaUrl, type: mediaType };
        }
        function formatMoney(value) {
            if (value === null || value === undefined) return '0';
            var s = String(value).trim();
            if (!s) return '0';
            return s;
        }
        function buildOrderItem(product, email) {
            var item = document.createElement('div');
            item.className = 'order1-item';
            var media = selectMedia(product);
            if (media.url) {
                if (media.type === 'video') {
                    var v = document.createElement('video');
                    v.src = media.url;
                    v.className = 'order1-img';
                    v.muted = true;
                    v.loop = true;
                    v.playsInline = true;
                    item.appendChild(v);
                } else {
                    var img = document.createElement('img');
                    img.src = media.url;
                    img.className = 'order1-img';
                    item.appendChild(img);
                }
            } else {
                var ph = document.createElement('div');
                ph.className = 'order1-img-placeholder';
                ph.textContent = 'No Image';
                item.appendChild(ph);
            }
            var info = document.createElement('div');
            info.className = 'order1-info';
            var headerRow = document.createElement('div');
            headerRow.className = 'order1-header-row';
            var idSpan = document.createElement('span');
            idSpan.className = 'order1-id';
            idSpan.textContent = product.ID || '-';
            headerRow.appendChild(idSpan);
            var customerId = product['Customer ID'] || product['CUSTOMER ID'] || '';
            if (customerId) {
                var cid = document.createElement('span');
                cid.className = 'order1-customer-id';
                cid.textContent = customerId;
                headerRow.appendChild(cid);
            }
            info.appendChild(headerRow);
            if (product['PRODUCT NAME']) {
                var nameRow = document.createElement('div');
                nameRow.className = 'order1-row';
                nameRow.textContent = product['PRODUCT NAME'];
                info.appendChild(nameRow);
            }
            if (product['FIRST DEPOSIT TIME']) {
                var fdRow = document.createElement('div');
                fdRow.className = 'order1-row';
                fdRow.innerHTML = '<span class="order1-status-label">First Deposit:</span>' + product['FIRST DEPOSIT TIME'];
                info.appendChild(fdRow);
            }
            if (product['Finish Time']) {
                var ftRow = document.createElement('div');
                ftRow.className = 'order1-row';
                ftRow.innerHTML = '<span class="order1-status-label">Finish Time:</span>' + product['Finish Time'];
                info.appendChild(ftRow);
            }
            if (product['STATU_TS']) {
                var stRow = document.createElement('div');
                stRow.className = 'order1-row';
                stRow.innerHTML = '<span class="order1-status-label">Status:</span>' + product['STATU_TS'];
                info.appendChild(stRow);
            }
            var priceRow = document.createElement('div');
            priceRow.className = 'order1-price-row';
            var total = formatMoney(product['TOTAL PRICE']);
            var paid = formatMoney(product['ALREADY PAID']);
            priceRow.innerHTML =
                '<span class="order1-price-label">Total:</span><strong>' + total + '</strong>' +
                '<span style="margin: 0 8px; color: #ddd;">|</span>' +
                '<span class="order1-price-label">Paid:</span><strong>' + paid + '</strong>';
            info.appendChild(priceRow);
            if (product['PAYMENT']) {
                var payRow = document.createElement('div');
                payRow.className = 'order1-row';
                payRow.textContent = product['PAYMENT'];
                info.appendChild(payRow);
            }
            if (product['gift_expire_date']) {
                var geRow = document.createElement('div');
                geRow.className = 'order1-row';
                geRow.innerHTML = '<span class="order1-status-label">Gift Expire Date:</span>' + product['gift_expire_date'];
                info.appendChild(geRow);
            }
            if (product['gift_is_expired']) {
                var giRow = document.createElement('div');
                giRow.className = 'order1-row';
                var giVal = product['gift_is_expired'];
                if (giVal === '已过期') {
                    giVal = 'gift is expired';
                }
                giRow.innerHTML = '<span class="order1-status-label">Gift Status:</span>' + giVal;
                info.appendChild(giRow);
            }
            if (product['STATU_IS']) {
                var statusPill = document.createElement('div');
                statusPill.className = 'order1-status';
                statusPill.textContent = product['STATU_IS'];
                info.appendChild(statusPill);
            }
            var action = document.createElement('div');
            action.className = 'order1-action';
            var chatBtn = document.createElement('button');
            chatBtn.type = 'button';
            chatBtn.className = 'order1-chat-btn';
            chatBtn.textContent = 'Get Update';
            chatBtn.disabled = true;
            action.appendChild(chatBtn);
            var hasMediaGroup =
                (Array.isArray(product['flat_design']) && product['flat_design'].length > 0) ||
                (Array.isArray(product['3d_design']) && product['3d_design'].length > 0) ||
                (Array.isArray(product['wax_mold']) && product['wax_mold'].length > 0) ||
                (Array.isArray(product['silver_mold']) && product['silver_mold'].length > 0) ||
                (Array.isArray(product['polish_mold']) && product['polish_mold'].length > 0) ||
                (Array.isArray(product['finished_image']) && product['finished_image'].length > 0) ||
                (Array.isArray(product['extra_shot']) && product['extra_shot'].length > 0);
            if (hasMediaGroup) {
                var flatPending = product['flat_confirm'] === '待确认';
                var threedPending = product['3d_confirm'] === '待确认';
                var btnText = 'View More';
                var highlight = false;
                if (flatPending && threedPending) {
                    btnText = 'New flat & 3D design';
                    highlight = true;
                } else if (flatPending) {
                    btnText = 'New flat design';
                    highlight = true;
                } else if (threedPending) {
                    btnText = 'New 3D design';
                    highlight = true;
                }
                var mediaBtn = document.createElement('button');
                mediaBtn.type = 'button';
                mediaBtn.className = 'order1-media-btn' + (highlight ? ' order1-media-btn--highlight' : '');
                mediaBtn.textContent = btnText;
                mediaBtn.setAttribute('data-order-id', product.ID || '');
                action.appendChild(mediaBtn);
            }
            info.appendChild(action);
            item.appendChild(info);
            return item;
        }
        function renderOrders(email, products) {
            var titleWrap = document.getElementById('order1-result-title');
            var emailSpan = document.getElementById('order1-email');
            var statusEl = document.getElementById('order1-status');
            var listEl = document.getElementById('order1-list');
            var emptyEl = document.getElementById('order1-empty');
            if (email && titleWrap && emailSpan) {
                emailSpan.textContent = email;
                titleWrap.style.display = 'block';
            }
            if (!products || !products.length) {
                if (statusEl) {
                    statusEl.textContent = '0 orders.';
                }
                if (emptyEl) {
                    emptyEl.style.display = 'block';
                }
                return;
            }
            if (statusEl) {
                statusEl.textContent = products.length + ' orders found.';
            }
            if (!listEl) return;
            listEl.innerHTML = '';
            products.forEach(function (product) {
                var item = buildOrderItem(product, email);
                listEl.appendChild(item);
            });
            window.orderData = products || [];
        }
        function setupMediaModal() {
            var modal = document.getElementById('order1-media-modal');
            if (!modal) return;
            var preview = modal.querySelector('.order1-media-preview');
            var thumbsWrap = modal.querySelector('.order1-media-thumbs');
            var tabsWrap = modal.querySelector('.order1-media-tabs');
            function openMediaModal(orderId) {
                var list = window.orderData || [];
                var order = null;
                for (var i = 0; i < list.length; i++) {
                    if (String(list[i].ID) === String(orderId)) {
                        order = list[i];
                        break;
                    }
                }
                if (!order) return;
                if (!preview || !thumbsWrap || !tabsWrap) return;
                preview.innerHTML = '';
                thumbsWrap.innerHTML = '';
                tabsWrap.innerHTML = '';
                var groups = [
                    { key: 'flat_design', label: 'Flat Design', memoKey: 'flat_design_memo', confirmKey: 'flat_confirm' },
                    { key: '3d_design', label: '3D Design', memoKey: '3d_design_memo', confirmKey: '3d_confirm' },
                    { key: 'wax_mold', label: 'Wax Mold', memoKey: 'wax_mold_memo' },
                    { key: 'silver_mold', label: 'Silver Mold', memoKey: 'silver_mold_memo' },
                    { key: 'polish_mold', label: 'Polish Mold', memoKey: 'polish_mold_memo' },
                    { key: 'finished_image', label: 'Finished Image', memoKey: 'finished_image_memo' },
                    { key: 'extra_shot', label: 'Extra Shot', memoKey: 'extra_shot_memo' }
                ];
                var availableGroups = [];
                groups.forEach(function (group) {
                    var list = order[group.key];
                    if (list?.length) {
                        availableGroups.push({
                            key: group.key,
                            label: group.label,
                            memo: order[group.memoKey] || '',
                            confirmKey: group.confirmKey,
                            items: list
                        });
                    }
                });
                if (!availableGroups.length) return;
                function renderGroup(group) {
                    var tabs = tabsWrap.querySelectorAll('.order1-media-tab');
                    for (var i = 0; i < tabs.length; i++) {
                        tabs[i].classList.remove('order1-media-tab-active');
                        if (tabs[i].dataset.groupKey === group.key) {
                            tabs[i].classList.add('order1-media-tab-active');
                        }
                    }
                    thumbsWrap.innerHTML = '';
                    preview.innerHTML = '';
                    var memoEl = modal.querySelector('.order1-media-memo');
                    if (memoEl) {
                        memoEl.innerHTML = '';
                        memoEl.style.display = group.memo ? 'block' : 'none';
                        group.payUrl = '';
                        if (group.key === 'flat_design') {
                            if (order['2nd_paylink']) {
                                group.payUrl = order['2nd_paylink'];
                            }
                        } else if (group.key === '3d_design') {
                            if (order['3rd_paylink']) {
                                group.payUrl = order['3rd_paylink'];
                            }
                        }
                        if (group.memo) {
                            var text = group.memo;
                            var parts = text.split(/(\[confirm\]|\[next payment link:\s*.*?\]|\[next payment link\])/g);
                            parts.forEach(function (part) {
                                if (part === '[confirm]') {
                                    var btn = document.createElement('button');
                                    btn.className = 'order1-btn-confirm';
                                    btn.style.margin = '0 4px';
                                    btn.classList.add('disabled');
                                    btn.disabled = true;
                                    var isConfirmedInMemo = false;
                                    if (group.key === 'flat_design') isConfirmedInMemo = order['flat_confirm'] === '已确认';
                                    if (group.key === '3d_design') isConfirmedInMemo = order['3d_confirm'] === '已确认';
                                    btn.textContent = isConfirmedInMemo ? 'Confirmed' : 'Confirm';
                                    memoEl.appendChild(btn);
                                } else if (part?.indexOf('[next payment link') === 0) {
                                    var payUrl = '';
                                    var match = part.match(/^\[next payment link:\s*(.*?)\]$/);
                                    if (match) {
                                        payUrl = match[1];
                                    } else if (part === '[next payment link]') {
                                        if (group.key === 'flat_design') {
                                            payUrl = order['2nd_paylink'] || '';
                                        } else if (group.key === '3d_design') {
                                            payUrl = order['3rd_paylink'] || '';
                                        }
                                    }
                                    if (payUrl) {
                                        group.payUrl = payUrl;
                                    }
                                    var btn2 = document.createElement('button');
                                    btn2.className = 'order1-btn-confirm';
                                    btn2.style.margin = '0 4px';
                                    btn2.textContent = 'Next Payment';
                                    btn2.classList.add('disabled');
                                    btn2.disabled = true;
                                    if (payUrl) {
                                        btn2.title = payUrl;
                                    }
                                    memoEl.appendChild(btn2);
                                } else {
                                    if (part) {
                                        var span = document.createElement('span');
                                        span.textContent = part;
                                        memoEl.appendChild(span);
                                    }
                                }
                            });
                        }
                    }
                    var approveBtn = modal.querySelector('.order1-btn-approve');
                    var moveForwardBtn = modal.querySelector('.order1-btn-move-forward');
                    var chatBtnEl = modal.querySelector('.order1-btn-chat');
                    var actionsWrap = modal.querySelector('.order1-media-actions');
                    var noteEl = modal.querySelector('.order1-media-note');
                    if (approveBtn) {
                        if (!moveForwardBtn) return;
                        if (!chatBtnEl) return;
                        if (!actionsWrap) return;
                        if (!noteEl) return;
                        var hasConfirm = !!group.confirmKey;
                        var isConfirmed = false;
                        if (hasConfirm) {
                            if (group.key === 'flat_design') {
                                isConfirmed = order['flat_confirm'] === '已确认';
                            } else if (group.key === '3d_design') {
                                isConfirmed = order['3d_confirm'] === '已确认';
                            }
                        }
                        var paymentText = '';
                        if (order['PAYMENT']) {
                            paymentText = String(order['PAYMENT']).toLowerCase();
                        }
                        var paymentStageOk = true;
                        if (group.key === 'flat_design') {
                            paymentStageOk = paymentText === 'first deposit paid';
                        } else if (group.key === '3d_design') {
                            paymentStageOk = paymentText === 'second payment paid';
                        }
                        approveBtn.style.display = hasConfirm ? 'inline-flex' : 'none';
                        if (!hasConfirm) {
                            actionsWrap.style.display = 'none';
                            noteEl.style.display = 'none';
                        } else {
                            actionsWrap.style.display = '';
                            noteEl.style.display = '';
                        }
                        if (!hasConfirm) {
                            moveForwardBtn.style.display = 'none';
                        } else {
                            var canMoveForward = false;
                            if (group.payUrl) {
                                if (isConfirmed) {
                                    if (paymentStageOk) {
                                        canMoveForward = true;
                                    }
                                }
                            }
                            if (canMoveForward) {
                                moveForwardBtn.style.display = 'inline-flex';
                            } else {
                                moveForwardBtn.style.display = 'none';
                            }
                        }
                        approveBtn.classList.add('disabled');
                        approveBtn.disabled = true;
                        if (hasConfirm) {
                            if (isConfirmed) {
                                approveBtn.textContent = 'Approved';
                            } else {
                                approveBtn.textContent = 'Approve';
                            }
                        }
                        moveForwardBtn.classList.add('disabled');
                        moveForwardBtn.disabled = true;
                        chatBtnEl.classList.add('disabled');
                        chatBtnEl.disabled = true;
                        if (!hasConfirm) {
                            chatBtnEl.style.display = 'none';
                        } else {
                            chatBtnEl.style.display = '';
                        }
                    }
                    var firstThumb = null;
                    group.items.forEach(function (item) {
                        if (!item) return;
                        var rawUrl = item.url || item.URL || '';
                        var url = cleanUrl(rawUrl);
                        if (!url) return;
                        var type = item.type || item.TYPE || 'image';
                        var thumb = document.createElement('div');
                        thumb.className = 'order1-media-thumb';
                        thumb.dataset.url = url;
                        thumb.dataset.type = type;
                        if (type === 'video') {
                            var video = document.createElement('video');
                            video.src = url;
                            video.muted = true;
                            video.preload = 'metadata';
                            thumb.appendChild(video);
                            var badge = document.createElement('div');
                            badge.className = 'order1-media-thumb-badge';
                            badge.textContent = 'Video';
                            thumb.appendChild(badge);
                        } else {
                            var img = document.createElement('img');
                            img.src = url;
                            thumb.appendChild(img);
                        }
                        thumbsWrap.appendChild(thumb);
                        thumb.addEventListener('click', function () {
                            var currentUrl = this.dataset.url;
                            var currentType = this.dataset.type || 'image';
                            var active = thumbsWrap.querySelectorAll('.order1-media-thumb-active');
                            for (var i = 0; i < active.length; i++) {
                                active[i].classList.remove('order1-media-thumb-active');
                            }
                            this.classList.add('order1-media-thumb-active');
                            preview.innerHTML = '';
                            if (currentType === 'video') {
                                var v2 = document.createElement('video');
                                v2.src = currentUrl;
                                v2.controls = true;
                                v2.autoplay = true;
                                preview.appendChild(v2);
                            } else {
                                var im = document.createElement('img');
                                im.src = currentUrl;
                                 im.style.cursor = 'pointer';
                                im.onclick = function() { openLightbox(currentUrl); };
                                preview.appendChild(im);
                            }
                        });
                        if (!firstThumb) {
                            firstThumb = thumb;
                        }
                    });
                    if (firstThumb) {
                        firstThumb.click();
                    }
                }
                availableGroups.forEach(function (group) {
                    var tab = document.createElement('div');
                    tab.className = 'order1-media-tab';
                    tab.dataset.groupKey = group.key;
                    tab.textContent = group.label;
                    if (group.key === 'flat_design' || group.key === '3d_design') {
                        var confirmKey = group.key === 'flat_design' ? 'flat_confirm' : '3d_confirm';
                        if (order[confirmKey] === '待确认') {
                            var badge = document.createElement('span');
                            badge.textContent = 'new';
                            badge.style.cssText = 'position: absolute; top: -8px; right: -12px; font-size: 9px; color: #ff3366; font-weight: bold; line-height: 1;';
                            tab.style.position = 'relative';
                            tab.style.overflow = 'visible';
                            tab.appendChild(badge);
                        }
                    }
                    tab.addEventListener('click', function () {
                        renderGroup(group);
                    });
                    tabsWrap.appendChild(tab);
                });
                renderGroup(availableGroups[0]);
                modal.style.alignItems = 'center';
                modal.style.paddingTop = '0';
                modal.style.display = 'flex';
                document.body.style.overflow = 'hidden';
            }
             // Lightbox Logic
            var lightboxScale = 1;
            var lightboxPanning = false;
            var lightboxPointX = 0;
            var lightboxPointY = 0;
            var lightboxStartPointX = 0;
            var lightboxStartPointY = 0;
            var lightboxLastX = 0;
            var lightboxLastY = 0;
            function openLightbox(url) {
                var lb = document.getElementById('order1-lightbox-modal');
                var img = lb.querySelector('.order1-lightbox-img');
                if (!lb || !img) return;
                img.src = url;
                img.style.transform = 'translate(0px, 0px) scale(1)';
                // Reset State
                lightboxScale = 1;
                lightboxLastX = 0;
                lightboxLastY = 0;
                lb.style.display = 'flex';
            }
            function closeLightbox() {
                var lb = document.getElementById('order1-lightbox-modal');
                if (lb) lb.style.display = 'none';
            }
            document.addEventListener('DOMContentLoaded', function() {
                var lb = document.getElementById('order1-lightbox-modal');
                if (!lb) return;
                var close = lb.querySelector('.order1-lightbox-close');
                if (close) close.addEventListener('click', closeLightbox);
                var img = lb.querySelector('.order1-lightbox-img');
                var content = lb.querySelector('.order1-lightbox-content');
                // Basic Pinch to Zoom &#038; Pan
                var startDist = 0;
                var startScale = 1;
                content.addEventListener('touchstart', function(e) {
                    if (e.touches.length === 2) {
                        e.preventDefault(); // Prevent page scroll
                        var x1 = e.touches[0].pageX;
                        var y1 = e.touches[0].pageY;
                        var x2 = e.touches[1].pageX;
                        var y2 = e.touches[1].pageY;
                        startDist = Math.hypot(x2 - x1, y2 - y1);
                        startScale = lightboxScale;
                    } else if (e.touches.length === 1) {
                        // Start Panning
                        lightboxPanning = true;
                        lightboxStartPointX = e.touches[0].pageX;
                        lightboxStartPointY = e.touches[0].pageY;
                    }
                }, { passive: false });
                content.addEventListener('touchmove', function(e) {
                    if (e.touches.length === 2) {
                        e.preventDefault();
                        var x1 = e.touches[0].pageX;
                        var y1 = e.touches[0].pageY;
                        var x2 = e.touches[1].pageX;
                        var y2 = e.touches[1].pageY;
                        var dist = Math.hypot(x2 - x1, y2 - y1);
                        if (startDist > 0) {
                            var newScale = startScale * (dist / startDist);
                            // Limit scale
                            if (newScale < 1) newScale = 1;
                            if (newScale > 4) newScale = 4;
                            lightboxScale = newScale;
                            updateTransform();
                        }
                    } else if (e.touches.length === 1 && lightboxPanning && lightboxScale > 1) {
                         e.preventDefault();
                         var dx = e.touches[0].pageX - lightboxStartPointX;
                         var dy = e.touches[0].pageY - lightboxStartPointY;
                         // Apply delta to last position
                         // We don't commit it until touchend, just visualize
                         var currentX = lightboxLastX + dx;
                         var currentY = lightboxLastY + dy;
                         updateTransform(currentX, currentY);
                    }
                }, { passive: false });
                content.addEventListener('touchend', function(e) {
                    if (e.touches.length < 2) {
                         startDist = 0;
                    }
                    if (lightboxPanning) {
                        var touch = e.changedTouches[0]; // For touchend, use changedTouches
                        // Wait, if it was multi-touch ending, we might still be in panning mode if 1 finger left?
                        // For simplicity, stop panning on any lift
                        if (e.touches.length === 0) {
                            // Update last position
                            // Re-calculate delta from start
                             var dx = touch.pageX - lightboxStartPointX;
                             var dy = touch.pageY - lightboxStartPointY;
                             if (lightboxScale > 1) {
                                lightboxLastX += dx;
                                lightboxLastY += dy;
                             }
                             lightboxPanning = false;
                        }
                    }
                });
                function updateTransform(tempX, tempY) {
                    var x = (tempX !== undefined) ? tempX : lightboxLastX;
                    var y = (tempY !== undefined) ? tempY : lightboxLastY;
                    img.style.transform = 'translate(' + x + 'px, ' + y + 'px) scale(' + lightboxScale + ')';
                }
            });
            function closeMediaModal() {
                var modal = document.getElementById('order1-media-modal');
                if (!modal) return;
                modal.style.display = 'none';
                document.body.style.overflow = '';
            }
            document.addEventListener('click', function (e) {
                var btn = e.target.closest('.order1-media-btn');
                if (btn) {
                    var id = btn.getAttribute('data-order-id');
                    if (id) {
                        openMediaModal(id);
                    }
                }
            });
            var closeBtn = modal.querySelector('.order1-media-close');
            var backdrop = modal.querySelector('.order1-media-backdrop');
            if (closeBtn) {
                closeBtn.addEventListener('click', closeMediaModal);
            }
            if (backdrop) {
                backdrop.addEventListener('click', closeMediaModal);
            }
            var tabsList = modal.querySelector('.order1-media-tabs');
            var arrowLeft = modal.querySelector('.order1-media-arrow-left');
            var arrowRight = modal.querySelector('.order1-media-arrow-right');
            if (tabsList) {
                if (arrowLeft) {
                    if (arrowRight) {
                        function checkArrows() {
                            var sl = tabsList.scrollLeft;
                            var sw = tabsList.scrollWidth;
                            var cw = tabsList.clientWidth;
                            if (sl <= 2) {
                                arrowLeft.classList.add('disabled');
                            } else {
                                arrowLeft.classList.remove('disabled');
                            }
                            if (sw - sl - cw <= 2) {
                                arrowRight.classList.add('disabled');
                            } else {
                                arrowRight.classList.remove('disabled');
                            }
                        }
                        tabsList.addEventListener('scroll', checkArrows);
                        arrowLeft.addEventListener('click', function () {
                            tabsList.scrollBy({ left: -100, behavior: 'smooth' });
                            setTimeout(checkArrows, 300);
                        });
                        arrowRight.addEventListener('click', function () {
                            tabsList.scrollBy({ left: 100, behavior: 'smooth' });
                            setTimeout(checkArrows, 300);
                        });
                        var observer = new MutationObserver(function () {
                            setTimeout(checkArrows, 50);
                        });
                        observer.observe(tabsList, { childList: true, subtree: true });
                        window.addEventListener('resize', checkArrows);
                    }
                }
            }
        }
        function init() {
            var email = getEmailFromUrl();
            var loadingEl = document.getElementById('order1-loading');
            var errorEl = document.getElementById('order1-error');
            var statusEl = document.getElementById('order1-status');
            if (!email) {
                if (statusEl) {
                    statusEl.textContent = 'No email provided.';
                }
                return;
            }
            if (loadingEl) loadingEl.style.display = 'flex';
            if (errorEl) {
                errorEl.textContent = '';
                errorEl.style.display = 'none';
            }
            var apiUrl = 'https://flow.365d4u.cn/en_products?email=' + encodeURIComponent(email);
            fetch(apiUrl, { method: 'GET' })
            .then(function (res) {
                if (!res.ok) {
                    throw new Error('Network error: ' + res.status);
                }
                return res.json();
            })
            .then(function (data) {
                if (loadingEl) loadingEl.style.display = 'none';
                var products = [];
                if (Array.isArray(data.products)) {
                    products = data.products;
                }
                renderOrders(email, products);
                setupMediaModal();
            })
            .catch(function (err) {
                if (loadingEl) loadingEl.style.display = 'none';
                if (errorEl) {
                    errorEl.textContent = 'Error fetching orders: ' + (err?.message ? err.message : 'Unknown error');
                    errorEl.style.display = 'block';
                }
            });
        }
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', init);
        } else {
            init();
        }
    })();
