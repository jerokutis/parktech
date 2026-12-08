import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { build } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = path.join(root, 'standalone', 'Parktech.html');

// Vite compiles the existing app; a classic inline script also works with file://.
const result = await build({
  root,
  configFile: false,
  base: './',
  plugins: [{
    name: 'offline-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (id === path.join(root, 'src', 'styles.css')) {
        return code.replace(/@import\s+url\(['"]https:\/\/fonts\.googleapis\.com\/[^'"\n]*['"]\);?/g, '');
      }
      // Some local-file contexts do not expose randomUUID; prototype record IDs
      // still need to work there without a server or a secure-context dependency.
      if (id.startsWith(path.join(root, 'src') + path.sep) && /\.tsx?$/.test(id)) {
        return code.replaceAll('crypto.randomUUID()', '(globalThis.crypto?.randomUUID?.() ?? "local-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2))');
      }
    },
  }],
  build: {
    write: false,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: { output: { format: 'iife', inlineDynamicImports: true } },
  },
});

if (Array.isArray(result) || !('output' in result)) throw new Error('Unexpected Vite output.');
const htmlAsset = result.output.find(item => item.type === 'asset' && item.fileName === 'index.html');
const entries = result.output.filter(item => item.type === 'chunk');
const styles = result.output.filter(item => item.type === 'asset' && item.fileName.endsWith('.css'));
if (!htmlAsset || entries.length !== 1 || !entries[0].isEntry || styles.length !== 1) {
  throw new Error('Expected one HTML page, one bundled script and one stylesheet.');
}

const fontDefinitions = [
  { family: 'DM Sans', file: 'DM-Sans', weights: '100 1000' },
  { family: 'Manrope', file: 'Manrope', weights: '200 800' },
];
let fontCss = '';
const licenses = [];
for (const font of fontDefinitions) {
  const bytes = await readFile(path.join(root, 'scripts', 'offline-fonts', `${font.file}.ttf`));
  licenses.push(await readFile(path.join(root, 'scripts', 'offline-fonts', `${font.file}-LICENSE.txt`), 'utf8'));
  fontCss += `@font-face{font-family:"${font.family}";font-style:normal;font-weight:${font.weights};font-display:swap;src:url(data:font/ttf;base64,${bytes.toString('base64')}) format("truetype")}\n`;
}

const css = fontCss + String(styles[0].source);
const js = entries[0].code;
const escapeStyle = text => text.replace(/<\/style/gi, '<\\/style');
const escapeScript = text => text.replace(/<\/script/gi, '<\\/script');
let html = String(htmlAsset.source);
let scriptCount = 0;
let styleCount = 0;
html = html.replace(/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*>\s*<\/script>/gi, () => {
  scriptCount++;
  return '';
});
html = html.replace(/<link\b(?=[^>]*\brel=["']stylesheet["'])[^>]*>/gi, () => {
  styleCount++;
  return `<style>${escapeStyle(css)}</style>`;
});
if (scriptCount !== 1 || styleCount !== 1) throw new Error('Could not inline the application assets.');
if (!html.includes('</body>')) throw new Error('The HTML page is missing its body.');
// The original module script was deferred. Run the classic inline bundle only
// after its root element has been parsed, including when opened with file://.
html = html.replace('</body>', () => `<script>${escapeScript(js)}</script></body>`);

// Font redistribution licenses travel inside the same file.
html = html.replace('</head>', () => `<!--\nParktech — LARM. Standalone offline demonstration.\n\n${licenses.join('\n\n').replace(/-->/g, '-- >')}\n-->\n</head>`);

if (/<script\b[^>]*\bsrc\s*=|<link\b[^>]*\bhref\s*=|@import\s|\burl\(\s*["']?(?!data:)/i.test(html)) {
  throw new Error('The standalone HTML still references an external asset.');
}
const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
if (inlineScripts.length !== 1 || html.indexOf('id="root"') > inlineScripts[0].index) {
  throw new Error('Expected one inline script after the application root.');
}
try {
  new Script(inlineScripts[0][1]);
} catch (error) {
  throw new Error(`The exported JavaScript is invalid: ${error.message}`);
}

await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, html);
console.log(`Standalone HTML: ${outputPath} (${Math.round(Buffer.byteLength(html) / 1024)} KB)`);
