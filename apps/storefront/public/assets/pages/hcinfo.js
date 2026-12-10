let carouselData = [];
    let currentSlide = 0;
    let carouselInterval;
    const path = window.location.pathname;
    const segments = path.split('/').filter(Boolean);
    const pid= 130;
    // 加载商品数据
    function loadCarousel() {
        const carouselSlides = document.getElementById('carousel-slides');
        carouselSlides.innerHTML = '';
        console.log(window);
        fetch('/api/catalog/items/' + pid)
            .then(res => res.json())
            .then(data => {
                document.getElementById('product-name').textContent = data.name;
                // 如果有图库，使用图库；否则使用主图
                if (data.gallery && data.gallery.length > 0) {
                    carouselData = data.gallery.map(imageUrl => ({
                        image: imageUrl,
                        name: data.name,
                        description: data.short_description || data.description || '',
                        price: data.price_html
                    }));
                } else if (data.image) {
                    carouselData = [{
                        image: data.image,
                        name: data.name,
                        description: data.short_description || data.description || '',
                        price: data.price_html
                    }];
                } else {
                    carouselData = [];
                }
                if (carouselData.length > 0) {
                    renderCarousel();
                    startAutoPlay();
                } else {
                    document.getElementById('carousel-slides').innerHTML = '<div class="carousel-loading">暂无图片</div>';
                }
            })
            .catch(error => {
                console.error('加载商品数据失败:', error);
                document.getElementById('carousel-slides').innerHTML = '<div class="carousel-loading">加载失败</div>';
            })
    }
    // 渲染轮播图
    function renderCarousel() {
        const carouselSlides = document.getElementById('carousel-slides');
        const carouselDots = document.getElementById('carousel-dots');
        // 生成轮播图片
        carouselSlides.innerHTML = carouselData.map(item => `
        <div class="carousel-slide">
            <img src="${item.image}" alt="${item.name}" />
        </div>
    `).join('');
        // 生成指示点
        carouselDots.innerHTML = carouselData.map((_, index) =>
            `<div class="carousel-dot ${index === 0 ? 'active' : ''}" onclick="goToSlide(${index})"></div>`
        ).join('');
        // 绑定导航按钮事件
        document.getElementById('prev-btn').onclick = prevSlide;
        document.getElementById('next-btn').onclick = nextSlide;
    }
    // 切换到指定幻灯片
    function goToSlide(index) {
        currentSlide = index;
        updateCarousel();
    }
    // 上一张
    function prevSlide() {
        currentSlide = currentSlide > 0 ? currentSlide - 1 : carouselData.length - 1;
        updateCarousel();
    }
    // 下一张
    function nextSlide() {
        currentSlide = currentSlide < carouselData.length - 1 ? currentSlide + 1 : 0;
        updateCarousel();
    }
    // 更新轮播图显示
    function updateCarousel() {
        const carouselSlides = document.getElementById('carousel-slides');
        const dots = document.querySelectorAll('.carousel-dot');
        carouselSlides.style.transform = `translateX(-${currentSlide * 100}%)`;
        dots.forEach((dot, index) => {
            dot.classList.toggle('active', index === currentSlide);
        });
    }
    // 开始自动播放
    function startAutoPlay() {
        carouselInterval = setInterval(() => {
            nextSlide();
        }, 4000); // 每4秒切换一次
    }
    // 停止自动播放
    function stopAutoPlay() {
        if (carouselInterval) {
            clearInterval(carouselInterval);
        }
    }
    // 鼠标悬停时停止自动播放
    document.addEventListener('DOMContentLoaded', function () {
        loadCarousel();
        const carouselContainer = document.querySelector('.carousel-container');
        if (carouselContainer) {
            carouselContainer.addEventListener('mouseenter', stopAutoPlay);
            carouselContainer.addEventListener('mouseleave', startAutoPlay);
        }
    });
;
const ajaxUrl = '/api/collection';
    //const pid = new URLSearchParams(window.location.search).get('pid');
    let isCollected = false;
    // 页面加载时检查收藏状态
    function checkCollectStatus() {
        fetch(ajaxUrl + '?action=get_wishlist', { credentials: 'same-origin' })
            .then(res => res.json())
            .then(res => {
                const btn = document.getElementById('collect-btn');
                if (res.success) {
                    isCollected = res.data.wishlist.includes(parseInt(pid));
                    btn.textContent = isCollected ? 'Remove From Fav' : 'Add To Fav';
                } else {
                    btn.textContent = '请先登录';
                }
            })
            .catch(err => {
                console.error('检查收藏状态失败:', err);
                document.getElementById('collect-btn').textContent = 'Add To Fav';
            });
    }
    // 页面加载完成后检查状态
    document.addEventListener('DOMContentLoaded', checkCollectStatus);
    function collect() {
        const btn = document.getElementById('collect-btn');
        btn.textContent = 'Processing...';
        fetch(ajaxUrl, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: 'action=toggle_wishlist&product_id=' + pid,
        })
            .then(res => res.json())
            .then(res => {
                if (res.success) {
                    if (res.data.status === 'added') {
                        isCollected = true;
                        btn.textContent = 'Remove From Fav';
                        //alert('collect success');
                    } else {
                        isCollected = false;
                        btn.textContent = 'Add To Fav';
                        //alert('cancel collect success');
                    }
                } else {
                    // 恢复原来的状态
                    btn.textContent = isCollected ? 'Remove From Fav' : 'Add To Fav';
                    //alert('操作失败: ' + res.data);
                }
            })
            .catch(err => {
                console.error('请求失败:', err);
                // 恢复原来的状态
                btn.textContent = isCollected ? 'Remove From Fav' : 'Add To Fav';
                //alert('网络错误，请重试');
            });
    }
