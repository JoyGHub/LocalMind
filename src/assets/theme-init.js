(function () {
  try {
    var raw = localStorage.getItem('localmind_user_settings');
    var theme = 'system';
    if (raw) {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed.theme === 'string') {
        theme = parsed.theme.trim().toLowerCase();
      }
    }
    var isDark =
      theme === 'dark' ||
      (theme !== 'light' &&
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);
    var root = document.documentElement;
    if (isDark) {
      root.classList.add('sl-theme-dark');
      root.classList.remove('sl-theme-light');
    } else {
      root.classList.remove('sl-theme-dark');
      root.classList.add('sl-theme-light');
    }
    root.setAttribute('data-theme', isDark ? 'dark' : 'light');
    root.style.colorScheme = isDark ? 'dark' : 'light';
  } catch (e) {
    // Ignore storage or matchMedia access errors
  }
})();
