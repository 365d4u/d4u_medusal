(() => {
  const banner = document.querySelector('#header-ad');
  if (!banner) return;

  fetch('/api/catalog?action=top_ads').then(response => response.json()).then(({ data }) => {
    const rotator = document.createElement('div');
    rotator.className = 'header-ad-rotator';
    const items = (data?.top_ads || []).map(({ text, link_url }) => {
      const item = document.createElement(link_url ? 'a' : 'span');
      if (link_url) {
        const link = new URL(link_url, location.href);
        if (['http:', 'https:'].includes(link.protocol)) item.href = link.href;
      }
      item.className = 'header-ad-item';
      item.textContent = text;
      rotator.append(item);
      return item;
    });
    if (!items.length) return;
    banner.replaceChildren(rotator);
    banner.hidden = false;
    let current = 0;
    items[0].classList.add('active');
    if (items.length === 1) return;

    setInterval(() => {
      const outgoing = items[current];
      current = (current + 1) % items.length;
      const incoming = items[current];
      outgoing.classList.replace('active', 'leave-down');
      incoming.classList.add('enter-up');
      setTimeout(() => {
        outgoing.classList.remove('leave-down');
        incoming.classList.replace('enter-up', 'active');
      }, 300);
    }, 5000);
  }).catch(() => {});
})();
