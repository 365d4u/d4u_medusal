(function () {
            var apiBase = '/api/catalog';
            var saleType = document.querySelector('[data-sale-type]').dataset.saleType;
            var state = {
                currentCategoryId: '',
                page: 1,
                perPage: 20,
                totalPages: 1
            };
            var productsEl = document.getElementById('flush-sale-products');
            var paginationEl = document.getElementById('flush-sale-pagination');
            var loadingEl = document.getElementById('flush-sale-loading');
            var categoryButtonsEl = document.getElementById('flash-category-buttons');
            var subcategoryButtonsEl = document.getElementById('flash-subcategory-buttons');
            var dropdownSelectedEl = document.getElementById('flash-dropdown-selected');
            var dropdownOptionsEl = document.getElementById('flash-dropdown-options');
            var bannerContainerEl = document.getElementById('flush-sale-banner');
            var bannerWrapperEl = bannerContainerEl ? bannerContainerEl.querySelector('.flush-sale-banner-wrapper') : null;
            var bannerIndicatorsEl = bannerContainerEl ? bannerContainerEl.querySelector('.flush-sale-banner-indicators') : null;
            var titleEl = document.getElementById('flushSaleTitle');
            var descEl = document.getElementById('flushSaleDesc');
            var categoryTree = [];
            var bannerIndex = 0;
            var bannerTimer = null;
            var countdownItems = [];
            var countdownTimer = null;
            function fetchJson(url) {
                return fetch(url, { credentials: 'same-origin' }).then(function (res) {
                    if (!res.ok) {
                        throw new Error('Network error');
                    }
                    return res.json();
                });
            }
            function buildQuery(params) {
                var qs = [];
                for (var key in params) {
                    if (!Object.prototype.hasOwnProperty.call(params, key)) continue;
                    var val = params[key];
                    if (val === undefined || val === null || val === '') continue;
                    qs.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(val)));
                }
                return qs.length ? ('?' + qs.join('&')) : '';
            }
            function getCurrentCategoryId() {
                var id = state.currentCategoryId;
                if (id === '') {
                    return null;
                }
                if (id === null) {
                    return null;
                }
                return id;
            }
            function loadCategories() {
                var url = apiBase + buildQuery({
                    action: 'category_tree_all',
                    [saleType]: true,
                    hide_empty: 0,
                    only_with_products: 0
                });
                fetchJson(url).then(function (tree) {
                    if (!Array.isArray(tree)) {
                        tree = [];
                    }
                    var allowed = { 'full-custom': true, 'high-custom': true, 'semi-custom': true };
                    var filtered = [];
                    for (var i = 0; i < tree.length; i++) {
                        var node = tree[i];
                        if (allowed[node.slug]) {
                            filtered.push(node);
                        }
                    }
                    categoryTree = filtered;
                    buildCategoryUI();
                    loadProducts(true);
                }).catch(function () {
                    categoryTree = [];
                    buildCategoryUI();
                    loadProducts(true);
                });
            }
            function buildCategoryUI() {
                if (!categoryButtonsEl) {
                    return;
                }
                if (!dropdownOptionsEl) {
                    return;
                }
                categoryButtonsEl.innerHTML = '';
                dropdownOptionsEl.innerHTML = '';
                var firstButton = document.createElement('div');
                firstButton.className = 'category-button active';
                firstButton.setAttribute('data-category-id', '');
                firstButton.textContent = 'All';
                categoryButtonsEl.appendChild(firstButton);
                var firstOption = document.createElement('div');
                firstOption.className = 'dropdown-option selected';
                firstOption.setAttribute('data-category-id', '');
                firstOption.textContent = 'All';
                dropdownOptionsEl.appendChild(firstOption);
                if (dropdownSelectedEl) {
                    var spanEl = dropdownSelectedEl.querySelector('span');
                    if (spanEl) {
                        spanEl.textContent = 'All';
                    }
                }
                categoryTree.forEach(function (node) {
                    var btn = document.createElement('div');
                    btn.className = 'category-button';
                    btn.setAttribute('data-category-id', String(node.slug || ''));
                    var label = node.name;
                    btn.textContent = label;
                    var nodeChildren = node.children;
                    if (nodeChildren) {
                        if (nodeChildren.length > 0) {
                            btn.setAttribute('data-has-children', 'true');
                            btn.setAttribute('data-children', JSON.stringify(nodeChildren));
                        }
                    }
                    categoryButtonsEl.appendChild(btn);
                });
                function addDropdownOptions(cats, prefix) {
                    for (var i = 0; i < cats.length; i++) {
                        var cat = cats[i];
                        var option = document.createElement('div');
                        option.className = 'dropdown-option';
                        option.setAttribute('data-category-id', String(cat.slug || ''));
                        var text = cat.name;
                        option.textContent = prefix + text;
                        dropdownOptionsEl.appendChild(option);
                        var catChildren = cat.children;
                        if (catChildren) {
                            if (catChildren.length > 0) {
                                addDropdownOptions(catChildren, prefix + '　');
                            }
                        }
                    }
                }
                addDropdownOptions(categoryTree, '');
                if (subcategoryButtonsEl) {
                    subcategoryButtonsEl.style.display = 'none';
                    subcategoryButtonsEl.innerHTML = '';
                }
            }
            function showSubcategories(children) {
                if (!subcategoryButtonsEl) {
                    return;
                }
                subcategoryButtonsEl.innerHTML = '';
                if (children) {
                    if (children.length > 0) {
                        var allButton = document.createElement('div');
                        allButton.className = 'subcategory-button';
                        allButton.setAttribute('data-category-id', '');
                        allButton.textContent = 'All';
                        subcategoryButtonsEl.appendChild(allButton);
                        for (var i = 0; i < children.length; i++) {
                            var child = children[i];
                            var button = document.createElement('div');
                            button.className = 'subcategory-button';
                            button.setAttribute('data-category-id', String(child.slug || ''));
                            var label = child.name;
                            button.textContent = label;
                            subcategoryButtonsEl.appendChild(button);
                        }
                        subcategoryButtonsEl.style.display = 'flex';
                    } else {
                        subcategoryButtonsEl.style.display = 'none';
                    }
                }
            }
            function hideSubcategories() {
                if (!subcategoryButtonsEl) {
                    return;
                }
                subcategoryButtonsEl.style.display = 'none';
                subcategoryButtonsEl.innerHTML = '';
            }
            function loadProducts(resetPage) {
                if (resetPage) {
                    state.page = 1;
                }
                var categoryId = getCurrentCategoryId();
                var params = {
                    action: `${saleType}_products`,
                    page: state.page,
                    per_page: state.perPage
                };
                if (categoryId !== null) {
                    params.category = categoryId;
                }
                var url = apiBase + buildQuery(params);
                productsEl.innerHTML = '';
                if (loadingEl) {
                    loadingEl.style.display = 'flex';
                }
                paginationEl.innerHTML = '';
                fetchJson(url).then(function (payload) {
                    var data = {};
                    if (payload) {
                        console.log(payload)
                        if (payload) {
                            data = payload;
                        }
                    }
                    var items = data.products || [];
                var fs = data[saleType] || {};
                    if (titleEl) {
                        if (fs.title) {
                            titleEl.textContent = fs.title;
                        }
                    }
                    if (descEl) {
                        if (fs.description) {
                            descEl.textContent = fs.description;
                            descEl.style.display = '';
                        } else {
                            descEl.textContent = '';
                            descEl.style.display = 'none';
                        }
                    }
                    var banners = Array.isArray(fs.banners) ? fs.banners : [];
                    if (bannerContainerEl) {
                        if (bannerWrapperEl) {
                            if (bannerIndicatorsEl) {
                                bannerWrapperEl.innerHTML = '';
                                bannerIndicatorsEl.innerHTML = '';
                                if (banners.length) {
                                    for (var i = 0; i < banners.length; i++) {
                                        var b = banners[i];
                                        var slide = document.createElement('div');
                                        slide.className = 'flush-sale-banner-slide';
                                        var media = null;
                                        if (b.video_url) {
                                            media = document.createElement('video');
                                            media.setAttribute('data-src', b.video_url);
                                            if (b.image_url) {
                                                media.setAttribute('poster', b.image_url);
                                            }
                                            media.muted = true;
                                            media.loop = true;
                                            media.playsInline = true;
                                            media.preload = 'none';
                                            media.style.width = '100%';
                                            media.style.objectFit = 'cover';
                                            media.setAttribute('data-video-element', 'true');
                                        } else if (b.image_url) {
                                            media = document.createElement('img');
                                            media.src = b.image_url;
                                            media.alt = '';
                                            media.style.width = '100%';
                                            media.style.height = 'auto';
                                            media.style.display = 'block';
                                        }
                                        if (media) {
                                            slide.appendChild(media);
                                            bannerWrapperEl.appendChild(slide);
                                            var dot = document.createElement('span');
                                            dot.className = 'dot' + (i === 0 ? ' active' : '');
                                            (function (index) {
                                                dot.addEventListener('click', function () {
                                                    showBanner(index);
                                                });
                                            })(i);
                                            bannerIndicatorsEl.appendChild(dot);
                                        }
                                    }
                                    bannerContainerEl.style.display = 'block';
                                    bannerIndex = 0;
                                    showBanner(0);
                                } else {
                                    bannerContainerEl.style.display = 'none';
                                    if (bannerTimer) {
                                        clearInterval(bannerTimer);
                                        bannerTimer = null;
                                    }
                                }
                            }
                        }
                    }
                    state.page = data.page || 1;
                    state.perPage = data.per_page || state.perPage;
                    state.totalPages = data.total_pages || 1;
                    if (loadingEl) {
                        loadingEl.style.display = 'none';
                    }
                    renderProducts(items);
                    renderPagination();
                }).catch(function () {
                    productsEl.innerHTML = '';
                    var errEl = document.createElement('div');
                    errEl.className = 'flush-sale-empty';
                    errEl.textContent = 'Failed to load flash sale products.';
                    productsEl.appendChild(errEl);
                    paginationEl.innerHTML = '';
                    if (loadingEl) {
                        loadingEl.style.display = 'none';
                    }
                });
            }
            function showBanner(index) {
                if (!bannerContainerEl || !bannerWrapperEl) {
                    return;
                }
                var slides = bannerWrapperEl.querySelectorAll('.flush-sale-banner-slide');
                var dots = [];
                if (bannerIndicatorsEl) {
                    dots = bannerIndicatorsEl.querySelectorAll('.dot');
                }
                var n = slides.length;
                if (!n) {
                    return;
                }
                bannerIndex = index < 0 ? 0 : (index >= n ? n - 1 : index);
                for (var i = 0; i < n; i++) {
                    var active = i === bannerIndex;
                    if (active) {
                        slides[i].classList.add('active');
                    } else {
                        slides[i].classList.remove('active');
                    }
                    var v = slides[i].querySelector('video[data-video-element="true"]');
                    if (v) {
                        if (active) {
                            if (!v.src) {
                                if (v.getAttribute('data-src')) {
                                    v.src = v.getAttribute('data-src');
                                }
                            }
                            v.play().catch(function () { });
                        } else {
                            v.pause();
                            if (v.src) {
                                v.removeAttribute('src');
                                v.load();
                            }
                        }
                    }
                }
                if (dots) {
                    if (dots.length) {
                        for (var j = 0; j < dots.length; j++) {
                            if (j === bannerIndex) {
                                dots[j].classList.add('active');
                            } else {
                                dots[j].classList.remove('active');
                            }
                        }
                    }
                }
                if (bannerTimer) {
                    clearInterval(bannerTimer);
                }
                if (n > 1) {
                    bannerTimer = setInterval(function () {
                        showBanner((bannerIndex + 1) % n);
                    }, 5000);
                }
            }
            function renderProducts(items) {
                productsEl.innerHTML = '';
                if (countdownTimer) {
                    clearInterval(countdownTimer);
                    countdownTimer = null;
                }
                countdownItems = [];
                if (!items.length) {
                    var emptyEl = document.createElement('div');
                    emptyEl.className = 'flush-sale-empty';
                    emptyEl.textContent = 'No flash sale products.';
                    productsEl.appendChild(emptyEl);
                    return;
                }
                items.forEach(function (item) {
                    var card = document.createElement('article');
                    card.className = 'flush-sale-card';
                    var link = document.createElement('a');
                    link.className = 'flush-sale-card-link';
                    link.href = item.url || item.edit_url || '#';
                    var media = document.createElement('div');
                    media.className = 'flush-sale-card-media';
                    if (item.video) {
                        var video = document.createElement('video');
                        video.src = item.video;
                        video.autoplay = true;
                        video.loop = true;
                        video.muted = true;
                        video.playsInline = true;
                        video.setAttribute('playsinline', '');
                        if (item.image) {
                            video.poster = item.image;
                        }
                        video.style.width = '100%';
                        video.style.height = '100%';
                        video.style.objectFit = 'cover';
                        media.appendChild(video);
                    } else {
                        var img = document.createElement('img');
                        img.src = item.image || '';
                        img.alt = item.name || '';
                        media.appendChild(img);
                    }
                    var body = document.createElement('div');
                    body.className = 'flush-sale-card-body';
                    var title = document.createElement('div');
                    title.className = 'flush-sale-card-title';
                    title.textContent = item.name || '';
                    var prices = document.createElement('div');
                    prices.className = 'flush-sale-card-prices';
                    var priceWrapper = document.createElement('div');
                    priceWrapper.className = 'flush-sale-price-wrapper';
                    var priceEl = document.createElement('span');
                    priceEl.className = 'flush-sale-price';
                    var seckillPrice = '';
                    if (item.seckill_price !== '') {
                        if (item.seckill_price !== null) {
                            seckillPrice = item.seckill_price;
                        }
                    }
                    priceEl.textContent = seckillPrice !== '' ? ('From $' + seckillPrice) : '';
                    priceWrapper.appendChild(priceEl);
                    if (item.regular_price) {
                        var regularEl = document.createElement('span');
                        regularEl.className = 'flush-sale-regular-price';
                        regularEl.textContent = '$' + item.regular_price;
                        priceWrapper.appendChild(regularEl);
                    }
                    prices.appendChild(priceWrapper);
                    // Calculate hasTotal early
                    var total = item.seckill_total;
                    var hasTotal = true;
                    if (total === '' || total === null || typeof total === 'undefined' || parseInt(total) <= 0) {
                        hasTotal = false;
                    }
                    // Always show sold count in prices if available and greater than 0
                    if (item.seckill_sold !== undefined) {
                        if (item.seckill_sold !== null) {
                            if (item.seckill_sold !== '') {
                                var soldVal = parseInt(item.seckill_sold);
                                if (!isNaN(soldVal)) {
                                    if (soldVal > 0) {
                                        var soldLabelPrice = document.createElement('span');
                                        soldLabelPrice.className = 'flush-sale-sold-label-price';
                                        soldLabelPrice.textContent = item.seckill_sold + ' sold';
                                        prices.appendChild(soldLabelPrice);
                                    }
                                }
                            }
                        }
                    }
                    var meta = document.createElement('div');
                    meta.className = 'flush-sale-card-meta';
                    if (hasTotal) {
                        var stockRow = document.createElement('div');
                        stockRow.className = 'flush-sale-stock-row';
                        var stockBar = document.createElement('div');
                        stockBar.className = 'flush-sale-stock-bar';
                        stockBar.style.backgroundColor = '#efefef';
                        var stockInner = document.createElement('div');
                        stockInner.className = 'flush-sale-stock-bar-inner';
                        var rem = parseInt(total);
                        var sld = parseInt(item.seckill_sold) || 0;
                        var all = rem + sld;
                        var p = 0;
                        if (all > 0) { p = (rem / all) * 100; }
                        stockInner.style.width = p + '%';
                        stockInner.style.backgroundColor = '#ff3366';
                        stockInner.style.height = '100%';
                        stockBar.appendChild(stockInner);
                        var labelsRow = document.createElement('div');
                        labelsRow.className = 'flush-sale-stock-labels';
                        var stockLabel = document.createElement('span');
                        stockLabel.className = 'flush-sale-stock-label';
                        stockLabel.textContent = 'Only ' + total + ' left';
                        labelsRow.appendChild(stockLabel);
                        stockRow.appendChild(stockBar);
                        stockRow.appendChild(labelsRow);
                        meta.appendChild(stockRow);
                    }
                    var footer = document.createElement('div');
                    footer.className = 'flush-sale-card-footer';
                    var progress = document.createElement('div');
                    progress.className = 'flush-sale-progress-text';
                    var endTs = item.seckill_end_ts;
                    var endText = item.seckill_end_text || '';
                    var hasEndTs = true;
                    if (endTs === '') {
                        hasEndTs = false;
                    } else if (endTs === null) {
                        hasEndTs = false;
                    } else if (typeof endTs === 'undefined') {
                        hasEndTs = false;
                    }
                    if (hasEndTs) {
                        if (endText) {
                            var parsed = new Date(endText.replace(' ', 'T'));
                            if (!isNaN(parsed.getTime())) {
                                endTs = Math.floor(parsed.getTime() / 1000);
                            }
                        }
                    }
                    if (hasEndTs) {
                        endTs = Number(endTs);
                        if (isNaN(endTs) || endTs <= 0) {
                            hasEndTs = false;
                        }
                    }
                    if (hasEndTs) {
                        progress.setAttribute('data-end-ts', String(endTs));
                        progress.innerHTML = ''
                            + '<span class="flush-sale-countdown-label">Ends in</span>'
                            + '<span class="flush-sale-countdown-box" data-part="d">00</span>'
                            + '<span class="flush-sale-countdown-colon">d:</span>'
                            + '<span class="flush-sale-countdown-box" data-part="h">00</span>'
                            + '<span class="flush-sale-countdown-colon">h:</span>'
                            + '<span class="flush-sale-countdown-box" data-part="m">00</span>'
                            + '<span class="flush-sale-countdown-colon">m</span>';
                        countdownItems.push({ el: progress, endTs: endTs });
                    } else {
                        progress.textContent = 'Hot deal';
                    }
                    var cta = document.createElement('div');
                    cta.className = 'flush-sale-cta';
                    cta.textContent = 'Buy now';
                    footer.appendChild(progress);
                    footer.appendChild(cta);
                    body.appendChild(title);
                    body.appendChild(prices);
                    body.appendChild(meta);
                    body.appendChild(footer);
                    link.appendChild(media);
                    link.appendChild(body);
                    card.appendChild(link);
                    productsEl.appendChild(card);
                });
                if (countdownItems.length) {
                    updateCountdowns();
                    countdownTimer = setInterval(updateCountdowns, 1000);
                }
            }
            function updateCountdowns() {
                var now = Math.floor(Date.now() / 1000);
                for (var i = 0; i < countdownItems.length; i++) {
                    var item = countdownItems[i];
                    var el = item.el;
                    if (!el) {
                        continue;
                    }
                    var endTs = item.endTs;
                    var remain = endTs - now;
                    if (remain <= 0) {
                        el.textContent = 'Ended';
                        continue;
                    }
                    var days = Math.floor(remain / 86400);
                    var hours = Math.floor((remain % 86400) / 3600);
                    var minutes = Math.floor((remain % 3600) / 60);
                    var dText = String(days);
                    if (dText.length < 2) {
                        dText = '0' + dText;
                    }
                    var hText = String(hours);
                    if (hText.length < 2) {
                        hText = '0' + hText;
                    }
                    var mText = String(minutes);
                    if (mText.length < 2) {
                        mText = '0' + mText;
                    }
                    var dBox = el.querySelector('[data-part="d"]');
                    var hBox = el.querySelector('[data-part="h"]');
                    var mBox = el.querySelector('[data-part="m"]');
                    var label = el.querySelector('.flush-sale-countdown-label');
                    if (label) {
                        label.textContent = 'Ends in';
                    }
                    if (dBox) {
                        dBox.textContent = dText;
                    }
                    if (hBox) {
                        hBox.textContent = hText;
                    }
                    if (mBox) {
                        mBox.textContent = mText;
                    }
                }
            }
            function scrollToTop() {
                var filtersEl = document.getElementById('flush-sale-filters');
                if (!filtersEl) {
                    window.scrollTo({
                        top: 0,
                        behavior: 'smooth'
                    });
                    return;
                }
                var headerEl = document.querySelector('header.site-chrome');
                var headerHeight = 0;
                if (headerEl) {
                    var headerRect = headerEl.getBoundingClientRect();
                    headerHeight = headerRect.height || 0;
                }
                var rect = filtersEl.getBoundingClientRect();
                var target = rect.top + window.pageYOffset - headerHeight - 8;
                if (target < 0) {
                    target = 0;
                }
                window.scrollTo({
                    top: target,
                    behavior: 'smooth'
                });
            }
            function renderPagination() {
                paginationEl.innerHTML = '';
                if (state.totalPages <= 1) {
                    return;
                }
                var prev = document.createElement('button');
                prev.type = 'button';
                prev.className = 'flush-sale-page-btn';
                prev.textContent = 'Prev';
                prev.disabled = state.page <= 1;
                prev.addEventListener('click', function () {
                    if (state.page <= 1) return;
                    state.page -= 1;
                    loadProducts(false);
                    scrollToTop();
                });
                paginationEl.appendChild(prev);
                for (var i = 1; i <= state.totalPages; i++) {
                    var btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'flush-sale-page-btn' + (i === state.page ? ' flush-sale-page-btn-active' : '');
                    btn.textContent = String(i);
                    (function (pageNum) {
                        btn.addEventListener('click', function () {
                            if (state.page === pageNum) return;
                            state.page = pageNum;
                            loadProducts(false);
                            scrollToTop();
                        });
                    })(i);
                    paginationEl.appendChild(btn);
                }
                var next = document.createElement('button');
                next.type = 'button';
                next.className = 'flush-sale-page-btn';
                next.textContent = 'Next';
                next.disabled = state.page >= state.totalPages;
                next.addEventListener('click', function () {
                    if (state.page >= state.totalPages) return;
                    state.page += 1;
                    loadProducts(false);
                    scrollToTop();
                });
                paginationEl.appendChild(next);
            }
            function initFilters() {
                document.addEventListener('click', function (e) {
                    var target = e.target;
                    if (target.classList.contains('category-button')) {
                        var clickedId = target.getAttribute('data-category-id') || '';
                        var buttons = document.querySelectorAll('.category-button');
                        for (var i = 0; i < buttons.length; i++) {
                            buttons[i].classList.remove('active');
                        }
                        target.classList.add('active');
                        var hasChildren = target.getAttribute('data-has-children');
                        var childrenData = target.getAttribute('data-children');
                        if (hasChildren === 'true') {
                            if (childrenData) {
                                var children = JSON.parse(childrenData);
                                showSubcategories(children);
                                var subs = document.querySelectorAll('.subcategory-button');
                                for (var j = 0; j < subs.length; j++) {
                                    subs[j].classList.remove('active');
                                }
                                var allSub = document.querySelector('.subcategory-button[data-category-id=""]');
                                if (allSub) {
                                    allSub.classList.add('active');
                                }
                                state.currentCategoryId = clickedId;
                                state.page = 1;
                                loadProducts(true);
                                scrollToTop();
                                return;
                            }
                        }
                        hideSubcategories();
                        state.currentCategoryId = clickedId;
                        state.page = 1;
                        loadProducts(true);
                        scrollToTop();
                    } else if (target.classList.contains('subcategory-button')) {
                        var subsAll = document.querySelectorAll('.subcategory-button');
                        for (var k = 0; k < subsAll.length; k++) {
                            subsAll[k].classList.remove('active');
                        }
                        target.classList.add('active');
                        var subId = target.getAttribute('data-category-id') || '';
                        var categoryToFilter = '';
                        if (subId === '') {
                            var activeMain = document.querySelector('.category-button.active');
                            if (activeMain) {
                                categoryToFilter = activeMain.getAttribute('data-category-id') || '';
                            }
                        } else {
                            categoryToFilter = subId;
                        }
                        state.currentCategoryId = categoryToFilter;
                        state.page = 1;
                        loadProducts(true);
                        scrollToTop();
                    }
                });
                if (!dropdownSelectedEl) {
                    return;
                }
                if (!dropdownOptionsEl) {
                    return;
                }
                dropdownSelectedEl.addEventListener('click', function () {
                    dropdownSelectedEl.classList.toggle('active');
                    var hasShow = dropdownOptionsEl.classList.contains('show');
                    if (hasShow) {
                        dropdownOptionsEl.classList.add('closing');
                        dropdownOptionsEl.classList.remove('show');
                        setTimeout(function () {
                            dropdownOptionsEl.classList.remove('closing');
                        }, 300);
                    } else {
                        dropdownOptionsEl.classList.remove('closing');
                        dropdownOptionsEl.classList.add('show');
                    }
                });
                document.addEventListener('click', function (e) {
                    var t = e.target;
                    if (t.classList.contains('dropdown-option')) {
                        var opts = document.querySelectorAll('.dropdown-option');
                        for (var i = 0; i < opts.length; i++) {
                            opts[i].classList.remove('selected');
                        }
                        t.classList.add('selected');
                        var labelSpan = dropdownSelectedEl.querySelector('span');
                        if (labelSpan) {
                            labelSpan.textContent = t.textContent;
                        }
                        dropdownSelectedEl.classList.remove('active');
                        dropdownOptionsEl.classList.add('closing');
                        dropdownOptionsEl.classList.remove('show');
                        setTimeout(function () {
                            dropdownOptionsEl.classList.remove('closing');
                        }, 300);
                        var chosenId = t.getAttribute('data-category-id') || '';
                        state.currentCategoryId = chosenId;
                        state.page = 1;
                        loadProducts(true);
                        scrollToTop();
                    }
                });
                document.addEventListener('click', function (e) {
                    var dropdownRoot = document.getElementById('flash-custom-dropdown');
                    if (!dropdownRoot) {
                        return;
                    }
                    var inside = e.target.closest('#flash-custom-dropdown');
                    if (!inside) {
                        dropdownSelectedEl.classList.remove('active');
                        var visible = dropdownOptionsEl.classList.contains('show');
                        if (visible) {
                            dropdownOptionsEl.classList.add('closing');
                            dropdownOptionsEl.classList.remove('show');
                            setTimeout(function () {
                                dropdownOptionsEl.classList.remove('closing');
                            }, 300);
                        }
                    }
                });
            }
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', function () {
                    initFilters();
                    loadCategories();
                });
            } else {
                initFilters();
                loadCategories();
            }
        })();
