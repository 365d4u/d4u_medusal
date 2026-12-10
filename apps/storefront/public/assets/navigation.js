(function () {
        var rootEl = document.querySelector('.rowNav');
        var pcNav = document.getElementById('pcNav');
        var mobileNav = document.getElementById('mobileNav');
        var drawer = document.getElementById('catDrawer');
        var overlay = document.getElementById('catOverlay');
        var hamburger = document.getElementById('catHamburger');
        var apiUrl = '/api/catalog?action=category_tree_all&only_with_products=1&hide_empty=false&orderby=name&order=ASC';
        fetch(apiUrl).then(function (r) { return r.ok ? r.json() : [] }).then(function (tree) {
            var list = Array.isArray(tree) ? tree : [];
            function setChildrenParamLinks(root, basePath) {
                if (!root || !Array.isArray(root.children)) return;
                var base = String(basePath || '/full-custom/');
                root.children.forEach(function (ch) {
                    var s = String(ch && ch.slug || '');
                    if (s) { ch.url = base + '?type=' + encodeURIComponent(s); }
                    if (Array.isArray(ch.children)) {
                        ch.children.forEach(function (gc) {
                            var gs = String(gc && gc.slug || '');
                            if (gs) { gc.url = base + '?type=' + encodeURIComponent(s) + '&subtype=' + encodeURIComponent(gs); }
                        });
                    }
                });
            }
            list.forEach(function (it) {
                var s1 = String(it.slug || '').toLowerCase();
                var u1 = String(it.url || '').toLowerCase();
                if (s1 === 'high-custom' || s1 === 'full-custom' || u1.indexOf('/high-custom') > -1 || u1.indexOf('/full-custom') > -1) {
                    setChildrenParamLinks(it, '/full-custom/');
                } else if (s1 === 'semi-custom' || u1.indexOf('/semi-custom') > -1) {
                    setChildrenParamLinks(it, '/semi-custom/');
                } else if (s1 === 'ready-to-ship' || u1.indexOf('/ready-to-ship') > -1) {
                    setChildrenParamLinks(it, '/ready-to-ship/');
                }
            });
            var allowed = ['full-custom', 'high-custom', 'semi-custom', 'ready-to-ship'];
            var alias = { 'high-custom': 'full-custom', 'full-custom': 'full-custom', 'semi-custom': 'semi-custom', 'ready-to-ship': 'ready-to-ship' };
            var titles = { 'full-custom': 'Custom', 'semi-custom': 'Signature Designs', 'ready-to-ship': 'Ready To Ship' };
            var links = { 'full-custom': '/full-custom/', 'semi-custom': '/semi-custom/', 'ready-to-ship': '/ready-to-ship/' };
            function norm(s) { return String(s || '').toLowerCase().replace(/\s+/g, '-'); }
            function key(it) {
                var s1 = norm(it.slug), s2 = norm(it.name), u = String(it.url || '').toLowerCase();
                if (allowed.indexOf(s1) > -1) return s1;
                if (allowed.indexOf(s2) > -1) return s2;
                if (u.indexOf('/high-custom') > -1) return 'high-custom';
                if (u.indexOf('/full-custom') > -1) return 'full-custom';
                if (u.indexOf('/semi-custom') > -1) return 'semi-custom';
                if (u.indexOf('/ready-to-ship') > -1) return 'ready-to-ship';
                return '';
            }
            list = list.map(function (it) {
                var kRaw = key(it); var k = alias[kRaw] || ''; if (!k) return null;
                it.name = titles[k] || it.name; it.url = links[k] || it.url; it._key = k; it._raw = kRaw; return it;
            }).filter(Boolean);
            var seen = {};
            list = list.filter(function (it) { if (seen[it._key]) return false; seen[it._key] = 1; return true; });
            var order = ['full-custom', 'semi-custom', 'ready-to-ship'];
            list.sort(function (a, b) { return order.indexOf(a._key) - order.indexOf(b._key) });
            if (list.length === 0) {
                list = [{ name: 'Custom', url: '/full-custom/' }, { name: 'Signature Designs', url: '/semi-custom/' }];
            }
            if (!list.some(function (it) { return it._key === 'ready-to-ship'; })) {
                list.push({ name: 'Ready To Ship', url: '/ready-to-ship/', _key: 'ready-to-ship', children: [] });
            }
            list.push({ name: 'Woman', url: '/list/?tags=woman', _key: 'woman', children: [], hideShopAll: true });
            list.forEach(function (it) {
                var children = Array.isArray(it.children) ? it.children : [];
                if (it._key === 'full-custom' || it._raw === 'high-custom') {
                    children.forEach(function (ch) {
                        if (ch && typeof ch.url === 'string') {
                            ch.url = ch.url.replace('/product-category/', '/');
                        }
                    });
                }
            });
            console.log(list);
            buildPC(list);
            buildMobile(list);
        }).catch(function () {
            var list = [
                { name: 'Custom', url: '/full-custom/' },
                { name: 'Signature Designs', url: '/semi-custom/' },
                { name: 'Ready To Ship', url: '/ready-to-ship/', _key: 'ready-to-ship', children: [] },
                { name: 'Woman', url: '/list/?tags=woman', _key: 'woman', children: [], hideShopAll: true }
            ];
            buildPC(list);
            buildMobile(list);
        });
        function buildPC(items) {
            items.forEach(function (item) {
                var li = document.createElement('li');
                li.className = 'navItem';
                var a = document.createElement('a');
                a.className = 'navLink';
                a.textContent = item.name || 'Category';
                a.href = item.url || ('#' + (item.slug || ''));
                li.appendChild(a);
                var children = item.children || [];
                if (children && children.length) {
                    var menu = document.createElement('div');
                    menu.className = 'submenu';
                    children.slice(0, 12).forEach(function (ch) {
                        var wrap = document.createElement('div');
                        wrap.className = 'submenuItem';
                        var ca = document.createElement('a');
                        ca.textContent = ch.name || 'Sub';
                        var href = ch.url || ('#' + (ch.slug || ''));
                        if (item._key === 'full-custom' || item._raw === 'high-custom') {
                            var s = String(ch.slug || '');
                            href = s ? '/full-custom/?type=' + encodeURIComponent(s) : href;
                        } else if (item._key === 'semi-custom') {
                            var s2 = String(ch.slug || '');
                            href = s2 ? '/semi-custom/?type=' + encodeURIComponent(s2) : href;
                        } else if (item._key === 'ready-to-ship') {
                            var readySlug = String(ch.slug || '');
                            href = readySlug ? '/ready-to-ship/?type=' + encodeURIComponent(readySlug) : href;
                        }
                        ca.href = href;
                        wrap.appendChild(ca);
                        var gcs = Array.isArray(ch.children) ? ch.children : [];
                        if (gcs.length) {
                            var menu2 = document.createElement('div');
                            menu2.className = 'submenuLv2';
                            gcs.forEach(function (gc) {
                                var ga = document.createElement('a');
                                ga.textContent = gc.name || 'Sub';
                                var ghref = gc.url || ('#' + (gc.slug || ''));
                                ga.href = ghref;
                                menu2.appendChild(ga);
                            });
                            wrap.appendChild(menu2);
                        }
                        menu.appendChild(wrap);
                    });
                    li.appendChild(menu);
                    li.addEventListener('mouseenter', function () { li.classList.add('open') });
                    li.addEventListener('mouseleave', function () { setTimeout(function () { if (!li.matches(':hover') && !menu.matches(':hover')) { li.classList.remove('open') } }, 120) });
                    menu.addEventListener('mouseenter', function () { li.classList.add('open') });
                    menu.addEventListener('mouseleave', function () { setTimeout(function () { if (!li.matches(':hover')) { li.classList.remove('open') } }, 120) });
                }
                pcNav.appendChild(li);
            });
        }
        function buildMobile(items) {
            items.forEach(function (item) {
                var li = document.createElement('li');
                var a = document.createElement('a');
                a.textContent = item.name || 'Category';
                a.href = item.url || ('#' + (item.slug || ''));
                a.style.fontWeight = 'bold';
                li.appendChild(a);
                var children = Array.isArray(item.children) ? item.children : [];
                if (!item.hideShopAll) {
                    var sa = document.createElement('a');
                    sa.textContent = 'Shop All';
                    sa.href = item.url || ('#' + (item.slug || ''));
                    sa.className = 'cat2Link';
                    li.appendChild(sa);
                }
                if (children.length) {
                    children.forEach(function (ch) {
                        var ca = document.createElement('a');
                        ca.textContent = ch.name || 'Sub';
                        var href = ch.url || ('#' + (ch.slug || ''));
                        if (item._key === 'full-custom' || item._raw === 'high-custom') {
                            var s = String(ch.slug || '');
                            href = s ? '/full-custom/?type=' + encodeURIComponent(s) : href;
                        } else if (item._key === 'semi-custom') {
                            var s2 = String(ch.slug || '');
                            href = s2 ? '/semi-custom/?type=' + encodeURIComponent(s2) : href;
                        }
                        ca.className = 'cat2Link';
                        ca.href = href;
                        li.appendChild(ca);
                    });
                }
                mobileNav.appendChild(li);
            });
        }
        function openDrawer() {
            document.body.classList.add('cat-drawer-open');
            drawer.setAttribute('aria-hidden', 'false');
            hamburger.setAttribute('aria-expanded', 'true');
            var y = window.scrollY || document.documentElement.scrollTop || 0;
            document.body.dataset.lockScrollY = y;
            document.body.style.position = 'fixed';
            document.body.style.top = '-' + y + 'px';
            document.body.style.width = '100%';
        }
        function closeDrawer() {
            document.body.classList.remove('cat-drawer-open');
            drawer.setAttribute('aria-hidden', 'true');
            hamburger.setAttribute('aria-expanded', 'false');
            var y = parseInt(document.body.dataset.lockScrollY || '0', 10);
            document.body.style.position = '';
            document.body.style.top = '';
            document.body.style.width = '';
            window.scrollTo(0, y);
        }
        if (hamburger) {
            hamburger.addEventListener('click', function () {
                if (document.body.classList.contains('cat-drawer-open')) { closeDrawer() } else { openDrawer() }
            });
        }
        if (overlay) { overlay.addEventListener('click', closeDrawer); }
        document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeDrawer() } });
        //调换顺序
        // 通过屏幕宽度判断是否为手机端
        let isMobile = window.innerWidth <= 768;
        if (isMobile) {
            // 等待DOM准备就绪后立即执行
            function adjustMobileLayout() {
                const navDiv = document.querySelector('.navDiv');
                if (navDiv) {
                    // 只获取直接子级中的 div
                    const divs = navDiv.querySelectorAll(':scope > div');
                    if (divs.length >= 2) {
                        const firstDiv = divs[0];
                        const secondDiv = divs[1];
                        // 交换两个 div 的顺序
                        navDiv.insertBefore(secondDiv, firstDiv);
                    }
                    navDiv.classList.add('mobile-adjusted');
                }
                else {
                    // 如果navDiv还没有加载，稍后重试
                    setTimeout(adjustMobileLayout, 10);
                }
            }
            // 如果DOM已经准备好，立即执行；否则等待DOMContentLoaded
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', adjustMobileLayout);
            } else {
                adjustMobileLayout();
            }
        }
    })();
