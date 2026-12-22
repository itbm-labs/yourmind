import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import './index.css';
import './acknowledgements.css';
import { backend } from './api/backend';

// The Acknowledgements window. build/acknowledgements writes its page, acknowledgements.html.

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
let mode = new URLSearchParams(window.location.search).get('mode') ?? 'system';

function applyTheme() {
  const dark = mode === 'dark' || (mode === 'system' && systemDark.matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
}

applyTheme();
systemDark.addEventListener('change', applyTheme);
backend.onColorMode((next) => {
  mode = next;
  applyTheme();
});

// The window has no address bar to go back with, so do not let a dropped link or file replace the page.
for (const type of ['dragenter', 'dragover', 'drop'] as const) {
  document.addEventListener(type, (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
  });
}
