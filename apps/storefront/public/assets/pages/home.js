document.addEventListener('DOMContentLoaded', function () {
		// 页面加载完成后执行的代码
		console.log('页面加载完成');
		// 加载首页配置（轮播、热门标签、分类、视频）
		// 移除重复调用，统一在下方延迟初始化块中调用
		// 加载评论数据
		loadReviews();
	});
	document.addEventListener('DOMContentLoaded', function () {
		const modal = document.getElementById('image-modal');
		if (modal) {
			const closeBtn = modal.querySelector('.image-modal-close');
			if (closeBtn) {
				closeBtn.addEventListener('click', function (e) {
					e.preventDefault();
					closeImageModal();
				});
			}
			modal.addEventListener('click', function (e) {
				if (e.target === modal) closeImageModal();
			});
		}
		document.addEventListener('keydown', function (e) {
			if (e.key === 'Escape') closeImageModal();
		});
	});
	// 加载评论数据
	async function loadReviews() {
		const saysListContainer = document.querySelector('.says-list');
		// 显示加载状态
		saysListContainer.innerHTML = '<div class="loading-reviews">Loading customer reviews...</div>';
		try {
			// 构建API请求URL - 获取前4条评论
			const apiUrl = '/api/catalog?action=reviews&per_page=10&page=1&sort_by=date_desc';
			// 发送API请求
			const response = await fetch(apiUrl);
			const data = await response.json();
			const reviewsPayload = (data && data.data && Array.isArray(data.data.reviews)) ? data.data.reviews : (Array.isArray(data.reviews) ? data.reviews : []);
			if (reviewsPayload.length > 0) {
				displayReviews(reviewsPayload);
			} else {
				saysListContainer.innerHTML = '<div class="error-message">No customer reviews</div>';
			}
		} catch (error) {
			console.error('Error loading reviews:', error);
			saysListContainer.innerHTML = '<div class="error-message">Failed to load reviews, please try again later</div>';
		}
	}
	// 显示评论数据
	function displayReviews(reviews) {
        const container=document.querySelector('.says-list');
        const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
        const safeUrl=value=>{try{const url=new URL(value,location.origin);return ['https:','http:'].includes(url.protocol)?esc(url.href):'';}catch{return '';}};
        container.innerHTML=reviews.map(review=>{
          const media=(review.media||[]).find(m=>['image','video'].includes(m.type)&&m.url);
          const url=media&&safeUrl(media.preview_url||media.url);
          const visual=url?(media.type==='video'?`<video src="${url}" playsinline muted autoplay loop preload="metadata" aria-label="Customer review video"></video>`:`<img src="${url}" alt="Customer review" loading="lazy">`):'';
          return `<article class="review-card">${visual?`<div class="review-media">${visual}</div>`:''}${review.title?`<div class="review-title">${esc(review.title)}</div>`:''}<div class="review-content">${esc(review.content)}</div><div class="review-customer"><div class="reviewer-info"><h4>${esc(review.reviewer_name||'Anonymous')}</h4><div class="review-date">${esc(formatDate(review.review_date))}</div></div></div></article>`;
        }).join('')||'<p>No customer reviews</p>';
        container.querySelectorAll('.review-media img').forEach(img=>{img.tabIndex=0;img.setAttribute('role','button');img.onclick=()=>openImageModal(img.src);img.onkeydown=e=>{if(e.key==='Enter')openImageModal(img.src);};});
        if(window.IntersectionObserver){const observer=new IntersectionObserver(entries=>entries.forEach(({target,isIntersecting})=>{if(isIntersecting)target.play().catch(()=>{});else target.pause();}),{root:container});container.querySelectorAll('video').forEach(v=>observer.observe(v));}
    }
    function generateStars(rating) {
		const fullStars = Math.floor(rating);
		const emptyStars = 5 - fullStars;
		let starsHtml = '';
		// 添加实心星星
		for (let i = 0; i < fullStars; i++) {
			starsHtml += '<span class="star">★</span>';
		}
		// 添加空心星星
		for (let i = 0; i < emptyStars; i++) {
			starsHtml += '<span class="star empty">★</span>';
		}
		return starsHtml;
	}
	// 格式化日期
	function formatDate(dateString) {
		const date = new Date(dateString);
		const now = new Date();
		const diffTime = Math.abs(now - date);
		const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
		if (diffDays === 1) {
			return '1 day ago';
		} else if (diffDays < 30) {
			return `${diffDays} days ago`;
		} else if (diffDays < 365) {
			const months = Math.floor(diffDays / 30);
			return `${months} months ago`;
		} else {
			const years = Math.floor(diffDays / 365);
			return `${years} years ago`;
		}
	}
	// 生成媒体文件HTML
	function generateMediaHtml(media) {
		if (!media || media.length === 0) {
			return '';
		}
		// 只显示第一个媒体文件，占满卡片宽度
		const firstMedia = media[0];
		let mediaHtml = '';
		if (firstMedia.type === 'image') {
			mediaHtml = `<img src="${firstMedia.url}" alt="Review image" onclick="openImageModal('${firstMedia.url}')">`;
		} else if (firstMedia.type === 'video') {
			mediaHtml = `<video src="${firstMedia.url}" playsinline muted autoplay></video>`;
		}
		return mediaHtml ? `<div class="review-media">${mediaHtml}</div>` : '';
	}
	// 打开图片模态框（可选功能）
	function openImageModal(imageUrl) {
		const isMobile = window.matchMedia('(max-width: 767px)').matches;
		if (isMobile) {
			window.open(imageUrl, '_blank');
			return;
		}
		const modal = document.getElementById('image-modal');
		if (!modal) {
			window.open(imageUrl, '_blank');
			return;
		}
		const img = modal.querySelector('img');
		img.src = imageUrl;
		modal.style.display = 'flex';
		document.body.style.overflow = 'hidden';
	}
	function closeImageModal() {
		const modal = document.getElementById('image-modal');
		if (!modal) return;
		modal.style.display = 'none';
		const img = modal.querySelector('img');
		if (img) img.src = '';
		document.body.style.overflow = '';
	}
	// 轮播相关变量
	let currentSlide = 0;
	let totalSlides = 0;
	let autoPlayInterval = null;
	// 初始化轮播
	function initCarousel() {
		const slides = document.querySelectorAll('.carousel-slide');
		const indicators = document.querySelectorAll('.indicator');
		totalSlides = slides.length;
		// 如果没有幻灯片，直接返回
		if (totalSlides === 0) return;
		// 确保第一张图片显示
		if (slides.length > 0) {
			slides[0].classList.add('active');
		}
		if (indicators.length > 0) {
			indicators[0].classList.add('active');
		}
		if (totalSlides <= 1) {
			var btns = document.querySelectorAll('.carousel-btn');
			btns.forEach(function(b){ b.style.display = 'none'; });
			var indContainer = document.querySelector('.carousel-indicators');
			if (indContainer) indContainer.style.display = 'none';
			return;
		}
		// 开始自动播放
		startAutoPlay();
		// 添加鼠标悬停暂停功能
		const carouselContainer = document.querySelector('.carousel-container');
		if (carouselContainer) {
			carouselContainer.addEventListener('mouseenter', stopAutoPlay);
			carouselContainer.addEventListener('mouseleave', startAutoPlay);
		}
		// 添加触摸滑动支持
		addTouchSupport();
	}
	// 切换幻灯片
	function changeSlide(direction) {
		if (totalSlides <= 1) return;
		const slides = document.querySelectorAll('.carousel-slide');
		const indicators = document.querySelectorAll('.indicator');
		// 移除当前slide和指示器的活动状态
		slides[currentSlide].classList.remove('active');
		indicators[currentSlide].classList.remove('active');
		// 计算新的索引
		currentSlide += direction;
		if (currentSlide >= totalSlides) {
			currentSlide = 0;
		} else if (currentSlide < 0) {
			currentSlide = totalSlides - 1;
		}
		// 添加新slide和指示器的活动状态
		slides[currentSlide].classList.add('active');
		indicators[currentSlide].classList.add('active');
	}
	// 跳转到指定幻灯片
	function goToSlide(index) {
		if (totalSlides <= 1) return;
		const slides = document.querySelectorAll('.carousel-slide');
		const indicators = document.querySelectorAll('.indicator');
		// 如果是同一张图片，不执行切换
		if (index === currentSlide) return;
		// 移除当前slide和指示器的活动状态
		slides[currentSlide].classList.remove('active');
		indicators[currentSlide].classList.remove('active');
		// 设置新的索引
		currentSlide = index;
		// 添加新slide和指示器的活动状态
		slides[currentSlide].classList.add('active');
		indicators[currentSlide].classList.add('active');
	}
	// 开始自动播放
	function startAutoPlay() {
		if (totalSlides <= 1) return;
		stopAutoPlay(); // 先清除现有的定时器
		autoPlayInterval = setInterval(() => {
			changeSlide(1);
		}, 10000); // 每5秒切换一次
	}
	// 停止自动播放
	function stopAutoPlay() {
		if (autoPlayInterval) {
			clearInterval(autoPlayInterval);
			autoPlayInterval = null;
		}
	}
	// 添加触摸滑动支持
	function addTouchSupport() {
		const carouselContainer = document.querySelector('.carousel-container');
		if (!carouselContainer) return;
		let startX = 0;
		let startY = 0;
		let endX = 0;
		let endY = 0;
		carouselContainer.addEventListener('touchstart', function (e) {
			startX = e.touches[0].clientX;
			startY = e.touches[0].clientY;
		}, { passive: true });
		carouselContainer.addEventListener('touchend', function (e) {
			endX = e.changedTouches[0].clientX;
			endY = e.changedTouches[0].clientY;
			const deltaX = endX - startX;
			const deltaY = endY - startY;
			// 确保是水平滑动而不是垂直滑动
			if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 50) {
				if (deltaX > 0) {
					// 向右滑动，显示上一张
					changeSlide(-1);
				} else {
					// 向左滑动，显示下一张
					changeSlide(1);
				}
			}
		}, { passive: true });
	}
	// 键盘导航支持
	document.addEventListener('keydown', function (e) {
		if (e.key === 'ArrowLeft') {
			changeSlide(-1);
		} else if (e.key === 'ArrowRight') {
			changeSlide(1);
		}
	});
	// Tags 商品查询功能
	let currentTag = '';
	let currentPage = 1;
	let isLoading = false;
    let totalPages = 1;
    let infiniteScrollBound = false;
    // 统一加载首页配置
    async function loadHomepageConfig() {
        try {
            const isMobile = window.matchMedia('(max-width: 767px)').matches ? 1 : 0;
            const resp = await fetch(`/api/catalog?action=homepage_settings&is_mobile=${isMobile}`);
            const json = await resp.json();
            const payload = json && json.data ? json.data : json;
            // 渲染轮播
            if (Array.isArray(payload.slides)) renderSlides(payload.slides);
            // 渲染热门标签
            if (Array.isArray(payload.hot_tags)) renderTags(payload.hot_tags);
            // 渲染 Collections
            if (Array.isArray(payload.collections)) renderCollections(payload.collections);
            // 渲染分类
            if (Array.isArray(payload.categories)) renderCategories(payload.categories);
            // 渲染视频
            if (Array.isArray(payload.videos)) renderVideos(payload.videos);
            // 渲染直播广告
            if (payload.live_ad) renderLiveAd(payload.live_ad);
            // 初始化与视频相关的交互
            initVideoScrollControl();
            initVideoHoverAndAutoplay(true);
            initVideoStatusIcons();
        } catch (e) {
            console.error('Failed to load homepage settings', e);
            // Fallback: 使用示例数据以便静态预览
            const demo = {
                slides: [
                    { pc_image_url: 'https://images.unsplash.com/photo-1512436991641-6745cdb1723f?q=80&w=2000&auto=format&fit=crop', mobile_image_url: 'https://images.unsplash.com/photo-1512436991641-6745cdb1723f?q=80&w=800&auto=format&fit=crop', link_url: '#' },
                    { pc_image_url: 'https://images.unsplash.com/photo-1454165804606-c3d57bc86b40?q=80&w=2000&auto=format&fit=crop', mobile_image_url: 'https://images.unsplash.com/photo-1454165804606-c3d57bc86b40?q=80&w=800&auto=format&fit=crop', link_url: '#' }
                ],
                hot_tags: [
                    { slug: 'all', name: 'All' },
                    { slug: 'ring', name: 'Ring' },
                    { slug: 'chain', name: 'Chain' }
                ],
                categories: [
                    { name: 'Pendant', pc_image_url: 'https://www.aporro.com/cdn/shop/files/PC-US_af66c9c1-a811-413a-b2a2-91fd8cd9fdcf.jpg?v=1755152700&width=2000', mobile_image_url: 'https://www.aporro.com/cdn/shop/files/PC-US_af66c9c1-a811-413a-b2a2-91fd8cd9fdcf.jpg?v=1755152700&width=1000', link_url: '#' },
                    { name: 'Chain', pc_image_url: 'https://www.aporro.com/cdn/shop/files/men_s_chain-US-PC.png?v=1750156366&width=2000', mobile_image_url: 'https://www.aporro.com/cdn/shop/files/men_s_chain-US-PC.png?v=1750156366&width=1000', link_url: '#' }
                ],
                videos: [
                    { title: 'Demo 1', video_url: 'https://filesamples.com/samples/video/mp4/sample_960x540.mp4', poster_url: '' },
                    { title: 'Demo 2', video_url: 'https://filesamples.com/samples/video/mp4/sample_640x360.mp4', poster_url: '' },
                    { title: 'Demo 3', video_url: 'https://filesamples.com/samples/video/mp4/sample_1280x720.mp4', poster_url: '' }
                ]
            };
            renderSlides(demo.slides);
            renderTags(demo.hot_tags);
            renderCategories(demo.categories);
            renderVideos(demo.videos);
            initVideoScrollControl();
            initVideoHoverAndAutoplay(true);
            initVideoStatusIcons();
        }
    }
    // 渲染轮播
    function renderSlides(slides) {
        const wrapper = document.querySelector('.carousel-wrapper');
        const indicators = document.querySelector('.carousel-indicators');
        if (!wrapper || !indicators) return;
        if (!slides || slides.length === 0) {
            wrapper.innerHTML = '';
            indicators.innerHTML = '';
            return;
        }
        const isMobile = window.matchMedia('(max-width: 767px)').matches;
        const html = slides.map((s, idx) => {
            const pcImg = s.pc_image_url || s.image_url || '';
            const mbImg = s.mobile_image_url || s.image_url || '';
            const video = s.video_url || '';
            const poster = isMobile ? mbImg : pcImg;
            const mediaHtml = video
                ? `<video src="${video}" poster="${poster}" preload="none" playsinline muted autoplay loop></video>`
                : `
                <picture>
                    <source media="(max-width: 767px)" srcset="${mbImg}">
                    <img src="${pcImg}" alt="Slide ${idx + 1}">
                </picture>`;
            const inner = s.link_url ? `<a href="${s.link_url}">${mediaHtml}</a>` : mediaHtml;
            return `<div class="carousel-slide${idx === 0 ? ' active' : ''}">${inner}</div>`;
        }).join('');
        wrapper.innerHTML = html;
        indicators.innerHTML = slides.map((_, i) => `<button class="indicator${i===0?' active':''}" onclick="goToSlide(${i})"></button>`).join('');
        // 初始化轮播交互
        if (typeof initCarousel === 'function') {
            initCarousel();
        }
    }
    // 渲染热门标签按钮
    function renderTags(tags) {
        const container = document.querySelector('.tag-buttons');
        if (!container) return;
        container.innerHTML = '';
        // if (!tags || tags.length === 0) {
        //     const btn = document.createElement('button');
        //     btn.className = 'tag-btn active';
        //     btn.setAttribute('data-tag', 'all');
        //     btn.textContent = 'All';
        //     btn.addEventListener('click', function () { selectTag('all', btn); });
        //     container.appendChild(btn);
        //     loadProductsByTag('all');
        //     return;
        // }
        tags.forEach((tagObj, idx) => {
            const btn = document.createElement('button');
            btn.className = 'tag-btn' + (idx === 0 ? ' active' : '');
            btn.setAttribute('data-tag', tagObj.slug);
            btn.textContent = tagObj.name;
            btn.addEventListener('click', function () { selectTag(tagObj.slug, btn); });
            container.appendChild(btn);
        });
        // 默认加载第一个标签的商品
		currentTag = tags[0].slug;
        // 初始化 More 链接
        const hotMoreLink = document.getElementById('hot-more-link');
        if (hotMoreLink && currentTag) {
             if (currentTag === 'all') {
                hotMoreLink.href = '/list/';
            } else {
				console.log(currentTag);
				if(currentTag==='flash-sale'){
					hotMoreLink.href = '/flash-sale/';
				}else{
                	hotMoreLink.href = `/list/?tags=${encodeURIComponent(currentTag)}`;
				}
            }
        }
        loadProductsByTag(tags[0].slug);
    }
    // 渲染分类
    function renderCategories(categories) {
        const container = document.querySelector('.category-list');
        if (!container) return;
        container.innerHTML = '';
        const isMobile = window.matchMedia('(max-width: 767px)').matches;
        const itemsHtml = categories.map((c, idx) => {
            const pcImg = c.pc_image_url || c.image_url || '';
            const mbImg = c.mobile_image_url || c.image_url || '';
            const video = c.video_url || '';
            const href = c.link_url || c.url || '#';
            const poster = isMobile ? mbImg : pcImg;
            const mediaHtml = video
                ? `<video src="${video}" poster="${poster}" playsinline muted autoplay loop></video>`
                : `
                        <picture>
                            <source media="(max-width: 767px)" srcset="${mbImg}">
                            <img src="${pcImg}" alt="${c.name || 'Category '+(idx+1)}">
                        </picture>`;
            return `
                <div class="category-item">
                    <a href="${href}">
                        ${mediaHtml}
                    </a>
                </div>`;
        }).join('');
        container.innerHTML = itemsHtml;
    }
    // 渲染 Collections
    let currentCollectionId = '';
    let isCollectionLoading = false;
    function renderCollections(collections) {
        const section = document.querySelector('.collections-section');
        const container = document.querySelector('.collection-buttons');
        if (!section || !container) return;
        if (!collections || collections.length === 0) {
            section.style.display = 'none';
            return;
        }
        section.style.display = 'block';
        container.innerHTML = '';
        collections.forEach((c, idx) => {
            const btn = document.createElement('button');
            btn.className = 'tag-btn' + (idx === 0 ? ' active' : '');
            btn.setAttribute('data-id', c.id);
            btn.setAttribute('data-slug', c.slug);
            btn.textContent = c.name;
            btn.addEventListener('click', function () { selectCollection(c.id, c.slug, btn); });
            container.appendChild(btn);
        });
        // 默认加载第一个
        if (collections.length > 0) {
            currentCollectionId = collections[0].id;
            // 更新 More 链接
            const moreLink = document.getElementById('collection-more-link');
            if (moreLink) {
                moreLink.href = `/list/?collections=${collections[0].slug}`;
            }
            loadProductsByCollection(currentCollectionId);
        }
        // 初始化滚动控制
        initCollectionScrollControl();
    }
    function selectCollection(id, slug, btn) {
        if (isCollectionLoading || id == currentCollectionId) return;
        // Update UI
        document.querySelectorAll('.collection-buttons .tag-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        // Scroll into view
        scrollTagIntoLeft(btn); // Reuse existing helper
        currentCollectionId = id;
        // Update More Link
        const moreLink = document.getElementById('collection-more-link');
        if (moreLink) {
            moreLink.href = `/list/?collections=${slug}`;
        }
        loadProductsByCollection(id);
    }
    async function loadProductsByCollection(id) {
        const container = document.getElementById('collection-products-container');
        if (!container) return;
        isCollectionLoading = true;
        container.innerHTML = '<div class="loading">Loading collection products...</div>';
        try {
            const apiUrl = `/api/catalog?action=products_by_collection&collections=${id}&per_page=12`;
            const resp = await fetch(apiUrl);
            const data = await resp.json();
            if (data.status === 200 && data.data) {
                 displayCollectionProducts(data.data.products || []);
            } else if (data && data.products) {
                displayCollectionProducts(data.products);
            } else if (data && data.data && data.data.products) {
                 displayCollectionProducts(data.data.products);
            } else {
                container.innerHTML = '<div class="loading">No products found.</div>';
            }
        } catch (e) {
            console.error('Error loading collection products', e);
            container.innerHTML = '<div class="loading">Error loading products.</div>';
        } finally {
            isCollectionLoading = false;
        }
    }
    function displayCollectionProducts(products) {
        const container = document.getElementById('collection-products-container');
        if (!products || products.length === 0) {
            container.innerHTML = '<div class="loading">No products found.</div>';
            return;
        }
        // Reuse product card HTML generation logic?
        // Let's duplicate for safety/customization or reuse if we extract it.
        // For now, duplicate logic from displayProducts but simpler
        const html = products.map(product => {
             let tagHtml = '';
             if (product.tags && product.tags.length > 0) {
                 const tag = product.tags[0];
                 if (tag.type === 0) {
                     tagHtml = `<div style="color: orange; text-align: left; font-size: 14px; margin-bottom: 4px;">${tag.name}</div>`;
                 } else if (tag.type === 1) {
                     tagHtml = `<div style="position: absolute; top: 0; left: 0; background-color: black; color: white; padding: 4px 8px 8px 8px; font-size: 12px; z-index: 10; clip-path: polygon(0 0, 100% 0, 100% 85%, 50% 100%, 0 85%);">${tag.name}</div>`;
                 }
             }
             return `
                <a href="${product.url || '#'}" class="product-card" onclick="viewProduct(${product.id})" style="position: relative;">
                    ${product.tags && product.tags.length > 0 && product.tags[0].type === 1 ? tagHtml : ''}
                    <img src="${product.image || '/assets/brand/product-placeholder.svg'}" 
                         alt="${product.name}" 
                         class="product-image"
                         onerror="this.src='/assets/brand/product-placeholder.svg'">
                    <div class="product-info">
                        ${product.tags && product.tags.length > 0 && product.tags[0].type === 0 ? tagHtml : ''}
                        <h3 class="product-title two-row">${product.name}</h3>
                        ${product.seckill_enabled ? 
                          `<div style="font-size:14px;">
                             <span style="color: #ff0000; font-weight: bold;">From $${product.price}</span>
                             ${product.regular_price ? `<span style="text-decoration: line-through; color: #999; margin-left: 5px;">$${product.regular_price}</span>` : ''}
                           </div>` 
                        : 
                          (product.price && Number(product.price) > 0 && !product.is_semi ? '<div style="font-size:14px;"><span class="price-charge">First Desposit:</span><span>$' + product.price + '</span></div>' : '<div style="font-size:14px;"><span>From $' + product.price + '</span></div>')
                        }
                    </div>
                </a>`;
        }).join('');
        container.innerHTML = html;
        // Trigger scroll arrows update if needed
        // We can create a dedicated init for this section or reuse generic logic if adapted.
        // But for now, let's manually trigger update in initCollectionScrollControl
        initCollectionScrollControl();
    }
    function initCollectionScrollControl() {
        const section = document.querySelector('.collections-section');
        if (!section) return;
        const scrollContainer = section.querySelector('.products-scroll-container');
        const leftArrow = section.querySelector('.scroll-arrow.collection-scroll-left');
        const rightArrow = section.querySelector('.scroll-arrow.collection-scroll-right');
        if (!scrollContainer || !leftArrow || !rightArrow) return;
         // Calculate scroll distance
         function getScrollDistance() {
            const isMobile = window.innerWidth <= 767;
            if (isMobile) return 0;
            const productCard = scrollContainer.querySelector('.product-card');
            if (productCard) {
                const cardWidth = productCard.offsetWidth;
                const gap = 30; 
                return (cardWidth + gap) * 4;
            }
            return scrollContainer.clientWidth;
        }
        function updateArrowStates() {
             const isMobile = window.innerWidth <= 767;
             if (isMobile) {
                 leftArrow.style.display = 'none';
                 rightArrow.style.display = 'none';
                 return;
             }
             leftArrow.style.display = 'flex';
             rightArrow.style.display = 'flex';
             const scrollLeft = scrollContainer.scrollLeft;
             const maxScroll = scrollContainer.scrollWidth - scrollContainer.clientWidth;
             leftArrow.style.opacity = scrollLeft <= 1 ? '0.3' : '1';
             rightArrow.style.opacity = scrollLeft >= maxScroll - 1 ? '0.3' : '1';
             leftArrow.disabled = scrollLeft <= 1;
             rightArrow.disabled = scrollLeft >= maxScroll - 1;
        }
        leftArrow.onclick = function(e) {
            e.preventDefault();
            const d = getScrollDistance();
            if(d>0) scrollContainer.scrollBy({left: -d, behavior: 'smooth'});
        };
        rightArrow.onclick = function(e) {
            e.preventDefault();
            const d = getScrollDistance();
            if(d>0) scrollContainer.scrollBy({left: d, behavior: 'smooth'});
        };
        scrollContainer.addEventListener('scroll', updateArrowStates);
        window.addEventListener('resize', updateArrowStates);
        setTimeout(updateArrowStates, 200);
        // Observer for dynamic content
        const observer = new MutationObserver(function(mutations) {
            mutations.forEach(function(mutation) {
                if (mutation.type === 'childList') {
                    setTimeout(updateArrowStates, 100);
                }
            });
        });
        observer.observe(scrollContainer, { childList: true, subtree: true });
    }
	let homeLiveSaleCountdownTimer = null;
	let homeLiveSaleCountdownItems = [];
	function toggleHomeIntroByLiveSale(hasLiveSaleProducts) {
		const displayValue = hasLiveSaleProducts ? 'none' : '';
		const carouselContainer = document.querySelector('.carousel-container');
		const scrollBrand = document.querySelector('.scroll-brand');
		if (carouselContainer) carouselContainer.style.display = displayValue;
		if (scrollBrand) scrollBrand.style.display = displayValue;
	}
	async function loadHomeLiveSaleProducts() {
		const container = document.getElementById('home-live-sale-products');
		if (!container) return;
		const section = document.querySelector('.home-live-sale-products');
		const entry = document.querySelector('.live-sale-entry');
		if (entry) entry.style.display = 'none';
		if (section) section.style.display = 'none';
		container.innerHTML = '';
		try {
			const response = await fetch('/api/catalog?action=live_sale_products&per_page=12&page=1');
			const payload = await response.json();
			const data = payload && payload.data ? payload.data : payload;
			const products = data && Array.isArray(data.products) ? data.products : [];
			renderHomeLiveSaleProducts(products);
		} catch (error) {
			console.error('Error loading live sale products:', error);
			container.innerHTML = '';
			if (entry) entry.style.display = 'none';
			if (section) section.style.display = 'none';
			toggleHomeIntroByLiveSale(false);
		}
	}
	function renderHomeLiveSaleProducts(products) {
		const container = document.getElementById('home-live-sale-products');
		if (!container) return;
		const section = document.querySelector('.home-live-sale-products');
		const entry = document.querySelector('.live-sale-entry');
		if (homeLiveSaleCountdownTimer) {
			clearInterval(homeLiveSaleCountdownTimer);
			homeLiveSaleCountdownTimer = null;
		}
		homeLiveSaleCountdownItems = [];
		container.innerHTML = '';
		if (!products || products.length === 0) {
			if (entry) entry.style.display = 'none';
			if (section) section.style.display = 'none';
			toggleHomeIntroByLiveSale(false);
			return;
		}
		if (entry) entry.style.display = 'block';
		if (section) section.style.display = 'block';
		toggleHomeIntroByLiveSale(true);
		products.forEach(function (item) {
			const card = document.createElement('a');
			card.className = 'home-live-sale-card';
			card.href = item.url || item.edit_url || '#';
			const media = document.createElement('div');
			media.className = 'home-live-sale-card-media';
			if (item.video) {
				const video = document.createElement('video');
				video.src = item.video;
				video.autoplay = true;
				video.loop = true;
				video.muted = true;
				video.playsInline = true;
				video.setAttribute('playsinline', '');
				if (item.image) video.poster = item.image;
				media.appendChild(video);
			} else {
				const img = document.createElement('img');
				img.src = item.image || '/assets/brand/product-placeholder.svg';
				img.alt = item.name || '';
				img.onerror = function () {
					this.src = '/assets/brand/product-placeholder.svg';
				};
				media.appendChild(img);
			}
			const body = document.createElement('div');
			body.className = 'home-live-sale-card-body';
			const title = document.createElement('div');
			title.className = 'home-live-sale-card-title';
			title.textContent = item.name || '';
			const prices = document.createElement('div');
			prices.className = 'home-live-sale-card-prices';
			const priceWrapper = document.createElement('div');
			priceWrapper.className = 'home-live-sale-price-wrapper';
			const price = document.createElement('span');
			price.className = 'home-live-sale-price';
			const seckillPrice = item.seckill_price !== '' && item.seckill_price !== null && typeof item.seckill_price !== 'undefined'
				? item.seckill_price
				: item.price;
			price.textContent = seckillPrice !== '' && seckillPrice !== null && typeof seckillPrice !== 'undefined' ? 'From $' + seckillPrice : '';
			priceWrapper.appendChild(price);
			if (item.regular_price) {
				const regular = document.createElement('span');
				regular.className = 'home-live-sale-regular-price';
				regular.textContent = '$' + item.regular_price;
				priceWrapper.appendChild(regular);
			}
			prices.appendChild(priceWrapper);
			const soldValue = parseInt(item.seckill_sold);
			if (!isNaN(soldValue) && soldValue > 0) {
				const sold = document.createElement('span');
				sold.className = 'home-live-sale-sold';
				sold.textContent = item.seckill_sold + ' sold';
				prices.appendChild(sold);
			}
			const total = parseInt(item.seckill_total);
			const hasTotal = !isNaN(total) && total > 0;
			let stockRow = null;
			if (hasTotal) {
				stockRow = document.createElement('div');
				stockRow.className = 'home-live-sale-stock-row';
				const bar = document.createElement('div');
				bar.className = 'home-live-sale-stock-bar';
				const inner = document.createElement('div');
				inner.className = 'home-live-sale-stock-bar-inner';
				const soldCount = parseInt(item.seckill_sold) || 0;
				const all = total + soldCount;
				inner.style.width = (all > 0 ? (total / all) * 100 : 0) + '%';
				bar.appendChild(inner);
				const label = document.createElement('span');
				label.className = 'home-live-sale-stock-label';
				label.textContent = 'Only ' + total + ' left';
				stockRow.appendChild(bar);
				stockRow.appendChild(label);
			}
			const footer = document.createElement('div');
			footer.className = 'home-live-sale-footer';
			const progress = document.createElement('div');
			progress.className = 'home-live-sale-progress';
			const endTs = getHomeLiveSaleEndTs(item);
			if (endTs) {
				progress.innerHTML = ''
					+ '<span>Ends in</span>'
					+ '<span class="home-live-sale-countdown-box" data-part="d">00</span>'
					+ '<span class="home-live-sale-countdown-colon">d:</span>'
					+ '<span class="home-live-sale-countdown-box" data-part="h">00</span>'
					+ '<span class="home-live-sale-countdown-colon">h:</span>'
					+ '<span class="home-live-sale-countdown-box" data-part="m">00</span>'
					+ '<span class="home-live-sale-countdown-colon">m</span>';
				homeLiveSaleCountdownItems.push({ el: progress, endTs: endTs });
			} else {
				progress.textContent = 'Hot deal';
			}
			const buy = document.createElement('span');
			buy.className = 'home-live-sale-buy';
			buy.textContent = 'Buy now';
			footer.appendChild(progress);
			footer.appendChild(buy);
			body.appendChild(title);
			body.appendChild(prices);
			if (stockRow) body.appendChild(stockRow);
			body.appendChild(footer);
			card.appendChild(media);
			card.appendChild(body);
			container.appendChild(card);
		});
		if (homeLiveSaleCountdownItems.length) {
			updateHomeLiveSaleCountdowns();
			homeLiveSaleCountdownTimer = setInterval(updateHomeLiveSaleCountdowns, 1000);
		}
		initHomeLiveSaleScrollControl();
	}
	function getHomeLiveSaleEndTs(item) {
		let endTs = item.seckill_end_ts;
		if (item.seckill_end_text) {
			const parsed = new Date(item.seckill_end_text.replace(' ', 'T'));
			if (!isNaN(parsed.getTime())) endTs = Math.floor(parsed.getTime() / 1000);
		}
		endTs = Number(endTs);
		return !isNaN(endTs) && endTs > 0 ? endTs : null;
	}
	function updateHomeLiveSaleCountdowns() {
		const now = Math.floor(Date.now() / 1000);
		homeLiveSaleCountdownItems.forEach(function (item) {
			const remain = item.endTs - now;
			if (remain <= 0) {
				item.el.textContent = 'Ended';
				return;
			}
			const parts = {
				d: Math.floor(remain / 86400),
				h: Math.floor((remain % 86400) / 3600),
				m: Math.floor((remain % 3600) / 60)
			};
			Object.keys(parts).forEach(function (key) {
				const box = item.el.querySelector('[data-part="' + key + '"]');
				if (box) box.textContent = String(parts[key]).padStart(2, '0');
			});
		});
	}
	function initHomeLiveSaleScrollControl() {
		const section = document.querySelector('.home-live-sale-products');
		if (!section) return;
		const scrollContainer = section.querySelector('.home-live-sale-scroll');
		const leftArrow = section.querySelector('.home-live-sale-left');
		const rightArrow = section.querySelector('.home-live-sale-right');
		if (!scrollContainer || !leftArrow || !rightArrow) return;
		function getScrollDistance() {
			const card = scrollContainer.querySelector('.home-live-sale-card');
			if (!card) return scrollContainer.clientWidth;
			return (card.offsetWidth + 16) * 4;
		}
		function updateArrowStates() {
			if (window.innerWidth <= 767) return;
			const maxScroll = scrollContainer.scrollWidth - scrollContainer.clientWidth;
			leftArrow.style.opacity = scrollContainer.scrollLeft <= 1 ? '0.3' : '1';
			rightArrow.style.opacity = scrollContainer.scrollLeft >= maxScroll - 1 ? '0.3' : '1';
			leftArrow.disabled = scrollContainer.scrollLeft <= 1;
			rightArrow.disabled = scrollContainer.scrollLeft >= maxScroll - 1;
		}
		leftArrow.onclick = function () {
			scrollContainer.scrollBy({ left: -getScrollDistance(), behavior: 'smooth' });
		};
		rightArrow.onclick = function () {
			scrollContainer.scrollBy({ left: getScrollDistance(), behavior: 'smooth' });
		};
		scrollContainer.onscroll = updateArrowStates;
		setTimeout(updateArrowStates, 100);
	}
    // 渲染视频列表
    function renderVideos(videos) {
        const list = document.querySelector('.video .video-list');
        if (!list) return;
        list.innerHTML = '';
        const itemsHtml = videos.map((v) => {
            const posterAttr = v.poster_url ? ` poster="${v.poster_url}"` : '';
            const title = v.title ? v.title : '';
            return `
                <div class="video-item" title="${title}">
                    <video src="${v.video_url}"${posterAttr} playsinline muted autoplay loop preload="metadata"></video>
                </div>`;
        }).join('');
		            //         <button class="video-status-btn" aria-label="Toggle play">
                    //     <svg class="play-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    //         <path d="M8 5V19L19 12L8 5Z" fill="currentColor" />
                    //     </svg>
                    //     <svg class="pause-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="display: none;">
                    //         <path d="M6 4H10V20H6V4ZM14 4H18V20H14V4Z" fill="currentColor" />
                    //     </svg>
                    // </button>
        list.innerHTML = itemsHtml;
    }
    // 渲染直播广告
    function renderLiveAd(live) {
        const container = document.querySelector('.live-ad');
        if (!container) return;
        container.innerHTML = '';
        if (!live || (!live.image_url && !live.video_url)) { container.style.display = 'none'; return; }
        const href = live.link_url || '';
        const mediaHtml = live.video_url
            ? `<video src="${live.video_url}" playsinline muted autoplay loop preload="metadata"></video>`
            : `<img src="${live.image_url}" alt="Live Ad" />`;
        const inner = href ? `<a href="${href}">${mediaHtml}</a>` : mediaHtml;
        container.innerHTML = `<div class="category-item"><img class="live-ad-badge" src="https://img.3654u.top/c365/2025/11/live-icon-white.png" alt="LIVE">${inner}</div>`;
        container.style.display = '';
    }
    // 初始化视频状态图标绑定
    function initVideoStatusIcons() {
        const items = document.querySelectorAll('.video-item');
        items.forEach(function (item) {
            const video = item.querySelector('video');
            const playIcon = item.querySelector('.video-status-btn .play-icon');
            const pauseIcon = item.querySelector('.video-status-btn .pause-icon');
            const statusBtn = item.querySelector('.video-status-btn');
            function updateIcon() {
                if (!video) return;
                if (video.paused) {
                    if (playIcon) playIcon.style.display = 'block';
                    if (pauseIcon) pauseIcon.style.display = 'none';
                } else {
                    if (playIcon) playIcon.style.display = 'none';
                    if (pauseIcon) pauseIcon.style.display = 'block';
                }
            }
            if (video) {
                updateIcon();
                video.addEventListener('click', function () {
                    if (video.paused) { video.play(); } else { video.pause(); }
                });
                video.addEventListener('play', updateIcon);
                video.addEventListener('pause', updateIcon);
            }
            if (statusBtn && video) {
                statusBtn.addEventListener('click', function (e) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (video.paused) { video.play(); } else { video.pause(); }
                });
            }
        });
    }
	// 将点击的标签平滑滚动到标签容器最左侧（仅在容器可水平滚动时）
	function scrollTagIntoLeft(buttonElement) {
		const container = document.querySelector('.tag-buttons');
		if (!container) return;
		// 仅在存在水平滚动的情况下执行
		if (container.scrollWidth > container.clientWidth) {
			buttonElement.scrollIntoView({
				behavior: 'smooth',
				block: 'nearest',
				inline: 'start'
			});
		}
	}
	// 选择标签
	function selectTag(tag, buttonElement) {
		if (isLoading) return;
		// 更新按钮状态
		document.querySelectorAll('.tag-buttons:not(.collection-buttons) .tag-btn').forEach(btn => btn.classList.remove('active'));
		buttonElement.classList.add('active');
		// 点击后让该标签滑动到最左侧
		scrollTagIntoLeft(buttonElement);
		// 更新当前标签和页码
		currentTag = tag;
		currentPage = 1;
        infiniteScrollBound = false;
        // 更新 More 链接
        const hotMoreLink = document.getElementById('hot-more-link');
        if (hotMoreLink) {
            if (tag === 'all' || !tag) {
                hotMoreLink.href = '/list/';
            } else {
				console.log(tag);
				if(tag==='flash-sale'){
					hotMoreLink.href = '/flash-sale/';
				}else{
                	hotMoreLink.href = `/list/?tags=${encodeURIComponent(tag)}`;
				}
            }
        }
		// 加载商品
		loadProductsByTag(tag);
	}
	// 根据标签加载商品
	async function loadProductsByTag(tag, page = 1) {
		if (isLoading) return;
		isLoading = true;
		const container = document.getElementById('products-container');
		const paginationContainer = document.getElementById('pagination-container');
		if (page === 1) {
			container.innerHTML = '<div class="loading">Loading products...</div>';
		}
		paginationContainer.innerHTML = '';
		try {
			// 构建API请求URL
			// let apiUrl = '/api/catalog?action=products';
			// if (tag !== 'all') {
			// 	apiUrl = `/api/catalog?action=products_by_tags&tags=${encodeURIComponent(tag)}`;
			// }
			apiUrl = `/api/catalog?action=products_by_tags&tags=${encodeURIComponent(tag)}&orderby=myshop_sort`;
			apiUrl += `&per_page=12&page=${page}`;
			// 发送API请求
			const response = await fetch(apiUrl);
			const data = await response.json();
			if (data.status === 200 && data.data) {
				const payload = data.data;
				const pg = {
					current_page: payload.current_page || page,
					total_pages: payload.max_pages || ((payload.per_page && payload.total_products) ? Math.ceil(payload.total_products / payload.per_page) : 1)
				};
				currentPage = pg.current_page;
				totalPages = pg.total_pages || 1;
				displayProducts(payload.products || [], page > 1);
				displayPagination(pg);
			} else {
				container.innerHTML = '<div class="loading">No products found.</div>';
			}
		} catch (error) {
			console.error('Error loading products:', error);
			container.innerHTML = '<div class="loading">Error loading products. Please try again.</div>';
		} finally {
			isLoading = false;
		}
	}
	// 显示商品
	function displayProducts(products, append) {
		const container = document.getElementById('products-container');
		if (!products || products.length === 0) {
			if (!append) {
				container.innerHTML = '<div class="loading">No products found for this category.</div>';
			}
			return;
		}
		const productsHtml = products.map(product => {
			let tagHtml = '';
			if (product.tags && product.tags.length > 0) {
				const tag = product.tags[0];
				if (tag.type === 0) {
					tagHtml = `<div style="color: orange; text-align: left; font-size: 14px; margin-bottom: 4px;">${tag.name}</div>`;
				} else if (tag.type === 1) {
					tagHtml = `<div style="position: absolute; top: 0; left: 0; background-color: black; color: white; padding: 4px 8px 8px 8px; font-size: 12px; z-index: 10; clip-path: polygon(0 0, 100% 0, 100% 85%, 50% 100%, 0 85%);">${tag.name}</div>`;
				}
			}
			return `
			<a href="${product.url || '#'}" class="product-card" onclick="viewProduct(${product.id})" style="position: relative;">
				${product.tags && product.tags.length > 0 && product.tags[0].type === 1 ? tagHtml : ''}
				<img src="${product.image || '/assets/brand/product-placeholder.svg'}" 
					 alt="${product.name}" 
					 class="product-image"
					 onerror="this.src='/assets/brand/product-placeholder.svg'">
				<div class="product-info">
					${product.tags && product.tags.length > 0 && product.tags[0].type === 0 ? tagHtml : ''}
					<h3 class="product-title two-row">${product.name}</h3>
					${product.seckill_enabled ? 
					  `<div style="font-size:14px;">
						 <span style="color: #ff0000; font-weight: bold;">From $${product.price}</span>
						 ${product.regular_price ? `<span style="text-decoration: line-through; color: #999; margin-left: 5px;">$${product.regular_price}</span>` : ''}
					   </div>` 
					: 
					  (product.price && Number(product.price) > 0 && !product.is_semi ? '<div style="font-size:14px;"><span class="price-charge">First Desposit:</span><span>$' + product.price + '</span></div>' : '<div style="font-size:14px;"><span>From $' + product.price + '</span></div>')
					}
				</div>
			</a>
		`}).join('');
		if (append) {
			const loadingEl = container.querySelector('.loading');
			if (loadingEl) loadingEl.remove();
			container.insertAdjacentHTML('beforeend', productsHtml);
		} else {
			container.innerHTML = productsHtml;
		}
	}
	// 显示分页
	function displayPagination(pagination) {
		const container = document.getElementById('pagination-container');
		container.innerHTML = '';
		setupInfiniteScroll(pagination);
	}
	function setupInfiniteScroll(pagination) {
		if (infiniteScrollBound) return;
		const scrollContainer = document.querySelector('.products-scroll-container');
		function loadNextPage() {
			if (isLoading) return;
			if (currentPage >= totalPages) return;
			currentPage += 1;
			loadProductsByTag(currentTag, currentPage);
		}
		if (scrollContainer) {
			scrollContainer.addEventListener('scroll', function () {
				const maxScroll = scrollContainer.scrollWidth - scrollContainer.clientWidth;
				if (scrollContainer.scrollLeft >= maxScroll - 20) {
					loadNextPage();
				}
			});
		}
		window.addEventListener('scroll', function () {
			const nearBottom = window.innerHeight + window.scrollY >= document.body.offsetHeight - 200;
			if (nearBottom) {
				loadNextPage();
			}
		});
		infiniteScrollBound = true;
	}
	// 切换页码
	function changePage(page) {
		if (isLoading || page === currentPage) return;
		currentPage = page;
		loadProductsByTag(currentTag, page);
		// 滚动到商品区域
		document.querySelector('.tag-products').scrollIntoView({
			behavior: 'smooth',
			block: 'start'
		});
	}
	// 查看商品详情
	function viewProduct(productId) {
		// 这里可以跳转到商品详情页面
		console.log('View product:', productId);
		// window.location.href = `/product/${productId}`;
	}
	// 商品滚动控制功能
	function initProductScrollControl() {
        const tagSections = document.querySelectorAll('.tags');
        tagSections.forEach(section => {
            const scrollContainer = section.querySelector('.products-scroll-container');
            const leftArrow = section.querySelector('.scroll-arrow.scroll-left');
            const rightArrow = section.querySelector('.scroll-arrow.scroll-right');
            if (!scrollContainer || !leftArrow || !rightArrow) return;
            // 计算滚动距离
            function getScrollDistance() {
                const containerWidth = scrollContainer.clientWidth;
                const isMobile = window.innerWidth <= 767;
                if (isMobile) {
                    // 手机端不使用箭头控制
                    return 0;
                } else {
                    // PC端每次滚动4个商品的距离
                    const productCard = scrollContainer.querySelector('.product-card');
                    if (productCard) {
                        const cardWidth = productCard.offsetWidth;
                        const gap = 30; // CSS中定义的gap值
                        return (cardWidth + gap) * 4;
                    }
                    return containerWidth;
                }
            }
            // 更新箭头状态
            function updateArrowStates() {
                const isMobile = window.innerWidth <= 767;
                // 手机端隐藏箭头
                if (isMobile) {
                    leftArrow.style.display = 'none';
                    rightArrow.style.display = 'none';
                    return;
                }
                // PC端显示箭头并更新状态
                leftArrow.style.display = 'flex';
                rightArrow.style.display = 'flex';
                const scrollLeft = scrollContainer.scrollLeft;
                const maxScroll = scrollContainer.scrollWidth - scrollContainer.clientWidth;
                // 允许1px的误差
                leftArrow.style.opacity = scrollLeft <= 1 ? '0.3' : '1';
                rightArrow.style.opacity = scrollLeft >= maxScroll - 1 ? '0.3' : '1';
                // 禁用/启用按钮以防止重复点击
                leftArrow.disabled = scrollLeft <= 1;
                rightArrow.disabled = scrollLeft >= maxScroll - 1;
            }
            // 左箭头点击事件
            // 移除之前的事件监听器以防重复绑定（如果函数被多次调用）
            // 注意：匿名函数无法通过removeEventListener移除，这里假设init只调用一次，或者我们可以简单地克隆节点来移除监听器
            // 为简单起见，这里不处理移除，依赖于init只调用一次。如果需要多次调用，请使用cloneNode(true)替换元素。
            leftArrow.onclick = function (e) {
                e.preventDefault();
                const scrollDistance = getScrollDistance();
                if (scrollDistance > 0) {
                    scrollContainer.scrollBy({
                        left: -scrollDistance,
                        behavior: 'smooth'
                    });
                }
            };
            // 右箭头点击事件
            rightArrow.onclick = function (e) {
                e.preventDefault();
                const scrollDistance = getScrollDistance();
                if (scrollDistance > 0) {
                    scrollContainer.scrollBy({
                        left: scrollDistance,
                        behavior: 'smooth'
                    });
                }
            };
            // 监听滚动事件，更新箭头状态
            scrollContainer.addEventListener('scroll', updateArrowStates);
            // 监听窗口大小变化，重新计算箭头状态
            window.addEventListener('resize', updateArrowStates);
            // 初始化箭头状态
            setTimeout(updateArrowStates, 200);
            // 当商品加载完成后重新更新箭头状态
            const observer = new MutationObserver(function (mutations) {
                mutations.forEach(function (mutation) {
                    if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
                        setTimeout(updateArrowStates, 100);
                    }
                });
            });
            observer.observe(scrollContainer, { childList: true, subtree: true });
        });
	}
	// 加载 Fresh Drops 数据
	async function loadFreshDrops() {
		const container = document.getElementById('fresh-drops-container');
		if (!container) return;
		try {
			const apiUrl = '/api/catalog?action=products_by_date&context=d365_home_fresh_drops&per_page=12';
			const response = await fetch(apiUrl);
			const data = await response.json();
			if (data && data.data && data.data.products) {
				displayFreshDrops(data.data.products);
			} else if (data && data.products) {
				displayFreshDrops(data.products);
			} else {
				container.innerHTML = '<div class="loading">No fresh drops found.</div>';
			}
		} catch (error) {
			console.error('Error loading fresh drops:', error);
			container.innerHTML = '<div class="loading">Error loading fresh drops.</div>';
		}
	}
	// 显示 Fresh Drops 商品
	function displayFreshDrops(products) {
		const container = document.getElementById('fresh-drops-container');
		if (!products || products.length === 0) {
			container.innerHTML = '<div class="loading">No products found.</div>';
			return;
		}
		const productsHtml = products.map(product => {
			let tagHtml = '';
			if (product.tags && product.tags.length > 0) {
				const tag = product.tags[0];
				if (tag.type === 0) {
					tagHtml = `<div style="color: orange; text-align: left; font-size: 14px; margin-bottom: 4px;">${tag.name}</div>`;
				} else if (tag.type === 1) {
					tagHtml = `<div style="position: absolute; top: 0; left: 0; background-color: black; color: white; padding: 4px 8px 8px 8px; font-size: 12px; z-index: 10; clip-path: polygon(0 0, 100% 0, 100% 85%, 50% 100%, 0 85%);">${tag.name}</div>`;
				}
			}
			return `
			<a href="${product.url || '#'}" class="product-card" onclick="viewProduct(${product.id})" style="position: relative;">
				${product.tags && product.tags.length > 0 && product.tags[0].type === 1 ? tagHtml : ''}
				<img src="${product.image || '/assets/brand/product-placeholder.svg'}" 
					 alt="${product.name}" 
					 class="product-image"
					 onerror="this.src='/assets/brand/product-placeholder.svg'">
				<div class="product-info">
					${product.tags && product.tags.length > 0 && product.tags[0].type === 0 ? tagHtml : ''}
					<h3 class="product-title two-row">${product.name}</h3>
					${product.price && Number(product.price) > 0 && !product.is_semi ? '<div style="font-size:14px;"><span class="price-charge">First Desposit:</span><span>$' + product.price + '</span></div>' : '<div style="font-size:14px;"><span>From $' + product.price + '</span></div>'}
				</div>
			</a>
		`}).join('');
		container.innerHTML = productsHtml;
	}
    // 页面加载完成后初始化标签功能（改为统一接口）
    document.addEventListener('DOMContentLoaded', function () {
        // 延迟初始化，确保DOM完全加载
        setTimeout(() => {
            if (typeof loadHomepageConfig === 'function') loadHomepageConfig();
            if (typeof initProductScrollControl === 'function') initProductScrollControl();
			if (typeof loadHomeLiveSaleProducts === 'function') loadHomeLiveSaleProducts();
			if (typeof loadFreshDrops === 'function') loadFreshDrops();
        }, 100);
    });
	// 评论滑动功能
	function slideReviews(direction) {
		const saysList = document.querySelector('.says-list');
		if (!saysList) return;
		const isMobile = window.innerWidth <= 767;
		const reviewCards = saysList.querySelectorAll('.review-card');
		if (reviewCards.length === 0) return;
		const cardWidth = reviewCards[0].offsetWidth;
		const gap = 20; // CSS中设置的gap值
		const scrollAmount = isMobile ?
			(cardWidth + gap) : // 手机端：一个卡片的宽度
			(cardWidth + gap) * 4; // PC端：四个卡片的宽度
		if (direction === 'left') {
			saysList.scrollBy({
				left: -scrollAmount,
				behavior: 'smooth'
			});
		} else if (direction === 'right') {
			saysList.scrollBy({
				left: scrollAmount,
				behavior: 'smooth'
			});
		}
	}
	// 手机端触摸滑动支持
	let startX = 0;
	let startY = 0;
	let scrollLeft = 0;
	let isScrolling = false;
	let touchStartTime = 0;
	document.addEventListener('DOMContentLoaded', function () {
		const saysList = document.querySelector('.says-list');
		if (!saysList) return;
		// 触摸开始
		saysList.addEventListener('touchstart', function (e) {
			startX = e.touches[0].pageX;
			startY = e.touches[0].pageY;
			scrollLeft = saysList.scrollLeft;
			isScrolling = false;
			touchStartTime = Date.now();
		}, { passive: true });
		// 触摸移动
		saysList.addEventListener('touchmove', function (e) {
			if (!startX) return;
			const x = e.touches[0].pageX;
			const y = e.touches[0].pageY;
			const deltaX = Math.abs(x - startX);
			const deltaY = Math.abs(y - startY);
			// 判断是水平滑动还是垂直滑动
			if (!isScrolling) {
				if (deltaX > deltaY && deltaX > 10) {
					isScrolling = true;
					e.preventDefault(); // 阻止垂直滚动
				} else if (deltaY > deltaX && deltaY > 10) {
					// 垂直滑动，不处理
					return;
				}
			}
			if (isScrolling) {
				e.preventDefault();
				const walk = (x - startX) * 0.8; // 降低滑动敏感度
				saysList.scrollLeft = scrollLeft - walk;
			}
		}, { passive: false });
		// 触摸结束 - 实现卡片对齐
		saysList.addEventListener('touchend', function (e) {
			if (!isScrolling) {
				startX = 0;
				startY = 0;
				return;
			}
			const touchEndTime = Date.now();
			const touchDuration = touchEndTime - touchStartTime;
			const deltaX = e.changedTouches[0].pageX - startX;
			// 快速滑动检测
			const isQuickSwipe = Math.abs(deltaX) > 50 && touchDuration < 300;
			if (isQuickSwipe) {
				// 快速滑动：滑动到下一个/上一个卡片
				const reviewCards = saysList.querySelectorAll('.review-card');
				if (reviewCards.length === 0) return;
				const cardWidth = reviewCards[0].offsetWidth;
				const gap = 20;
				const scrollAmount = cardWidth + gap;
				if (deltaX > 0) {
					// 向右滑动，显示上一个
					saysList.scrollBy({
						left: -scrollAmount,
						behavior: 'smooth'
					});
				} else {
					// 向左滑动，显示下一个
					saysList.scrollBy({
						left: scrollAmount,
						behavior: 'smooth'
					});
				}
			} else {
				// 慢速滑动：对齐到最近的卡片
				snapToNearestCard();
			}
			startX = 0;
			startY = 0;
			isScrolling = false;
		}, { passive: true });
		// 卡片对齐函数
		function snapToNearestCard() {
			const reviewCards = saysList.querySelectorAll('.review-card');
			if (reviewCards.length === 0) return;
			const cardWidth = reviewCards[0].offsetWidth;
			const gap = 20;
			const cardWithGap = cardWidth + gap;
			const currentScroll = saysList.scrollLeft;
			// 计算最近的卡片索引
			const nearestIndex = Math.round(currentScroll / cardWithGap);
			const targetScroll = nearestIndex * cardWithGap;
			saysList.scrollTo({
				left: targetScroll,
				behavior: 'smooth'
			});
		}
	});
	// 视频状态图标初始化与点击切换
	document.addEventListener('DOMContentLoaded', function () {
		const items = document.querySelectorAll('.video-item');
		items.forEach(function (item) {
			const video = item.querySelector('video');
			const playIcon = item.querySelector('.video-status-btn .play-icon');
			const pauseIcon = item.querySelector('.video-status-btn .pause-icon');
			const statusBtn = item.querySelector('.video-status-btn');
			function updateIcon() {
				if (!video) return;
				if (video.paused) {
					if (playIcon) playIcon.style.display = 'block';
					if (pauseIcon) pauseIcon.style.display = 'none';
				} else {
					if (playIcon) playIcon.style.display = 'none';
					if (pauseIcon) pauseIcon.style.display = 'block';
				}
			}
			if (video) {
				updateIcon();
				video.addEventListener('click', function () {
					if (video.paused) {
						video.play();
					} else {
						video.pause();
					}
				});
				video.addEventListener('play', updateIcon);
				video.addEventListener('pause', updateIcon);
			}
			if (statusBtn && video) {
				statusBtn.addEventListener('click', function (e) {
					e.preventDefault();
					e.stopPropagation();
					if (video.paused) {
						video.play();
					} else {
						video.pause();
					}
				});
			}
		});
	});
	// PC 端鼠标移入播放、移出暂停；手机端保持自动播放（静音）
	let lastViewportIsMobile = null;
	function initVideoHoverAndAutoplay(force = false) {
		const isMobile = window.matchMedia('(max-width: 767px)').matches;
		if (!force && lastViewportIsMobile === isMobile) return;
		lastViewportIsMobile = isMobile;
		const items = document.querySelectorAll('.video-item');
		items.forEach(function (item) {
			const video = item.querySelector('video');
			if (!video) return;
            try {
                video.muted = true;
                video.setAttribute('autoplay', '');
                video.play();
            } catch (e) {}
		});
	}
	// 视频滑动箭头初始化与滚动逻辑
	function initVideoScrollControl() {
		const container = document.querySelector('.video .video-list');
		const indicatorContainer = document.querySelector('.video-indicators');
		if (!container) return;
		const items = container.querySelectorAll('.video-item');
		const total = items.length;
		// 根据视频数量动态生成长条指示器
		if (indicatorContainer) {
			const existingBars = indicatorContainer.querySelectorAll('.indicator-bar').length;
			if (existingBars !== total) {
				indicatorContainer.innerHTML = '';
				for (let i = 0; i < total; i++) {
					const bar = document.createElement('span');
					bar.className = 'indicator-bar' + (i === 0 ? ' active' : '');
					indicatorContainer.appendChild(bar);
				}
			}
		}
		function updateIndicator() {
			if (!indicatorContainer) return;
			const bars = indicatorContainer.querySelectorAll('.indicator-bar');
			const width = container.clientWidth || 1;
			const idx = Math.round(container.scrollLeft / width);
			const currentIndex = Math.min(Math.max(idx, 0), total - 1);
			bars.forEach((bar, i) => {
				bar.classList.toggle('active', i === currentIndex);
			});
		}
		container.addEventListener('scroll', updateIndicator);
		window.addEventListener('resize', updateIndicator);
		setTimeout(updateIndicator, 200);
	}
	function slideVideos(direction) {
		const container = document.querySelector('.video .video-list');
		if (!container) return;
		const distance = container.clientWidth;
		container.scrollBy({ left: direction === 'left' ? -distance : distance, behavior: 'smooth' });
	}
	document.addEventListener('DOMContentLoaded', function () {
		initVideoScrollControl();
		initVideoHoverAndAutoplay(true);
	});
	window.addEventListener('resize', function () { initVideoHoverAndAutoplay(false); });
