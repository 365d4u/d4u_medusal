let categories = [];
  const urlParams = new URLSearchParams(window.location.search);
  const typeSlug = urlParams.get('type') || '';
  const subtypeSlug = urlParams.get('subtype') || '';
  const defaultSlug = typeSlug || '';
  let currentCategory = defaultSlug;
  const currentTags = urlParams.get('tags') || '';
  const currentCollections = urlParams.get('collections') || '';
  const listType = currentCollections ? 'collections' : (currentTags ? 'tags' : 'fresh');
  if (listType == "fresh") {
    if (urlParams.get('all') === '1') {
      document.title = "Shop";
      document.getElementById("listTitle").textContent = "Shop";
    } else {
      document.title = "Fresh Drops";
      document.getElementById("listTitle").textContent = "Fresh Drops";
    }
  } else if (listType == "tags") {
    document.title = currentTags + " Tags";
    document.getElementById("listTitle").textContent = currentTags + " Tags";
  } else if (listType == "collections") {
    document.title = currentCollections + " Collections";
    document.getElementById("listTitle").textContent = currentCollections + " Collections";
  } else {
    document.title = "Product List";
    document.getElementById("listTitle").textContent = "Product List";
  }
  let currentOrderBy = '';
  let currentOrder = '';
  const urlOrderBy = urlParams.get('orderby') || '';
  const urlOrder = urlParams.get('order') || '';
  if (urlOrderBy) { currentOrderBy = urlOrderBy; }
  if (urlOrder) { currentOrder = urlOrder; }
  let observer; // 将observer移到全局作用域
  let msnry; // 将msnry移到全局作用域
  let page = 0;
  let loading = false;
  let grid;
  let videoObserver; // 用于视频自动播放的观察器
  let wfAds = [];
  let wfIndex = 0;
  let wfLoaded = false;
  let pageModules = null;
  let currentSlide = 0;
  let carouselTimer = null;
  // 检测设备类型
  function isMobile() {
    return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
      (window.innerWidth <= 768);
  }
  async function loadWaterfallAds(forceNoCache = false) {
    //不要问我为什么 本来是 wfLoaded&#038;&#038;wfLoaded 但是提交上去&#038;&#038;就变了 只能这样
    if (!(!wfLoaded || !pageModules)) return wfAds;
    try {
      const u = new URL('/api/catalog', window.location.origin);
      const pageType = (listType === 'tags') ? 'tag' : ((listType === 'collections') ? 'collection' : 'fresh');
      const params = new URLSearchParams({ action: 'waterfall_ads', page_type: pageType });
      if (pageType === 'tag') { params.set('tags', currentTags || ''); }
      if (pageType === 'collection') { params.set('collection_ids', currentCollections || ''); }
      if (forceNoCache || pageType === 'tag' || pageType === 'collection') { params.set('no_cache', '1'); }
      u.search = params.toString();
      const r = await fetch(u.toString(), { credentials: 'same-origin' });
      const j = await r.json();
      const mods = j?.data?.modules || null;
      pageModules = mods;
      wfAds = mods?.waterfall_ads || [];
      wfLoaded = !!mods;
    } catch (e) {
      wfAds = [];
      wfLoaded = false;
    }
    return wfAds;
  }
  async function initPageAds() {
    if (!pageModules) { await loadWaterfallAds(); }
    renderCarousel();
    renderFaqs();
  }
  function renderCarousel() {
    const container = document.getElementById('page-carousel');
    if (!container) return;
    const wrapper = container.querySelector('.carousel-wrapper');
    const indicators = container.querySelector('.carousel-indicators');
    wrapper.innerHTML = '';
    indicators.innerHTML = '';
    const mods = pageModules;
    if (!mods || !Array.isArray(mods.carousel_ads) || mods.carousel_ads.length === 0) { container.style.display = 'none'; return; }
    mods.carousel_ads.forEach((ad, i) => {
      const slide = document.createElement('div');
      slide.className = 'carousel-slide';
      const mediaHtml = ad.video_url ? (
        `<video data-src="${ad.video_url}" ${ad.image_url ? `poster="${ad.image_url}"` : ''} muted loop playsinline preload="none" style="width: 100%; object-fit: cover;${ad.image_url ? ` background: url(${ad.image_url}) no-repeat;background-size: 100% 100%;` : ''}" data-video-element="true"></video>`
      ) : (
        ad.image_url ? `<img src="${ad.image_url}" alt="">` : ''
      );
      slide.innerHTML = `<div onclick="openAdLink('${ad.link_url || ''}')" class="product-link" style="position: relative;">${mediaHtml}<div class="row"><h2 style="line-height:1.4;text-align:left;" class="two-row has-text-align-center content-post-title has-medium-font-size">${ad.text || ''}</h2></div></div>`;
      wrapper.appendChild(slide);
      const dot = document.createElement('span');
      dot.className = 'dot' + (i === 0 ? ' active' : '');
      dot.addEventListener('click', function () { showSlide(i); });
      indicators.appendChild(dot);
    });
    container.style.display = 'block';
    const prevBtn = container.querySelector('.carousel-prev');
    const nextBtn = container.querySelector('.carousel-next');
    if (mods.carousel_ads.length <= 1) {
      if (prevBtn) prevBtn.style.display = 'none';
      if (nextBtn) nextBtn.style.display = 'none';
      if (indicators) indicators.style.display = 'none';
    } else {
      if (prevBtn) prevBtn.style.display = '';
      if (nextBtn) nextBtn.style.display = '';
      if (indicators) indicators.style.display = '';
    }
    currentSlide = 0;
    showSlide(0);
  }
  function changeSlide(delta) {
    const n = pageModules?.carousel_ads?.length || 0;
    if (!n) return;
    showSlide((currentSlide + delta + n) % n);
  }
  function showSlide(index) {
    const container = document.getElementById('page-carousel');
    if (!container) return;
    const wrapper = container.querySelector('.carousel-wrapper');
    const indicators = container.querySelectorAll('.carousel-indicators .dot');
    const slides = wrapper.querySelectorAll('.carousel-slide');
    const n = slides.length;
    if (!n) return;
    currentSlide = index < 0 ? 0 : (index >= n ? n - 1 : index);
    slides.forEach((s, i) => { s.classList.toggle('active', i === currentSlide); });
    indicators.forEach((d, i) => { d.classList.toggle('active', i === currentSlide); });
    slides.forEach((s, i) => {
      const v = s.querySelector('video[data-video-element="true"]');
      if (v) {
        if (i === currentSlide) {
          if (!v.src && v.dataset.src) { v.src = v.dataset.src; }
          v.play().catch(() => { });
        } else {
          v.pause();
          if (v.src) { v.removeAttribute('src'); v.load(); }
        }
      }
    });
    if (carouselTimer) { clearInterval(carouselTimer); }
    if (n > 1) { carouselTimer = setInterval(function () { changeSlide(1); }, 5000); }
  }
  function renderFaqs() {
    const container = document.getElementById('page-faqs');
    if (!container) return;
    container.innerHTML = '';
    const mods = pageModules;
    const f = mods && mods.faqs ? mods.faqs : null;
    if (!f || ((!Array.isArray(f.items) || f.items.length === 0) && !f.title && !f.description)) { container.style.display = 'none'; var j = document.getElementById('faqJump'); if (j) { j.style.display = 'none'; } return; }
    const title = document.createElement('h2');
    title.className = 'faq-title';
    title.textContent = f.title || '';
    const desc = document.createElement('p');
    desc.className = 'faq-desc';
    desc.textContent = f.description || '';
    if (f.title) { container.appendChild(title); }
    if (f.description) { container.appendChild(desc); }
    const list = document.createElement('div');
    list.className = 'faq-list';
    (f.items || []).forEach((it, idx) => {
      const item = document.createElement('div');
      item.className = 'faq-item';
      const header = document.createElement('div');
      header.className = 'faq-header';
      const q = document.createElement('div');
      q.className = 'faq-question';
      q.textContent = it.question || '';
      const arrow = document.createElement('span');
      arrow.className = 'faq-arrow';
      arrow.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 10l5 5 5-5"/></svg>';
      header.appendChild(q);
      header.appendChild(arrow);
      const answer = document.createElement('div');
      answer.className = 'faq-answer';
      const p = document.createElement('p');
      p.textContent = it.answer || '';
      answer.appendChild(p);
      item.appendChild(header);
      item.appendChild(answer);
      list.appendChild(item);
      header.addEventListener('click', function () {
        const items = list.querySelectorAll('.faq-item');
        items.forEach(itm => {
          if (itm !== item) {
            itm.classList.remove('open');
            const ans = itm.querySelector('.faq-answer');
            if (ans) { ans.style.maxHeight = null; }
          }
        });
        const willOpen = !item.classList.contains('open');
        if (willOpen) {
          item.classList.add('open');
          answer.style.maxHeight = answer.scrollHeight + 'px';
        } else {
          item.classList.remove('open');
          answer.style.maxHeight = null;
        }
      });
    });
    container.appendChild(list);
    if (container) {
      container.style.position = 'relative';
      if (!container.querySelector('.faq-close-btn')) {
        const closeBtn = document.createElement('div');
        closeBtn.className = 'faq-close-btn';
        closeBtn.style.cssText = 'position:absolute;top:8px;right:8px;width:28px;height:28px;display:flex;align-items:center;justify-content:center;border-radius:999px;background:#fff;box-shadow:0 0 0 1px #eee;cursor:pointer;';
        closeBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M6 18L18 6"/></svg>';
        closeBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          const modal = document.getElementById('faqModal');
          const c = document.getElementById('page-faqs');
          if (c) {
            const items = c.querySelectorAll('.faq-item');
            items.forEach(function (itm) {
              itm.classList.remove('open');
              const ans = itm.querySelector('.faq-answer');
              if (ans) { ans.style.maxHeight = null; }
            });
          }
          if (typeof closeFaqModal === 'function') {
            closeFaqModal();
          } else if (modal) {
            modal.classList.remove('show');
            setTimeout(function () { modal.style.display = 'none'; }, 250);
          }
        });
        container.appendChild(closeBtn);
      }
    }
    container.style.display = 'block';
    var j = document.getElementById('faqJump');
    if (j) {
      j.style.display = 'inline-block';
      j.onclick = function () {
        var m = document.getElementById('faqModal');
        if (m) {
          m.classList.add('show');
          m.style.display = 'flex';
          const firstItem = list.querySelector('.faq-item');
          if (firstItem) {
            const a = firstItem.querySelector('.faq-answer');
            if (a) { firstItem.classList.add('open'); a.style.maxHeight = a.scrollHeight + 'px'; }
          }
        }
      };
    }
    var nodes = document.querySelectorAll('.faq-desc');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var t = (el.textContent || '');
      if (t.toUpperCase().indexOf('LIVE CHAT') !== -1) {
        el.innerHTML = el.innerHTML.replace(/LIVE CHAT/gi, '<span style="color:#0d6efd" onclick="window.open(\'https://www.instagram.com/m/365d4u_ada\', \'_blank\')">LIVE CHAT</span>');
      }
    }
  }
  function openAdLink(u) {
    if (!u) return;
    window.location.href = u;
  }
  // 设置视频事件监听器
  function setupVideoEvents(cardElement) {
    const video = cardElement.querySelector('video[data-video-element="true"]');
    if (!video) return;
    if (!videoObserver) {
      videoObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
          const v = entry.target;
          if (entry.isIntersecting) {
            if (!v.src && v.dataset.src) {
              v.src = v.dataset.src;
            }
            v.play().catch(() => { });
          } else {
            v.pause();
            if (v.src) {
              v.removeAttribute('src');
              v.load();
            }
          }
        });
      }, {
        threshold: 0
      });
    }
    videoObserver.observe(video);
  }
  // 获取分类数据并填充下拉框
  let categoryApiUrl = '/api/catalog?action=category_tree_all';
  if (currentTags) {
    categoryApiUrl += '&tags=' + encodeURIComponent(currentTags);
  }
  if (currentCollections) {
    categoryApiUrl += '&collections=' + encodeURIComponent(currentCollections);
  }
  fetch(categoryApiUrl, { credentials: 'same-origin' })
    .then(res => res.json())
    .then(data => {
      const allowed = new Set(['semi-custom', 'high-custom', 'full-custom']);
      const filtered = Array.isArray(data) ? data.filter(cat => allowed.has(cat.slug)) : [];
      categories = filtered;
      populateCategorySelect(filtered);
      setInitialActiveFromType();
      setInitialMobileDropdownFromType();
      buildFsCategoryList(filtered);
    })
    .catch(err => {
      console.error('Failed to get categories:', err);
    });
  // 递归填充分类选项
  function populateCategorySelect(cats, prefix = '') {
    const buttonsContainer = document.getElementById('category-buttons');
    const dropdownOptions = document.getElementById('dropdown-options');
    cats.forEach(cat => {
      // 创建PC端按钮 - 只显示一级分类（没有prefix的）
      if (prefix === '') {
        const button = document.createElement('div');
        button.className = 'category-button';
        button.setAttribute('data-category', cat.slug);
        button.setAttribute('data-category-id', cat.id);
        button.textContent = cat.name + (cat.count ? ` (${cat.count})` : '');
        // 如果有子分类，存储子分类数据
        if (cat.children && cat.children.length > 0) {
          button.setAttribute('data-has-children', 'true');
          button.setAttribute('data-children', JSON.stringify(cat.children));
        }
        buttonsContainer.appendChild(button);
      }
      // 创建手机端下拉选项 - 保持原有的递归逻辑
      const option = document.createElement('div');
      option.className = 'dropdown-option';
      option.setAttribute('data-category', cat.slug);
      option.textContent = prefix + cat.name + (cat.count ? ` (${cat.count})` : '');
      dropdownOptions.appendChild(option);
      // 如果有子分类，递归添加到手机端下拉框
      if (cat.children && cat.children.length > 0) {
        populateCategorySelect(cat.children, prefix + '　');
      }
    });
  }
  function buildFsCategoryList(cats, prefix = '', level = 0) {
    const list = document.getElementById('fsCategoryList');
    if (!list) return;
    if (level === 0) {
      list.innerHTML = '';
      const allLabel = document.createElement('label');
      allLabel.className = 'filter-item';
      allLabel.innerHTML = '<span>All</span><input type="radio" name="fsCategory" value="">';
      list.appendChild(allLabel);
    }
    cats.forEach(cat => {
      const label = document.createElement('label');
      label.className = 'filter-item';
      // Add padding for indentation based on level
      const paddingStyle = level > 0 ? `style="padding-left: ${level * 20}px;"` : '';
      const countText = cat.count ? ` (${cat.count})` : '';
      label.innerHTML = `<span ${paddingStyle}>${cat.name}${countText}</span><input type="radio" name="fsCategory" value="${cat.slug}">`;
      list.appendChild(label);
      // Recursively build child categories
      if (level < 1) {
        if (cat.children) {
          if (cat.children.length > 0) {
            buildFsCategoryList(cat.children, prefix, level + 1);
          }
        }
      }
    });
  }
  // 显示二级分类
  function showSubcategories(children) {
    const subcategoryContainer = document.getElementById('subcategory-buttons');
    subcategoryContainer.innerHTML = '';
    if (children && children.length > 0) {
      // 添加"全部"选项
      const allButton = document.createElement('div');
      allButton.className = 'subcategory-button';
      allButton.setAttribute('data-category', '');
      allButton.textContent = 'All';
      subcategoryContainer.appendChild(allButton);
      // 添加子分类按钮
      children.forEach(child => {
        const button = document.createElement('div');
        button.className = 'subcategory-button';
        button.setAttribute('data-category', child.slug);
        button.textContent = child.name + (child.count ? ` (${child.count})` : '');
        subcategoryContainer.appendChild(button);
      });
      subcategoryContainer.style.display = 'flex';
    } else {
      subcategoryContainer.style.display = 'none';
    }
  }
  // 隐藏二级分类
  function hideSubcategories() {
    const subcategoryContainer = document.getElementById('subcategory-buttons');
    subcategoryContainer.style.display = 'none';
    subcategoryContainer.innerHTML = '';
  }
  function setInitialActiveFromType() {
    if (!typeSlug) return;
    const buttonsContainer = document.getElementById('category-buttons');
    const mainButton = buttonsContainer.querySelector(`.category-button[data-category="${typeSlug}"]`);
    document.querySelectorAll('.category-button').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.subcategory-button').forEach(btn => btn.classList.remove('active'));
    if (mainButton) {
      mainButton.classList.add('active');
      const childrenData = mainButton.getAttribute('data-children');
      if (childrenData) {
        const children = JSON.parse(childrenData);
        showSubcategories(children);
        if (subtypeSlug) {
          const targetSub = document.querySelector(`.subcategory-button[data-category="${subtypeSlug}"]`);
          if (targetSub) targetSub.classList.add('active');
          currentCategory = subtypeSlug || typeSlug;
        } else {
          const allSubButton = document.querySelector('.subcategory-button[data-category=""]');
          if (allSubButton) {
            allSubButton.classList.add('active');
          }
          currentCategory = mainButton.getAttribute('data-category') || typeSlug;
        }
      } else {
        hideSubcategories();
        currentCategory = mainButton.getAttribute('data-category') || typeSlug;
      }
      return;
    }
    let parentSlug = '';
    let children = null;
    categories.forEach(cat => {
      (cat.children || []).forEach(child => {
        if (child.slug === typeSlug) {
          parentSlug = cat.slug;
          children = cat.children;
        }
      });
    });
    if (parentSlug) {
      const parentButton = buttonsContainer.querySelector(`.category-button[data-category="${parentSlug}"]`);
      if (parentButton) {
        parentButton.classList.add('active');
      }
      showSubcategories(children);
      document.querySelectorAll('.subcategory-button').forEach(btn => btn.classList.remove('active'));
      const target = document.querySelector(`.subcategory-button[data-category="${subtypeSlug || typeSlug}"]`);
      if (target) target.classList.add('active');
      currentCategory = subtypeSlug || typeSlug;
    }
  }
  function setInitialMobileDropdownFromType() {
    const dropdownSelected = document.getElementById('dropdown-selected');
    const targetSlug = subtypeSlug || typeSlug || '';
    const opt = document.querySelector(`.dropdown-option[data-category="${targetSlug}"]`) || document.querySelector('.dropdown-option[data-category=""]');
    if (opt) {
      document.querySelectorAll('.dropdown-option').forEach(o => o.classList.remove('selected'));
      opt.classList.add('selected');
      if (dropdownSelected && dropdownSelected.querySelector('span')) {
        dropdownSelected.querySelector('span').textContent = opt.textContent;
      }
    }
  }
  // 监听分类选择变化
  function buildCategoryTargetUrl(categorySlug) {
    let target = '/list';
    const parts = [];
    if (categorySlug) { parts.push('type=' + encodeURIComponent(categorySlug)); }
    if (currentOrderBy) { parts.push('orderby=' + encodeURIComponent(currentOrderBy)); }
    if (currentOrder) { parts.push('order=' + encodeURIComponent(currentOrder)); }
    if (currentTags) { parts.push('tags=' + encodeURIComponent(currentTags)); }
    if (currentCollections) { parts.push('collections=' + encodeURIComponent(currentCollections)); }
    if (parts.length) { target += '?' + parts.join('&'); }
    return target;
  }
  document.addEventListener('DOMContentLoaded', function () {
    // PC端按钮点击事件
    document.addEventListener('click', function (e) {
      if (e.target.classList.contains('category-button')) {
        const clickedCat = e.target.getAttribute('data-category') || '';
        // 移除所有按钮的active状态
        document.querySelectorAll('.category-button').forEach(btn => {
          btn.classList.remove('active');
        });
        // 添加当前按钮的active状态
        e.target.classList.add('active');
        // 检查是否有子分类
        const hasChildren = e.target.getAttribute('data-has-children');
        const childrenData = e.target.getAttribute('data-children');
        if (hasChildren === 'true' && childrenData) {
          // 显示二级分类
          const children = JSON.parse(childrenData);
          showSubcategories(children);
          document.querySelectorAll('.subcategory-button').forEach(btn => { btn.classList.remove('active'); });
          const allSubButton = document.querySelector('.subcategory-button[data-category=""]');
          if (allSubButton) allSubButton.classList.add('active');
          location.href = buildCategoryTargetUrl(clickedCat);
          return;
        } else {
          // 没有子分类，隐藏二级分类容器并直接筛选
          hideSubcategories();
          // 更新当前分类并重新加载
          location.href = buildCategoryTargetUrl(clickedCat);
        }
      }
      // 二级分类按钮点击事件
      if (e.target.classList.contains('subcategory-button')) {
        // 移除所有二级按钮的active状态
        document.querySelectorAll('.subcategory-button').forEach(btn => {
          btn.classList.remove('active');
        });
        // 添加当前按钮的active状态
        e.target.classList.add('active');
        // 获取选中的一级分类
        const activeMainCategory = document.querySelector('.category-button.active');
        let categoryToFilter = '';
        if (e.target.getAttribute('data-category') === '') {
          // 选择了"全部"，使用一级分类
          categoryToFilter = activeMainCategory ? activeMainCategory.getAttribute('data-category') : defaultSlug;
        } else {
          // 选择了具体的二级分类
          categoryToFilter = e.target.getAttribute('data-category');
        }
        // 更新当前分类并重新加载
        location.href = buildCategoryTargetUrl(categoryToFilter || defaultSlug);
      }
    });
    // 手机端下拉框事件
    const dropdownSelected = document.getElementById('dropdown-selected');
    const dropdownOptions = document.getElementById('dropdown-options');
    // 点击选中区域切换下拉框
    dropdownSelected.addEventListener('click', function () {
      this.classList.toggle('active');
      if (dropdownOptions.classList.contains('show')) {
        // 关闭下拉框 - 添加关闭动画
        dropdownOptions.classList.add('closing');
        dropdownOptions.classList.remove('show');
        // 等待动画完成后移除closing类
        setTimeout(() => {
          dropdownOptions.classList.remove('closing');
        }, 300);
      } else {
        // 打开下拉框
        dropdownOptions.classList.remove('closing');
        dropdownOptions.classList.add('show');
      }
    });
    // 点击选项
    document.addEventListener('click', function (e) {
      if (e.target.classList.contains('dropdown-option')) {
        document.querySelectorAll('.dropdown-option').forEach(opt => { opt.classList.remove('selected'); });
        e.target.classList.add('selected');
        dropdownSelected.querySelector('span').textContent = e.target.textContent;
        dropdownSelected.classList.remove('active');
        dropdownOptions.classList.add('closing');
        dropdownOptions.classList.remove('show');
        setTimeout(() => { dropdownOptions.classList.remove('closing'); }, 300);
        const chosenValue = e.target.getAttribute('data-category') || '';
        let target = '/list';
        const parts = [];
        if (chosenValue) { parts.push('type=' + encodeURIComponent(chosenValue)); }
        if (currentOrderBy) { parts.push('orderby=' + encodeURIComponent(currentOrderBy)); }
        if (currentOrder) { parts.push('order=' + encodeURIComponent(currentOrder)); }
        if (currentTags) { parts.push('tags=' + encodeURIComponent(currentTags)); }
        if (currentCollections) { parts.push('collections=' + encodeURIComponent(currentCollections)); }
        if (parts.length) { target += '?' + parts.join('&'); }
        location.href = target;
      }
    });
    // 点击其他地方关闭下拉框
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.custom-dropdown')) {
        dropdownSelected.classList.remove('active');
        if (dropdownOptions.classList.contains('show')) {
          // 添加关闭动画
          dropdownOptions.classList.add('closing');
          dropdownOptions.classList.remove('show');
          // 等待动画完成后移除closing类
          setTimeout(() => {
            dropdownOptions.classList.remove('closing');
          }, 300);
        }
      }
    });
  });
  // 重置并重新加载
  function resetAndReload() {
    page = 0;
    loading = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    document.getElementById('product-list').innerHTML = '<div class="grid-sizer"></div>';
    const loadingDiv = document.getElementById('loading');
    loadingDiv.style.display = 'block';
    loadingDiv.innerHTML = '<div class="loading-spinner"></div><p>loading...</p>';
    // 重新创建触发器
    let existingTrigger = document.getElementById('load-trigger');
    if (existingTrigger) existingTrigger.remove();
    const newTrigger = document.createElement('div');
    newTrigger.id = 'load-trigger';
    const productListEl = document.getElementById('product-list');
    if (productListEl && productListEl.parentNode) {
      productListEl.parentNode.insertBefore(newTrigger, productListEl.nextSibling);
    } else {
      document.querySelector('main').appendChild(newTrigger);
    }
    // 重新观察触发器
    if (observer) {
      observer.disconnect();
      observer.observe(newTrigger);
    }
    // 重新初始化 Masonry
    if (msnry) {
      msnry.destroy();
    }
    const grid = document.querySelector('#product-list');
    imagesLoaded(grid, async function () {
      msnry = new Masonry(grid, {
        itemSelector: '.product-card',
        columnWidth: '.grid-sizer',
        percentPosition: true,
        gutter: 0,
        transitionDuration: 0
      });
      await loadWaterfallAds(true);
      await loadProducts();
      initPageAds();
      updateFilterCount();
    });
  }
  function jumpToProduct(url, clickedElement) {
    // 缓存当前点击元素中的视频播放进度
    const video = clickedElement.querySelector('video[data-video-element="true"]');
    if (video && !video.paused && video.currentTime > 0) {
      console.log('视频当前时间:', video.currentTime);
      // 获取视频的唯一标识（使用视频src作为key）
      const videoKey = video.src;
      const videoProgress = {
        currentTime: video.currentTime,
        duration: video.duration,
        timestamp: Date.now()
      };
      // 存储到localStorage
      localStorage.setItem(`video_progress_${btoa(videoKey)}`, JSON.stringify(videoProgress));
      console.log('Video progress cached:', videoKey, videoProgress);
    }
    window.location.href = url;
  }
  function updateFilterCount() {
    let count = 0;
    // Category
    if (currentCategory) {
      count++;
    }
    // Tags
    if (currentTags) {
      count += currentTags.split(',').filter(t => t).length;
    }
    // Sort
    if (currentOrderBy) {
      count++;
    }
    const badge = document.getElementById('filterCountBadge');
    if (badge) {
      badge.textContent = count;
      badge.style.display = count > 0 ? 'inline-block' : 'none';
    }
  }
  function applyInquiryButtons() {
    // if (!pageModules || !pageModules.inquiry_enabled) return;
    // const rows = document.querySelectorAll('#product-list .product-card .row');
    // rows.forEach(function(row){
    //   if (!row.querySelector('.pricing-inquiry-btn')) {
    //     const btn = document.createElement('div');
    //     btn.className = 'pricing-inquiry-btn';
    //     btn.textContent = 'pricing inquiry';
    //     btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;background:#000;color:#fff;border-radius:999px;font-size:12px;padding:8px 16px;margin-top:12px;margin-left:0;cursor:pointer;';
    //     btn.addEventListener('click', function(e){ e.stopPropagation(); if (window.$chatwoot && typeof window.$chatwoot.toggle === 'function') { window.$chatwoot.toggle(); } });
    //     row.appendChild(btn);
    //   }
    // });
  }
  async function loadProducts() {
    if (loading || !msnry) return;
    loading = true;
    page++;
    if (!pageModules || !wfLoaded) {
      await loadWaterfallAds(true);
    }
    let perPage = 10
    if (isMobile()) {
      perPage = 6
    }
    let query;
    if (listType === 'fresh') {
      if (urlParams.get('all') !== '1') {
        const maxPages = isMobile() ? 4 : 3;
        if (page > maxPages) {
          document.getElementById('loading').innerHTML = '<p>You\'ve reached the end</p>';
          let trigger = document.getElementById('load-trigger');
          if (trigger) trigger.remove();
          observer.disconnect();
          loading = false;
          return;
        }
      }
      query = `/api/catalog?action=products_by_date&page=${page}&per_page=${perPage}`;
    } else if (listType === 'collections') {
      query = `/api/catalog?action=products_by_collection&collections=${currentCollections}&page=${page}&per_page=${perPage}`;
    } else {
      query = `/api/catalog?action=products_by_tags&tags=${currentTags}&page=${page}&per_page=${perPage}`;
    }
    if (currentOrderBy) {
      query += `&orderby=${currentOrderBy}&order=${currentOrder}`;
    }
    if (currentCategory) {
      query += `&category=${currentCategory}`;
    }
    let res = await fetch(query);
    let json = await res.json();
    // 兼容不同的API返回结构：
    // fresh (products_by_date) 返回 { products: [...], ... }
    // tags/collections 返回 { status: 200, data: { products: [...], ... } }
    let data = json.data || json;
    // 检查是否有数据
    if (!data.products || data.products.length === 0) {
      document.getElementById('loading').innerHTML = '<p>No more content</p>';
      let trigger = document.getElementById('load-trigger');
      if (trigger) trigger.remove();
      observer.disconnect();
      loading = false;
      return;
    }
    let fragment = document.createDocumentFragment();
    const newElems = [];
    data.products.forEach((p, index) => {
      let card = document.createElement('div');
      card.className = 'product-card';
      const favoritesCount = Number(p.favorites_count) || 0;
      const commentsCount = Number(p.comments_count) || 0;
      const hasFavorites = favoritesCount > 0;
      const hasComments = commentsCount > 0;
      const hasEngagement = hasFavorites || hasComments;
      const isSemi = p.is_semi ? true : false;
      const showInquiryBtn = isSemi ? false : true;
      const priceInMetaRow = isSemi ? false : (hasEngagement ? false : true);
      const showPriceBelow = isSemi ? true : hasEngagement;
      let priceHtml = '';
      if (p.seckill_enabled) {
        priceHtml = `<div>
                 <span style="color: #ff0000; font-weight: bold;">From $${p.price}</span>
                 ${p.regular_price ? `<span style="text-decoration: line-through; color: #999; margin-left: 5px;">$${p.regular_price}</span>` : ''}
               </div>`;
      } else if ((p.price ? true : false) ? (Number(p.price) > 0 ? (isSemi ? false : true) : false) : false) {
        priceHtml = `<div>
                <span class="price-charge">First Deposit: $${p.price}</span>
              </div>`;
      } else {
        priceHtml = `<div style="font-size:14px;"><span>From $${p.price}</span></div>`;
      }
      let tagHtml = '';
      if (p.tags && p.tags.length > 0) {
        const tag = p.tags[0];
        if (tag.type === 0) {
          tagHtml = `<div style="color: orange; text-align: left; font-size: 14px; margin-bottom: 4px;margin-top:5px;">${tag.name}</div>`;
        } else if (tag.type === 1) {
          tagHtml = `<div class="tagLeftTop" style="position: absolute; top: 0; left: 0; background-color: black; color: white; padding: 4px 8px 8px 8px; font-size: 12px; z-index: 10; clip-path: polygon(0 0, 100% 0, 100% 85%, 50% 100%, 0 85%);">${tag.name}</div>`;
        }
      }
      card.innerHTML = `
        <div data-url="${p.url}" onclick="jumpToProduct('${p.url}', this)" class="product-link" style="position: relative;">
          ${p.tags && p.tags.length > 0 && p.tags[0].type === 1 ? tagHtml : ''}
          ${p.video ?
          `<video 
              data-src="${p.video}" 
              poster="${p.image}"
              muted 
              loop 
              playsinline 
              preload="none"
              style="width: 100%;aspect-ratio: ${p.video_width}/${p.video_height}; object-fit: cover;
              background: url(${p.image}) no-repeat;background-size: cover;
background-position: center center;box-sizing: border-box;
background-origin: border-box;
background-clip: border-box;"
              data-video-element="true"
              ${p.video_width ? `data-width="${p.video_width}"` : ''}
              ${p.video_height ? `data-height="${p.video_height}"` : ''}
            ></video>` :
          `<img src="${p.image}" alt="${p.name}" loading="lazy">`
        }
          <div class="row">
            ${p.tags && p.tags.length > 0 && p.tags[0].type === 0 ? tagHtml : ''}
            <h2 style="line-height:1.4;text-align:left;${isSemi ? (hasEngagement ? '' : 'margin-bottom:0;') : ''}" class="two-row has-text-align-center content-post-title has-medium-font-size">${p.name}</h2>
            <div class="meta-row${priceInMetaRow ? ' no-engagement' : ''}">
            ${hasEngagement ? `<div class="stats-row">
              ${hasFavorites ? `<span style="color: #999; font-size: 16px;font-weight: 400;margin-bottom: 0px; display: flex; align-items: center; gap: 4px;">
              <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/>
</svg>
              ${favoritesCount}
            </span>` : ''}
            ${hasComments ? `<span style="padding-left:${hasFavorites ? '10px' : '0px'};color: #999; font-size: 16px;font-weight: 400;margin-bottom: 0px; display: flex; align-items: center; gap: 4px;">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
              </svg>
              ${commentsCount}
            </span>` : ''}
            </div>` : (priceInMetaRow ? `<div>${priceHtml}</div>` : '')}
            ${showInquiryBtn ? `<div class="pricing-inquiry-btn" onclick="(function(e){e.stopPropagation();window.open('https://www.instagram.com/m/365d4u_ada', '_blank');})(event)" style="display:inline-flex;align-items:center;justify-content:center;background:#000;color:#fff;border-radius:999px;font-size:12px;padding:8px 16px;margin-top:0px;margin-left:0;cursor:pointer;">get price</div>` : ''}
            </div>
            ${showPriceBelow ? priceHtml : ''}
            </div>
        </div>
      `;
      if (p.video) {
        // 创建播放标志元素
        const playIcon = document.createElement('div');
        playIcon.className = 'video-play-icon';
        playIcon.innerHTML = `
          <div class="play-button">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="white">
              <path d="M8 5v14l11-7z"/>
            </svg>
          </div>
        `;
        card.appendChild(playIcon);
      }
      // 创建新元素时加隐藏样式
      card.style.visibility = 'hidden';
      newElems.push(card);
      fragment.appendChild(card);
    });
    if (((listType === 'tags' && data.max_pages > 2) || (listType === 'fresh' && page >= 2)) && page % 2 === 0) {
      if (!wfLoaded) { await loadWaterfallAds(); }
      if (wfIndex < wfAds.length) {
        const ad = wfAds[wfIndex++];
        if (ad) {
          const card = document.createElement('div');
          card.className = 'product-card';
          const mediaHtml = ad.video_url ? (
            `<video data-src="${ad.video_url}" data-width="720" data-height="1290" ${ad.image_url ? `poster="${ad.image_url}"` : ''} muted loop playsinline preload="none" style="width: 100%; object-fit: cover;aspect-ratio:720/1290;${ad.image_url ? ` background: url(${ad.image_url}) no-repeat;background-size: 100% 100%;` : ''}" data-video-element="true"></video>`
          ) : (
            ad.image_url ? `<img src="${ad.image_url}" alt="" loading="lazy">` : ''
          );
          const inner = `<div onclick="openAdLink('${ad.link_url || ''}')" class="product-link" style="position: relative;">${mediaHtml}<div class="row"><h2 style="line-height:1.4;text-align:left;color:orange;" class="two-row has-text-align-center content-post-title has-medium-font-size">${ad.text || ''}</h2></div></div>`;
          card.innerHTML = inner;
          if (ad.video_url) {
            const playIcon = document.createElement('div');
            playIcon.className = 'video-play-icon';
            playIcon.innerHTML = `<div class="play-button"><svg width="24" height="24" viewBox="0 0 24 24" fill="white"><path d="M8 5v14l11-7z"/></svg></div>`;
            card.appendChild(playIcon);
          }
          card.style.visibility = 'hidden';
          newElems.push(card);
          fragment.appendChild(card);
        }
      }
    }
    grid.appendChild(fragment);
    // 只对新元素监听图片加载
    imagesLoaded(newElems, function () {
      newElems.forEach(elem => {
        elem.style.visibility = 'visible';
        // 为新添加的视频元素设置事件监听器
        setupVideoEvents(elem);
      });
      msnry.appended(newElems);
      msnry.layout();
      // 在图片加载完成并变为visible后重置loading状态
      loading = false;
      // 移除触发器如果没有更多数据
      if (page >= data.max_pages) {
        document.getElementById('loading').innerHTML = '<p>You\'ve reached the end</p>';
        let trigger = document.getElementById('load-trigger');
        if (trigger) trigger.remove();
        observer.disconnect();
      } else {
        // 如果还有下一页，且触发器仍在可视范围内，继续加载
        let trigger = document.getElementById('load-trigger');
        if (trigger) {
          const rect = trigger.getBoundingClientRect();
          // 保持与 IntersectionObserver 的 rootMargin 一致 (25%)
          // rect.top 是相对于视口顶部的距离
          // 如果 rect.top 小于 视口高度 * 1.25，说明在可视范围内（或预加载范围内）
          if (rect.top < window.innerHeight * 1.25) {
             loadProducts();
          }
        }
      }
      applyInquiryButtons();
    });
  }
  // 保存页面状态
  function saveState() {
    const state = {
      html: document.getElementById('product-list').innerHTML,
      page: page,
      loading: loading,
      wfIndex: wfIndex,
      wfLoaded: wfLoaded,
      pageModules: pageModules,
      wfAds: wfAds,
      currentCategory: currentCategory,
      currentOrderBy: currentOrderBy,
      currentOrder: currentOrder,
      scrollY: window.scrollY,
      timestamp: Date.now()
    };
    try {
      sessionStorage.setItem('list_state', JSON.stringify(state));
    } catch (e) {
      console.error('Failed to save state to sessionStorage:', e);
    }
  }
  // 页面跳转或刷新前保存状态
  window.addEventListener('beforeunload', saveState);
  document.addEventListener('DOMContentLoaded', function () {
    // 检测是否是从其他页面返回
    const navEntries = performance.getEntriesByType('navigation');
    if (navEntries.length > 0 && navEntries[0].type === 'back_forward') {
      console.log('Returned from another page (back_forward)');
      // 尝试恢复状态
      try {
        const savedStateStr = sessionStorage.getItem('list_state');
        if (savedStateStr) {
          const state = JSON.parse(savedStateStr);
          if (state.html) {
            console.log('Restoring state from sessionStorage...');
            // 恢复变量
            page = state.page || 0;
            loading = false;
            wfIndex = state.wfIndex || 0;
            wfLoaded = state.wfLoaded || false;
            pageModules = state.pageModules || null;
            wfAds = state.wfAds || [];
            currentCategory = state.currentCategory || defaultSlug;
            currentOrderBy = state.currentOrderBy || '';
            currentOrder = state.currentOrder || '';
            // 恢复 DOM
            grid = document.querySelector('#product-list');
            grid.innerHTML = state.html;
            // 恢复 Masonry
            imagesLoaded(grid, function () {
              msnry = new Masonry(grid, {
                itemSelector: '.product-card',
                columnWidth: '.grid-sizer',
                percentPosition: true,
                gutter: 0,
                transitionDuration: 0
              });
              // 恢复滚动位置
              if (typeof state.scrollY === 'number') {
                window.scrollTo(0, state.scrollY);
              }
              // 重新绑定事件
              const existingCards = grid.querySelectorAll('.product-card');
              existingCards.forEach(card => setupVideoEvents(card));
              applyInquiryButtons();
              updateFilterCount();
              // 恢复 IntersectionObserver
              observer = new IntersectionObserver(entries => {
                if (entries[0].isIntersecting) loadProducts();
              }, { root: null, rootMargin: '0px 0px 25% 0px', threshold: 0 });
              const trigger = document.getElementById('load-trigger');
              if (trigger) observer.observe(trigger);
              // 恢复页面广告部分
              if (pageModules) {
                renderCarousel();
                renderFaqs();
              }
            });
            // 初始化静态事件
            initStaticEvents();
            // 成功恢复后退出
            return;
          }
        }
      } catch (e) {
        console.error('Failed to restore state:', e);
      }
    }
    // 封装静态事件绑定
    function initStaticEvents() {
      // 窗口大小变化时重新布局
      let resizeTimer;
      window.addEventListener('resize', function () {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(function () {
          if (msnry) msnry.layout();
        }, 250);
      });
      const filterSortBtn = document.getElementById('filterSortBtn');
      const filterSortModal = document.getElementById('filterSortModal');
      const fsApplyBtn = document.getElementById('fsApplyBtn');
      const fsResetBtn = document.getElementById('fsResetBtn');
      const modalCloseArea = filterSortModal ? filterSortModal.querySelector('.modal-close-area') : null;
      function setSortBy(val) {
        if (!val) { currentOrderBy = ''; currentOrder = ''; return; }
        if (val === 'favorites_desc') { currentOrderBy = 'favorites'; currentOrder = 'DESC'; return; }
        if (val === 'favorites_asc') { currentOrderBy = 'favorites'; currentOrder = 'ASC'; return; }
        if (val === 'comments_desc') { currentOrderBy = 'comments'; currentOrder = 'DESC'; return; }
        if (val === 'comments_asc') { currentOrderBy = 'comments'; currentOrder = 'ASC'; return; }
      }
      if (filterSortBtn && filterSortModal) {
        filterSortBtn.addEventListener('click', function () {
          const radios = document.querySelectorAll('input[name="fsCategory"]');
          radios.forEach(r => { r.checked = (r.value === currentCategory) || (r.value === '' && !currentCategory); });
          const sortRadio = document.querySelector(`input[name="fsSort"][value="${currentOrderBy === 'favorites' && currentOrder === 'DESC' ? 'favorites_desc' : currentOrderBy === 'favorites' && currentOrder === 'ASC' ? 'favorites_asc' : currentOrderBy === 'comments' && currentOrder === 'DESC' ? 'comments_desc' : currentOrderBy === 'comments' && currentOrder === 'ASC' ? 'comments_asc' : ''}"]`);
          if (sortRadio) sortRadio.checked = true;
          filterSortModal.classList.add('show');
          filterSortModal.style.display = 'flex';
        });
      }
      function closeFilterSortModal() {
        if (!filterSortModal) return;
        filterSortModal.classList.remove('show');
        setTimeout(function () { filterSortModal.style.display = 'none'; }, 250);
      }
      if (modalCloseArea && filterSortModal) {
        modalCloseArea.addEventListener('click', function () { closeFilterSortModal(); });
      }
      if (filterSortModal) {
        filterSortModal.addEventListener('click', function (e) {
          if (!e.target.closest('.filter-sort-panel')) { closeFilterSortModal(); }
        });
        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape' && filterSortModal.style.display === 'flex') { closeFilterSortModal(); }
        });
      }
      if (fsApplyBtn && filterSortModal) {
        fsApplyBtn.addEventListener('click', function () {
          const selectedCat = document.querySelector('input[name="fsCategory"]:checked');
          const chosenValue = selectedCat ? selectedCat.value : '';
          if (selectedCat) { currentCategory = chosenValue || defaultSlug; }
          const selectedSort = document.querySelector('input[name="fsSort"]:checked');
          setSortBy(selectedSort ? selectedSort.value : '');
          let target = '/list';
          const parts = [];
          if (chosenValue) { parts.push('type=' + encodeURIComponent(chosenValue)); }
          if (currentOrderBy) { parts.push('orderby=' + encodeURIComponent(currentOrderBy)); }
          if (currentOrder) { parts.push('order=' + encodeURIComponent(currentOrder)); }
          // 保留 tags 参数
          const urlParams = new URLSearchParams(window.location.search);
          const currentTags = urlParams.get('tags');
          if (currentTags) {
            parts.push('tags=' + encodeURIComponent(currentTags));
          }
          const currentCollections = urlParams.get('collections');
          if (currentCollections) {
            parts.push('collections=' + encodeURIComponent(currentCollections));
          }
          if (parts.length) { target += '?' + parts.join('&'); }
          location.href = target;
        });
      }
      if (fsResetBtn) {
        fsResetBtn.addEventListener('click', function () {
          location.href = '/list';
          // const allCatRadio = document.querySelector('input[name="fsCategory"][value=""]');
          // if (allCatRadio) allCatRadio.checked = true;
          // document.querySelectorAll('input[name="fsSort"]').forEach(r => r.checked = false);
          // currentCategory = defaultSlug;
          // currentOrderBy = '';
          // currentOrder = '';
          // const dropdownSelected = document.getElementById('dropdown-selected');
          // const dropdownOptions = document.getElementById('dropdown-options');
          // if (dropdownOptions && dropdownSelected) {
          //   document.querySelectorAll('.dropdown-option').forEach(opt => opt.classList.remove('selected'));
          //   const targetOpt = dropdownOptions.querySelector('.dropdown-option[data-category=""]');
          //   if (targetOpt) {
          //     targetOpt.classList.add('selected');
          //     const label = dropdownSelected.querySelector('span');
          //     if (label) { label.textContent = targetOpt.textContent; }
          //   }
          // }
          // closeFilterSortModal();
          // resetAndReload();
        });
      }
      const faqModal = document.getElementById('faqModal');
      const faqCloseArea = faqModal ? faqModal.querySelector('.modal-close-area') : null;
      function closeFaqModal() {
        if (!faqModal) return;
        const container = document.getElementById('page-faqs');
        if (container) {
          const items = container.querySelectorAll('.faq-item');
          items.forEach(function (itm) {
            itm.classList.remove('open');
            const ans = itm.querySelector('.faq-answer');
            if (ans) { ans.style.maxHeight = null; }
          });
        }
        faqModal.classList.remove('show');
        setTimeout(function () { faqModal.style.display = 'none'; }, 250);
      }
      if (faqCloseArea && faqModal) {
        faqCloseArea.addEventListener('click', function () { closeFaqModal(); });
      }
      if (faqModal) {
        faqModal.addEventListener('click', function (e) {
          if (!e.target.closest('#page-faqs')) { closeFaqModal(); }
        });
        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape' && faqModal.style.display === 'flex') { closeFaqModal(); }
        });
      }
    }
    // 初始化静态事件
    initStaticEvents();
    // 初始化 Masonry (默认流程)
    grid = document.querySelector('#product-list');
    // 确保在所有现有图片加载完成后初始化 Masonry
    imagesLoaded(grid, async function () {
      msnry = new Masonry(grid, {
        itemSelector: '.product-card',
        columnWidth: '.grid-sizer',
        percentPosition: true,
        gutter: 0,
        transitionDuration: 0
      });
      await loadWaterfallAds(true);
      initPageAds();
      applyInquiryButtons();
      await loadProducts();
      // 阻止询价按钮点击冒泡到父容器
      document.addEventListener('click', function(e){
        if (e?.target?.closest('.pricing-inquiry-btn')) {
          e.stopPropagation();
        }
      });
      updateFilterCount();
      // 为已存在的视频元素设置事件监听器
      const existingCards = grid.querySelectorAll('.product-card');
      existingCards.forEach(card => setupVideoEvents(card));
    });
    // 触发器滚动加载
    observer = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) loadProducts();
    }, { root: null, rootMargin: '0px 0px 25% 0px', threshold: 0 });
    observer.observe(document.getElementById('load-trigger'));
    // // 回到顶部按钮功能
    // const backToTopBtn = document.getElementById('backToTop');
    // // 监听滚动事件，控制按钮显示/隐藏
    // window.addEventListener('scroll', function () {
    //   if (window.pageYOffset > 300) {
    //     backToTopBtn.classList.add('show');
    //   } else {
    //     backToTopBtn.classList.remove('show');
    //   }
    // });
    // // 点击按钮滚动到顶部
    // backToTopBtn.addEventListener('click', function () {
    //   window.scrollTo({
    //     top: 0,
    //     behavior: 'smooth'
    //   });
    // });
  });
