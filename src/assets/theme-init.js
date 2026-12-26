(function () {
  var theme = 'dark';
  try {
    var raw = localStorage.getItem('localmind_user_settings');
    if (raw) {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed.theme === 'string') {
        theme = parsed.theme.trim().toLowerCase();
      }
    }
  } catch (e) {
    // Ignore storage access or JSON parse errors and keep dark default
  }
  try {
    var isDark =
      theme === 'system'
        ? Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
        : theme !== 'light';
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
    // Ignore DOM or matchMedia errors
  }
})();
