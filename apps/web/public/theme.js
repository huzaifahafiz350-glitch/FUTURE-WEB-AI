// Runs before the first paint, so that a dark theme does not flash white.
try { var t = localStorage.getItem('fwai-theme') } catch (e) {}
document.documentElement.dataset.theme = t === 'dark' || t === 'light' ? t : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
