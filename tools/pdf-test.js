/* PDF 文本层定位算法测试：用真实 pdf.js 解析真实 PDF，验证文本项定位数学 */
const path = require('path');
const pdfjsLib = require(path.resolve(__dirname, '..', 'vendor', 'pdf.min.js'));
pdfjsLib.GlobalWorkerOptions.workerSrc = path.resolve(__dirname, '..', 'vendor', 'pdf.worker.min.js');

function buildPdf(line1, line2) {
  const content = ['BT', '/F1 24 Tf', '72 720 Td', `(${line1}) Tj`, '0 -40 Td', `(${line2}) Tj`, 'ET'].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xrefPos = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += String(off).padStart(10, '0') + ' 00000 n \n';
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/* 与 pdfviewer.js 中 buildTextLayer 完全一致的计算 */
function layout(items, vp) {
  const out = [];
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
    const fontHeight = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[1], tx[3]) || 10;
    out.push({
      text: item.str,
      left: tx[4],
      top: tx[5] - fontHeight * 0.86,
      fontSize: fontHeight,
      widthPx: item.width * vp.scale
    });
  }
  return out;
}

const results = [];
const check = (n, c, e = '') => results.push(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  -> ' + String(e).slice(0, 160)}`);

(async () => {
  const buf = buildPdf('Hello LingoPick PDF', 'Translation test line');
  check('构造出 PDF 文件', buf.length > 300 && buf.slice(0, 5).toString() === '%PDF-');

  let doc;
  try {
    doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: false }).promise;
  } catch (e) {
    check('pdf.js 解析 PDF', false, e.message);
    console.log(results.join('\n'));
    process.exit(1);
  }
  check('pdf.js 解析 PDF', !!doc && doc.numPages === 1, doc && doc.numPages);

  const page = await doc.getPage(1);
  check('获取页面', !!page);

  const scale = 1.5;
  const vp = page.getViewport({ scale });
  check('视口尺寸正确', Math.abs(vp.width - 612 * scale) < 1 && Math.abs(vp.height - 792 * scale) < 1,
    `${vp.width}x${vp.height}`);

  const tc = await page.getTextContent();
  check('拿到文本层条目', tc.items.length >= 2, tc.items.length);

  const boxes = layout(tc.items, vp);
  check('定位条目数正确', boxes.length >= 2, boxes.length);
  check('文本内容正确', boxes.map((b) => b.text).join(' ').includes('LingoPick'),
    boxes.map((b) => b.text).join(' | '));
  check('字号为有限正数', boxes.every((b) => Number.isFinite(b.fontSize) && b.fontSize > 2 && b.fontSize < 200),
    boxes.map((b) => b.fontSize.toFixed(1)).join(','));
  check('横坐标在页内', boxes.every((b) => b.left >= -5 && b.left <= vp.width + 5),
    boxes.map((b) => b.left.toFixed(1)).join(','));
  check('纵坐标在页内', boxes.every((b) => b.top >= -40 && b.top <= vp.height + 40),
    boxes.map((b) => b.top.toFixed(1)).join(','));
  check('占位宽度为正', boxes.every((b) => b.widthPx > 0), boxes.map((b) => b.widthPx.toFixed(1)).join(','));

  // 第二行应在第一行下方
  if (boxes.length >= 2) {
    check('第二行位于第一行下方', boxes[1].top > boxes[0].top,
      `${boxes[0].top.toFixed(1)} → ${boxes[1].top.toFixed(1)}`);
  }

  // 缩放线性验证：scale 翻倍，坐标应同步翻倍
  const vp2 = page.getViewport({ scale: scale * 2 });
  const boxes2 = layout(tc.items, vp2);
  if (boxes.length && boxes2.length) {
    const ratio = boxes2[0].left / (boxes[0].left || 1);
    check('缩放时坐标线性放大', Math.abs(ratio - 2) < 0.05, ratio.toFixed(3));
    check('缩放时字号线性放大', Math.abs(boxes2[0].fontSize / boxes[0].fontSize - 2) < 0.05,
      (boxes2[0].fontSize / boxes[0].fontSize).toFixed(3));
  }

  // 视口 transform 基础校验
  check('Util.transform 可用', typeof pdfjsLib.Util.transform === 'function');

  console.log(results.join('\n'));
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
