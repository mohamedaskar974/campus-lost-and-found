const fs = require('node:fs');
const path = require('node:path');

const htmlPath = path.join(__dirname, '..', 'index.html');
const outPath = path.join(__dirname, '..', 'htmlTemplate.js');

const html = fs.readFileSync(htmlPath, 'utf8');
const b64 = Buffer.from(html, 'utf8').toString('base64');

const content = `const fs = require('node:fs');
const path = require('node:path');

// Embedded fallback string (Base64 decoded) - Auto-generated from index.html
const EMBEDDED_HTML = Buffer.from('${b64}', 'base64').toString('utf8');

function getIndexHtml() {
  const candidates = [
    path.join(__dirname, 'index.html'),
    path.join(process.cwd(), 'index.html'),
    path.join(__dirname, '..', 'index.html'),
    '/var/task/index.html'
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const content = fs.readFileSync(p, 'utf8');
        if (content && content.length > 100) return content;
      }
    } catch (e) {}
  }
  return EMBEDDED_HTML;
}

module.exports = getIndexHtml;
`;

fs.writeFileSync(outPath, content, 'utf8');
console.log('Synced htmlTemplate.js from index.html (' + html.length + ' bytes).');
