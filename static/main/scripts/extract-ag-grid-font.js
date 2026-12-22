// ag-grid-community의 agGridQuartzFont.css에 data: URI로 든 아이콘 글꼴을 src/fonts/agGridQuartz.woff2로 꺼낸다.
// Forge CSP가 data: 글꼴을 막기 때문에 정적 파일로 빌드에 넣는다 (src/agGridFont.css, 결정 5).
// 사용: static/main에서 `node scripts/extract-ag-grid-font.js` (ag-grid-community를 올린 뒤)
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'node_modules/ag-grid-community/styles/agGridQuartzFont.css'), 'utf8');
const m = css.match(/url\(data:font\/woff2;[^,]*base64,([A-Za-z0-9+/=]+)\)/);
if (!m) throw new Error('agGridQuartzFont.css에서 woff2 data: URI를 찾지 못했습니다');
const out = path.join(root, 'src/fonts/agGridQuartz.woff2');
fs.writeFileSync(out, Buffer.from(m[1], 'base64'));
console.log(`wrote ${path.relative(root, out)} (${fs.statSync(out).size} B)`);
