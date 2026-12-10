(() => {
  const open = document.querySelector('[data-open-invoice-menu]');
  const menu = document.querySelector('#invoice-menu');
  if (!open || !menu) return;
  open.addEventListener('click', () => menu.showModal());
  menu.addEventListener('click', event => {
    if (event.target === menu || event.target.closest('[data-close-invoice-menu]')) menu.close();
  });
})();
