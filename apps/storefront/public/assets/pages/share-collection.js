document.addEventListener('DOMContentLoaded', function() {
    const ajaxUrl = '/api/collection';
    const token = new URLSearchParams(window.location.search).get('token');
    const loadingEl = document.getElementById('loading');
    const errorEl = document.getElementById('error-message');
    const containerEl = document.getElementById('wishlist-container');
    const shareInfoEl = document.getElementById('share-info');
    if (!token) {
        showError('Invalid share link');
        return;
    }
    fetch(ajaxUrl + '?action=get_shared_collection&token=' + token, { 
        credentials: 'same-origin' 
    })
    .then(res => res.json())
    .then(res => {
        loadingEl.style.display = 'none';
        if (res.success) {
            displayProducts(res.data.products);
            displayShareInfo(res.data.shared_by, res.data.created_at);
        } else {
            showError(res.data || 'Failed to get shared collection data');
        }
    })
    .catch(error => {
        console.error('Error:', error);
        showError('Failed to load shared collection');
    });
    function showError(message) {
        loadingEl.style.display = 'none';
        errorEl.style.display = 'block';
        errorEl.querySelector('p').textContent = message;
    }
    function displayShareInfo(sharedBy, createdAt) {
        document.getElementById('shared-by-name').textContent = sharedBy;
        document.getElementById('shared-date').textContent = new Date(createdAt*1000).toLocaleString('zh-CN');
        shareInfoEl.style.display = 'block';
    }
    function displayProducts(products) {
        if (!products || products.length === 0) {
            containerEl.innerHTML = '<div class="no-products"><p>No products in this collection</p></div>';
            containerEl.style.display = 'block';
            return;
        }
        const html = products.map(product => {
            const imageUrl = product.image && product.image[0] ? product.image[0] : '/assets/brand/product-placeholder.svg';
            //const priceHtml = getPriceHtml(product);
            //const stockClass = product.in_stock ? 'stock-in' : 'stock-out';
            //const stockText = product.in_stock ? '有库存' : '缺货';
            return `
                <div class="product-card" onclick="window.open('${product.permalink}', '_blank')" style="cursor: pointer;">
                    <img src="${imageUrl}" alt="${product.name}" class="product-image" onerror="this.src='/assets/brand/product-placeholder.svg'">
                    <div class="product-info">
                        <h4 class="product-title">
                            <a href="${product.permalink}" target="_blank" onclick="event.stopPropagation();">${product.name}</a>
                        </h4>
                        ${product.short_description ? `<div class="product-description">${product.short_description}</div>` : ''}                        
                    </div>
                </div>
            `;
        }).join('');
        containerEl.innerHTML = html;
        containerEl.style.display = 'grid';
    }
    function getPriceHtml(product) {
        if (product.sale_price && product.sale_price !== product.regular_price) {
            return `¥${product.sale_price} <span class="regular-price">¥${product.regular_price}</span>`;
        }
        return `¥${product.price || product.regular_price}`;
    }
});
