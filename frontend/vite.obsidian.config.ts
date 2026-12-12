import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * Post-processes the emitted Obsidian plugin stylesheet so every non-root selector
 * is scoped under `.yourmind-root`, preventing any YourMind class names (such as
 * `.modal-header`, `.sidebar`, `.toast`, or `.icon-btn`) from colliding with
 * Obsidian's own workspace UI or other community plugins.
 */
function scopeObsidianCssPlugin(): Plugin {
  const scopeSelectorList = (selectorText: string): string => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const part of selectorText.split(',')) {
      const sel = part.trim();
      if (!sel) continue;
      let scoped: string;
      if (
        sel.startsWith('.yourmind-root') ||
        sel.startsWith('.workspace-leaf-content') ||
        sel === 'from' ||
        sel === 'to' ||
        /^\d+%$/.test(sel)
      ) {
        scoped = sel;
      } else if (sel === ':root') {
        scoped = '.yourmind-root';
      } else if (sel === "[data-theme='dark']" || sel === '[data-theme="dark"]') {
        scoped = ".yourmind-root[data-theme='dark']";
      } else if (sel.startsWith("[data-theme='dark']") || sel.startsWith('[data-theme="dark"]')) {
        scoped = `.yourmind-root${sel}`;
      } else {
        scoped = `.yourmind-root ${sel}`;
      }
      if (!seen.has(scoped)) {
        seen.add(scoped);
        out.push(scoped);
      }
    }
    return out.join(',');
  };

  const transformCss = (css: string): string => {
    let out = '';
    let i = 0;
    const len = css.length;

    const readBlock = (): string => {
      let depth = 1;
      const start = i;
      while (i < len && depth > 0) {
        const ch = css[i++];
        if (ch === '"' || ch === "'") {
          const quote = ch;
          while (i < len) {
            const c = css[i++];
            if (c === '\\') {
              i++;
            } else if (c === quote) {
              break;
            }
          }
        } else if (ch === '/' && css[i] === '*') {
          i++;
          while (i < len && !(css[i] === '*' && css[i + 1] === '/')) i++;
          i += 2;
        } else if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
        }
      }
      return css.slice(start, i - 1);
    };

    while (i < len) {
      // Preserve whitespace and comments
      if (/\s/.test(css[i])) {
        out += css[i++];
        continue;
      }
      if (css[i] === '/' && css[i + 1] === '*') {
        const start = i;
        i += 2;
        while (i < len && !(css[i] === '*' && css[i + 1] === '/')) i++;
        i += 2;
        out += css.slice(start, i);
        continue;
      }

      // Read prelude up to '{' or ';'
      const preludeStart = i;
      while (i < len && css[i] !== '{' && css[i] !== ';') {
        if (css[i] === '"' || css[i] === "'") {
          const quote = css[i++];
          while (i < len) {
            const c = css[i++];
            if (c === '\\') i++;
            else if (c === quote) break;
          }
        } else {
          i++;
        }
      }

      const prelude = css.slice(preludeStart, i).trim();
      if (i >= len) {
        out += prelude;
        break;
      }
      if (css[i] === ';') {
        i++;
        out += `${prelude};`;
        continue;
      }

      // css[i] === '{'
      i++;
      const body = readBlock();
      if (prelude.startsWith('@media') || prelude.startsWith('@supports') || prelude.startsWith('@layer')) {
        out += `${prelude}{${transformCss(body)}}`;
      } else if (prelude.startsWith('@')) {
        // Keep @keyframes, @font-face, etc. verbatim
        out += `${prelude}{${body}}`;
      } else {
        out += `${scopeSelectorList(prelude)}{${body}}`;
      }
    }
    return out;
  };

  return {
    name: 'yourmind-scope-obsidian-css',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const [fileName, asset] of Object.entries(bundle)) {
        if (fileName.endsWith('.css') && asset.type === 'asset') {
          const cssText =
            typeof asset.source === 'string'
              ? asset.source
              : Buffer.from(asset.source).toString('utf8');
          asset.source = transformCss(cssText);
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), scopeObsidianCssPlugin()],
  publicDir: false,
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    outDir: path.resolve(import.meta.dirname, '../internal/obsidian/dist'),
    emptyOutDir: true,
    sourcemap: false,
    minify: true,
    cssCodeSplit: false,
    lib: {
      entry: path.resolve(import.meta.dirname, 'src/obsidian/main.ts'),
      formats: ['cjs'],
      fileName: () => 'main.js',
    },
    rollupOptions: {
      external: [
        'obsidian',
        'electron',
        '@codemirror/autocomplete',
        '@codemirror/collab',
        '@codemirror/commands',
        '@codemirror/language',
        '@codemirror/lint',
        '@codemirror/search',
        '@codemirror/state',
        '@codemirror/view',
        '@lezer/common',
        '@lezer/highlight',
        '@lezer/lr',
        /^node:/,
      ],
      output: {
        exports: 'default',
        assetFileNames: (assetInfo) => {
          if (assetInfo.names?.some((n) => n.endsWith('.css'))) {
            return 'styles.css';
          }
          return '[name][extname]';
        },
      },
    },
  },
});
