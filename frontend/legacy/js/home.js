(function () {
  const header = document.querySelector('[data-header]');
  const menu = document.querySelector('[data-menu-toggle]');
  if (header && menu) {
    menu.addEventListener('click', () => {
      const open = header.classList.toggle('menu-open');
      menu.setAttribute('aria-expanded', String(open));
      menu.setAttribute('aria-label', open ? '关闭导航' : '打开导航');
    });
    header.querySelectorAll('.site-nav a').forEach(link => link.addEventListener('click', () => {
      header.classList.remove('menu-open');
      menu.setAttribute('aria-expanded', 'false');
      menu.setAttribute('aria-label', '打开导航');
    }));
  }

  const reveal = document.querySelectorAll('[data-enter]');
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
    reveal.forEach(element => element.classList.add('is-visible'));
  } else {
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      }
    }), { threshold: .12 });
    reveal.forEach(element => observer.observe(element));
  }
})();