;
(function () {
    function isDesktop() {
      return window.matchMedia('(hover: hover) and (pointer: fine)').matches && window.innerWidth >= 768;
    }
    function buildPopup() {
      var div = document.createElement('div');
      div.className = 'contact-popup';
      div.innerHTML = `
    <a href="mailto:support@custom365d.com" class="floating-btn contact-option email" title="Mail">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M4 4H20C21.1 4 22 4.9 22 6V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V6C2 4.9 2.9 4 4 4Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          </path>
        <polyline points="22,6 12,13 2,6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          </polyline>
          </svg>
          </a>
          <a href="sms:+16173097363" target="_blank" class="floating-btn contact-option sms" title="SMS">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M21 11.5C21.0034 12.8199 20.6951 14.1219 20.1 15.3C19.3944 16.7118 18.3098 17.8992 16.9674 18.7293C15.6251 19.5594 14.0782 19.9994 12.5 20C11.1801 20.0035 9.87812 19.6951 8.7 19.1L3 21L4.9 15.3C4.30493 14.1219 3.99656 12.8199 4 11.5C4.00061 9.92179 4.44061 8.37488 5.27072 7.03258C6.10083 5.69028 7.28825 4.6056 8.7 3.90003C9.87812 3.30496 11.1801 2.99659 12.5 3.00003H13C15.0843 3.11502 17.053 3.99479 18.5291 5.47089C20.0052 6.94699 20.885 8.91568 21 11V11.5Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              </path>
              </svg>
              </a>
              <a href="tel:+16173097891" target="_blank" class="floating-btn contact-option whatsapp" title="Call us">
            <svg width="24" height="24" viewBox="-3 -3 30 30" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" fill="currentColor"></path>
            </svg>
        </a>`;
      return div;
    }
    function positionPopup(popup, target) {
      var rect = target.getBoundingClientRect();
      var top = rect.bottom + 8;
      var left = rect.left;
      popup.style.top = top + 'px';
      popup.style.left = Math.min(left, window.innerWidth - popup.offsetWidth - 8) + 'px';
    }
    var activePopup = null;
    var activeTarget = null;
    var hideTimer = null;
    document.addEventListener('mouseover', function (e) {
      if (!isDesktop()) return;
      var t = e.target.closest('.floatConat');
      var inPopup = e.target.closest('.contact-popup');
      if (inPopup) { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } return; }
      if (!t) return;
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      if (activeTarget === t) { if (activePopup) { positionPopup(activePopup, activeTarget); } return; }
      if (activePopup) { activePopup.remove(); activePopup = null; activeTarget = null; }
      var p = buildPopup();
      document.body.appendChild(p);
      positionPopup(p, t);
      activePopup = p;
      activeTarget = t;
    });
    document.addEventListener('mouseout', function (e) {
      if (!isDesktop()) return;
      var from = e.target;
      var to = e.relatedTarget;
      var leaving = (from.closest('.floatConat') || from.closest('.contact-popup')) && !(to && (to.closest('.floatConat') || to.closest('.contact-popup')));
      if (leaving) {
        if (hideTimer) { clearTimeout(hideTimer); }
        hideTimer = setTimeout(function () {
          if (activePopup) { activePopup.remove(); activePopup = null; activeTarget = null; }
        }, 180);
      }
    });
    window.addEventListener('resize', function () {
      if (activePopup && activeTarget) { positionPopup(activePopup, activeTarget); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && activePopup) { activePopup.remove(); activePopup = null; activeTarget = null; }
    });
    //console.log(1,document.querySelector('.userIcon'))
    document.querySelector('.userIcon').id='wishlist'
    if(location.href.indexOf("/cart/")>=0){
      document.addEventListener("DOMContentLoaded",()=>{
        console.log(document.querySelector('.nav_cart_icon'))
        document.querySelector('.nav_cart_icon').style.display="none";
      })
    }
  })();
