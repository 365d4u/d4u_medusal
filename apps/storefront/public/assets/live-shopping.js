(() => {
  const embed = document.querySelector('[data-bambuser-liveshopping-widget]');
  if (location.pathname.startsWith('/live') && !embed) return;
  if (!embed) window.__bfwId = 'uoOLnWesNg5RveVVLreP';
  const loader = document.createElement('script');
  loader.id = 'bambuser-liveshopping-widget';
  loader.src = 'https://lcx-widgets.bambuser.com/embed.js';
  document.head.append(loader);
})();
