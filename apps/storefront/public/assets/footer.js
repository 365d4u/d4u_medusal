// Subscription submit: frontend validation + call backend API
    (function () {
        var form = document.getElementById('subscribe-form');
        var success = document.getElementById('subscribe-success');
        var emailInput = form ? form.querySelector('input[type="email"]') : null;
        function isValidEmail(email) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email); }
        if (form) {
            form.addEventListener('submit', function (e) {
                e.preventDefault();
                var email = emailInput ? emailInput.value.trim() : '';
                if (!isValidEmail(email)) {
                    success.textContent = 'Please enter a valid email address';
                    success.classList.add('show');
                    return;
                }
                success.textContent = 'Submitting...';
                success.classList.add('show');
                fetch('/api/catalog?action=subscribe_newsletter', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: new URLSearchParams({ email: email }).toString()
                }).then(function (res) { return res.json(); })
                    .then(function (data) {
                        if (data && data.status === 200) {
                            success.textContent = 'Thanks for subscribing!';
                            form.reset();
                        } else {
                            success.textContent = (data && data.msg) ? data.msg : 'Subscription failed, please try again later.';
                        }
                    }).catch(function () {
                        success.textContent = 'Network error, please try again later.';
                    });
            });
        }
        // Mobile accordion (Service / Information / Category)
        function enableFooterAccordion() {
            var columns = document.querySelectorAll('.footer-column');
            var mq = window.matchMedia('(max-width: 900px)');
            var key = 'footerAccordionState';
            var states = {};
            try { states = JSON.parse(localStorage.getItem(key) || '{}'); } catch (_) {}
            function applyState() {
                if (mq.matches) {
                    columns.forEach(function (col) {
                        var title = col.querySelector('.footer-title');
                        var name = title ? title.textContent.trim() : '';
                        var def = name === 'Service' || name === 'Category';
                        var open = states.hasOwnProperty(name) ? !!states[name] : def;
                        if (open) { col.classList.add('open'); if (title) title.setAttribute('aria-expanded', 'true'); }
                        else { col.classList.remove('open'); if (title) title.setAttribute('aria-expanded', 'false'); }
                    });
                } else {
                    columns.forEach(function (col) { col.classList.add('open'); var t = col.querySelector('.footer-title'); if (t) t.setAttribute('aria-expanded', 'true'); });
                }
            }
            columns.forEach(function (col) {
                var title = col.querySelector('.footer-title');
                if (!title || title.dataset.bound) return;
                title.setAttribute('role', 'button');
                title.setAttribute('tabindex', '0');
                title.setAttribute('aria-expanded', 'false');
                function toggle() {
                    var opened = col.classList.toggle('open');
                    title.setAttribute('aria-expanded', opened ? 'true' : 'false');
                    var name = title.textContent.trim();
                    states[name] = opened;
                    try { localStorage.setItem(key, JSON.stringify(states)); } catch (_) {}
                }
                title.addEventListener('click', toggle);
                title.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
                title.dataset.bound = '1';
            });
            applyState();
            window.addEventListener('resize', applyState);
        }
        enableFooterAccordion();
    })();
