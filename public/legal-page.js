// Standalone documents share the app's preference keys without loading React or GIS.
(() => {
  const parameters = new URLSearchParams(window.location.search);
  let language = parameters.get('lang');
  let theme = parameters.get('theme');

  try {
    if (language !== 'en' && language !== 'fr') language = localStorage.getItem('textbook.language');
    if (theme !== 'light' && theme !== 'dark') theme = localStorage.getItem('textbook.theme');
  } catch {
    // Browser preferences remain usable when storage is blocked.
  }

  if (language !== 'en' && language !== 'fr') {
    language = /^fr(?:-|$)/i.test(navigator.language) ? 'fr' : 'en';
  }
  if (theme !== 'light' && theme !== 'dark') {
    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = theme;

  const currentLanguage = document.documentElement.lang;
  const baseUrl = new URL(currentLanguage === 'fr' ? '../' : './', window.location.href);
  const page = window.location.pathname.match(/\/(about|privacy|terms)\.html$/)?.[1];
  if (page && currentLanguage !== language) {
    const target = new URL(`${language === 'fr' ? 'fr/' : ''}${page}.html`, baseUrl);
    target.search = window.location.search;
    window.location.replace(target.href);
    return;
  }

  const isEmbedded = window.parent !== window && parameters.get('embedded') === '1';
  if (!isEmbedded) return;

  document.documentElement.dataset.embedded = 'true';
  for (const link of document.querySelectorAll('a[href]')) {
    const target = new URL(link.href);
    if (target.origin !== window.location.origin) {
      if (target.protocol === 'https:') {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      continue;
    }

    if (/\/(?:about|privacy|terms)\.html$/.test(target.pathname)) {
      target.searchParams.set('embedded', '1');
      target.searchParams.set('lang', language);
      target.searchParams.set('theme', theme);
      link.href = target.href;
      continue;
    }
    if (!link.getAttribute('href')?.startsWith('#')) link.target = '_top';
  }

  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    window.parent.postMessage('textbook:close-public-page', window.location.origin);
  });
})();
