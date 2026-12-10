// WordPress AJAX URL
    const ajaxUrl = '/api/collection';
    // 分享功能（已移动到下方）
    async function copyShareUrl() {
        const shareUrlInput = document.getElementById('shareUrlInput');
        const copySuccess = document.getElementById('copySuccess');
        const copyBtn = document.querySelector('.copy-url-btn');
        // 禁用按钮防止重复点击
        copyBtn.disabled = true;
        copyBtn.textContent = 'Copying...';
        try {
            // 优先使用现代的 Clipboard API
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(shareUrlInput.value);
                copySuccess.style.display = 'inline';
                copySuccess.classList.add('show');
            } else {
                // 回退到传统方法
                shareUrlInput.select();
                shareUrlInput.setSelectionRange(0, 99999);
                const successful = document.execCommand('copy');
                if (successful) {
                    copySuccess.style.display = 'inline';
                    copySuccess.classList.add('show');
                } else {
                    throw new Error('Copy command execution failed');
                }
            }
            // 恢复按钮状态
            copyBtn.disabled = false;
            copyBtn.textContent = 'Copy Link';
            // 3秒后隐藏提示
            setTimeout(() => {
                copySuccess.classList.remove('show');
                setTimeout(() => {
                    copySuccess.style.display = 'none';
                }, 300);
            }, 3000);
        } catch (err) {
            console.error('Copy failed:', err);
            copyBtn.disabled = false;
            copyBtn.textContent = 'Copy Link';
            // 移动端友好的错误提示
            if (window.innerWidth <= 768) {
                copySuccess.textContent = 'Copy failed, please long press the link to copy manually';
                copySuccess.style.color = '#dc3545';
                copySuccess.style.display = 'block';
                setTimeout(() => {
                    copySuccess.classList.remove('show');
                    setTimeout(() => {
                        copySuccess.style.display = 'none';
                        copySuccess.textContent = 'Link copied!';
                        copySuccess.style.color = '#28a745';
                    }, 300);
                }, 5000);
            } else {
                alert('Copy failed, please manually copy the link');
            }
        }
    }
    // 点击模态框外部关闭
    window.onclick = function (event) {
        const modal = document.getElementById('shareModal');
        if (event.target === modal) {
            closeShareModal();
        }
    }
    // 键盘事件支持
    document.addEventListener('keydown', function (event) {
        const modal = document.getElementById('shareModal');
        if (event.key === 'Escape' && modal.style.display === 'block') {
            closeShareModal();
        }
    });
    function generateShareToken() {
        return new Promise((resolve, reject) => {
            fetch(ajaxUrl + '?action=generate_share_token', { credentials: 'same-origin' })
                .then(res => res.json())
                .then(res => {
                    resolve(res.data.share_url)
                    //console.log('token', res.data.share_url)
                }).catch(err => {
                    reject(err)
                })
        })
    }
    // 防止模态框内容滚动时影响背景页面滚动
    async function openShareModal() {
        const modal = document.getElementById('shareModal');
        const shareUrlInput = document.getElementById('shareUrlInput');
        const shareBtn = document.querySelector('.share-wishlist-btn');
        // 设置按钮为loading状态
        shareBtn.disabled = true;
        shareBtn.innerHTML = `
            <svg viewBox="0 0 24 24" fill="currentColor" style="animation: spin 1s linear infinite;">
                <path d="M12,4V2A10,10 0 0,0 2,12H4A8,8 0 0,1 12,4Z" />
            </svg>
            Genarating...
        `;
        try {
            // 生成分享链接（当前页面URL）
            const shareUrl = await generateShareToken();
            shareUrlInput.value = shareUrl;
            // 防止背景滚动
            document.body.style.overflow = 'hidden';
            modal.style.display = 'block';
            // 触发动画
            setTimeout(() => {
                modal.classList.add('show');
            }, 10);
            // 聚焦到输入框（移动端友好）
            setTimeout(() => {
                shareUrlInput.focus();
                shareUrlInput.select();
            }, 350);
        } catch (error) {
            console.error('Generate share link failed:', error);
            alert('Generate share link failed, please try again');
        } finally {
            // 恢复按钮状态
            shareBtn.disabled = false;
            shareBtn.innerHTML = `
                <svg viewBox="0 0 24 24" fill="currentColor">
                    <path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z" />
                </svg>
                Share Wishlist
            `;
        }
    }
    function closeShareModal() {
        const modal = document.getElementById('shareModal');
        // 移除动画类
        modal.classList.remove('show');
        // 延迟隐藏模态框，等待动画完成
        setTimeout(() => {
            modal.style.display = 'none';
            // 恢复背景滚动
            document.body.style.overflow = '';
        }, 300);
        // 隐藏复制成功提示
        const copySuccess = document.getElementById('copySuccess');
        copySuccess.classList.remove('show');
        setTimeout(() => {
            copySuccess.style.display = 'none';
            copySuccess.textContent = '已复制！';
            copySuccess.style.color = '#28a745';
        }, 300);
    }
    /* 登录弹窗相关 */
    function openLoginModal() {
        const modal = document.getElementById('loginModal');
        document.body.style.overflow = 'hidden';
        modal.style.display = 'block';
        setTimeout(() => modal.classList.add('show'), 10);
        setTimeout(() => {
            const userInput = document.getElementById('loginUsername');
            if (userInput) { userInput.focus(); }
        }, 350);
        // 清空上次错误
        const errorEl = document.getElementById('loginError');
        if (errorEl) { errorEl.style.display = 'none'; errorEl.textContent = ''; errorEl.classList.remove('show'); }
    }
    function closeLoginModal() {
        const modal = document.getElementById('loginModal');
        modal.classList.remove('show');
        setTimeout(() => {
            modal.style.display = 'none';
            document.body.style.overflow = '';
            const errorEl = document.getElementById('loginError');
            if (errorEl) { errorEl.style.display = 'none'; errorEl.textContent = ''; errorEl.classList.remove('show'); }
        }, 300);
    }
    async function submitLogin() {
        const username = document.getElementById('loginUsername').value.trim();
        const password = document.getElementById('loginPassword').value;
        const remember = document.getElementById('loginRemember').checked;
        const btn = document.getElementById('loginSubmitBtn');
        const errorEl = document.getElementById('loginError');
        btn.disabled = true;
        btn.textContent = 'Logging in...';
        errorEl.style.display = 'none';
        errorEl.textContent = '';
        try {
            const fd = new FormData();
            fd.append('action', 'ajax_login');
            fd.append('username', username);
            fd.append('password', password);
            fd.append('remember', remember ? '1' : '0');
            const res = await fetch(ajaxUrl, {
                method: 'POST',
                body: fd,
                credentials: 'same-origin'
            }).then(r => r.json());
            if (res.success) {
                closeLoginModal();
                // 刷新页面以重新加载心愿单
                location.reload();
            } else {
                const raw = (res && res.data && typeof res.data === 'object' && res.data.message) ? res.data.message : (res && res.data ? res.data : 'Login failed');
                const tmp = document.createElement('div');
                tmp.innerHTML = String(raw);
                const msg = (tmp.textContent || tmp.innerText || 'Login failed').trim();
                errorEl.textContent = msg;
                errorEl.style.display = 'block';
                errorEl.classList.add('show');
            }
        } catch (e) {
            console.error('Login error:', e);
            errorEl.textContent = 'Network error, please try again';
            errorEl.style.display = 'block';
            errorEl.classList.add('show');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Login';
        }
    }
    // 取消收藏函数
    function removeFromWishlist(productId, itemElement, buttonElement) {
        // 禁用按钮防止重复点击
        buttonElement.disabled = true;
        buttonElement.textContent = 'Removing...';
        // 创建FormData对象
        const formData = new FormData();
        formData.append('action', 'toggle_wishlist');
        formData.append('product_id', productId);
        fetch(ajaxUrl, {
            method: 'POST',
            body: formData,
            credentials: 'same-origin'
        })
            .then(res => res.json())
            .then(res => {
                if (res.success && res.data.status === 'removed') {
                    // 成功移除，添加淡出动画然后移除元素
                    itemElement.style.transition = 'opacity 0.3s ease-out';
                    itemElement.style.opacity = '0';
                    setTimeout(() => {
                        itemElement.remove();
                        // 检查是否还有商品，如果没有则显示空状态
                        const container = document.getElementById('wishlist-container');
                        if (container.children.length === 0) {
                            container.innerHTML = '<div class="wishlist-empty"><p>No Data</p></div>';
                            // 隐藏分享按钮
                            const shareContainer = document.querySelector('.share-container');
                            shareContainer.style.display = 'none';
                        }
                    }, 300);
                } else {
                    // 失败时恢复按钮状态
                    buttonElement.disabled = false;
                    buttonElement.textContent = 'Remove';
                    alert(res.data || 'Remove failed, please try again');
                }
            })
            .catch(err => {
                console.error('Remove failed:', err);
                buttonElement.disabled = false;
                buttonElement.textContent = 'Remove';
                alert('Network error, please try again');
            });
    }
    // 显示loading状态
    const container = document.getElementById('wishlist-container');
    container.innerHTML = '<div class="loading-container"><div class="loading-spinner"></div><p>Loading Wishlist...</p></div>';
    //获取收藏列表
    fetch(ajaxUrl + '?action=get_wishlist_products', { credentials: 'same-origin' })
        .then(res => res.json())
        .then(res => {
            const container = document.getElementById('wishlist-container');
            const shareContainer = document.querySelector('.share-container');
            if (res.success && res.data.products) {
                if (res.data.products.length === 0) {
                    container.innerHTML = '<div class="wishlist-empty"><p>No Data</p></div>';
                    // 隐藏分享按钮
                    shareContainer.style.display = 'none';
                    return;
                }
                // 显示分享按钮
                shareContainer.style.display = 'block';
                // 清空loading状态
                container.innerHTML = '';
                res.data.products.forEach(product => {
                    // 创建链接容器
                    const itemLink = document.createElement('a');
                    itemLink.href = product.permalink || `/hcinfo?pid=${product.id}`;
                    itemLink.className = 'wishlist-item';
                    itemLink.style.textDecoration = 'none';
                    itemLink.style.color = 'inherit';
                    // 商品图片
                    const img = document.createElement('img');
                    if (product.image && product.image[0]) {
                        img.src = product.image[0];
                        img.alt = product.name;
                    } else {
                        img.src = '/assets/brand/product-placeholder.svg';
                        img.alt = 'No image available';
                    }
                    // 商品信息容器
                    const infoDiv = document.createElement('div');
                    infoDiv.className = 'wishlist-item-info';
                    // 商品标题
                    const titleDiv = document.createElement('div');
                    titleDiv.className = 'wishlist-item-title two-row';
                    titleDiv.textContent = product.name;
                    // 商品描述
                    const descDiv = document.createElement('div');
                    descDiv.className = 'wishlist-item-description';
                    descDiv.innerHTML = product.short_description || 'No short description available';
                    // 操作按钮容器
                    const actionDiv = document.createElement('div');
                    actionDiv.style.display = 'flex';
                    actionDiv.style.justifyContent = 'flex-end';
                    actionDiv.style.marginTop = '10px';
                    // 取消收藏按钮
                    const removeBtn = document.createElement('button');
                    removeBtn.className = 'remove-wishlist-btn';
                    removeBtn.textContent = 'Remove';
                    removeBtn.onclick = function (e) {
                        e.preventDefault(); // 阻止链接跳转
                        e.stopPropagation(); // 阻止事件冒泡
                        removeFromWishlist(product.id, itemLink, removeBtn);
                    };
                    actionDiv.appendChild(removeBtn);
                    // 组装元素
                    infoDiv.appendChild(titleDiv);
                    infoDiv.appendChild(descDiv);
                    infoDiv.appendChild(actionDiv);
                    itemLink.appendChild(img);
                    itemLink.appendChild(infoDiv);
                    container.appendChild(itemLink);
                });
            } else {
                container.innerHTML = `
                    <div class="wishlist-empty">
                        <p>Please login to view wishlist</p>
                        <button class="share-wishlist-btn" onclick="openLoginModal()">Login</button>
                    </div>
                `;
                // 隐藏分享按钮
                shareContainer.style.display = 'none';
            }
        })
        .catch(err => {
            console.error('获取收藏列表失败:', err);
            const container = document.getElementById('wishlist-container');
            const shareContainer = document.querySelector('.share-container');
            container.innerHTML = '<div class="wishlist-empty"><p>Loading failed, please refresh to try again</p></div>';
            // 隐藏分享按钮
            shareContainer.style.display = 'none';
        });
