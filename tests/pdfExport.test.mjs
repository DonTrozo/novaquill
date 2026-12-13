import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { PDFDocument, PDFName, PDFRawStream, degrees } from 'pdf-lib';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const path = new URL('../src/lib/buildSignedPdf.ts', import.meta.url);
const js = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  .replace('"pdf-lib"', JSON.stringify(new URL(`file://${require.resolve('pdf-lib')}`).href))
  .replace('"./pdfPlacement"', JSON.stringify(new URL('../src/lib/pdfPlacement.ts', import.meta.url).href))
  .replace('"./textLayout"', JSON.stringify(new URL('../src/lib/textLayout.ts', import.meta.url).href))
  .replace('"./documentInk"', JSON.stringify(new URL('../src/lib/documentInk.ts', import.meta.url).href));
const { buildSignedPdf } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(name, data) {
  const type = Buffer.from(name); const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([size, type, data, crc]);
}
function signaturePng(width, height) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const pixels = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = y * (width * 4 + 1) + 1 + x * 4;
    pixels[offset + 2] = 180; pixels[offset + 3] = Math.abs(y - x * height / width) < 8 ? 255 : 0;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

test('actual exporter preserves high-resolution signature, searchable original text and page count', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  page.drawText('Original document text', { x: 50, y: 700 });
  const second = pdf.addPage([600, 800]);
  second.setRotation(degrees(90));
  const png = signaturePng(1800, 600);
  const out = await buildSignedPdf({ pdfBytes: await pdf.save(), sigDataUrl: `data:image/png;base64,${png.toString('base64')}`, page: 2, x: 100, y: 200, width: 240, signatureHeight: 80, rotation: 30,
    textElements: [{ id: 'name', page: 1, x: 100, y: 300, width: 200, height: 36, fontSize: 14, text: 'Trozo Antonio' }],
    pdfViewportSizes: { 1: { width: 720, height: 960 }, 2: { width: 960, height: 720 } } });
  const reopened = await PDFDocument.load(out);
  assert.equal(reopened.getPageCount(), 2);
  assert.equal(reopened.getPage(1).getRotation().angle, 90);
  const images = reopened.context.enumerateIndirectObjects().map(([, object]) => object).filter((object) => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
  assert.ok(images.some((image) => image.dict.get(PDFName.of('Width'))?.asNumber() === 1800 && image.dict.get(PDFName.of('Height'))?.asNumber() === 600));
  const extracted = spawnSync('pdftotext', ['-', '-'], { input: Buffer.from(out), encoding: 'utf8' });
  if (!extracted.error) { assert.equal(extracted.status, 0); assert.match(extracted.stdout, /Original document text/); assert.match(extracted.stdout, /Trozo Antonio/); }
});

test('exporting a form without a signature works', async () => {
  const pdf = await PDFDocument.create(); pdf.addPage([600, 800]);
  const out = await buildSignedPdf({ pdfBytes: await pdf.save(), sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0,
    textElements: [{ id: 'checkbox', page: 1, x: 40, y: 40, width: 32, height: 32, fontSize: 18, text: 'X' }], pdfViewportSizes: {} });
  assert.equal((await PDFDocument.load(out)).getPageCount(), 1);
});

test('missing signature page produces an error instead of silently signing a different page', async () => {
  const pdf = await PDFDocument.create(); pdf.addPage([600, 800]);
  await assert.rejects(buildSignedPdf({ pdfBytes: await pdf.save(), sigDataUrl: `data:image/png;base64,${signaturePng(10,10).toString('base64')}`, page: 2, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0, textElements: [], pdfViewportSizes: {} }), /page that no longer exists/);
});

test('legacy saved JPEG signatures export successfully at their original resolution', async () => {
  const pdf = await PDFDocument.create(); pdf.addPage([600, 800]);
  const jpeg = readFileSync(new URL('./fixtures/signature.jpg', import.meta.url));
  const out = await buildSignedPdf({ pdfBytes: await pdf.save(), sigDataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`, page: 1, x: 10, y: 10, width: 160, signatureHeight: 80, rotation: 0, textElements: [], pdfViewportSizes: {} });
  const reopened = await PDFDocument.load(out);
  const images = reopened.context.enumerateIndirectObjects().map(([, object]) => object).filter((object) => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
  assert.ok(images.some((image) => image.dict.get(PDFName.of('Width'))?.asNumber() === 32 && image.dict.get(PDFName.of('Height'))?.asNumber() === 16));
});

for (const angle of [0, 90, 180, 270]) {
  test(`direct handwriting exports at the drawn position on a page rotated ${angle} degrees`, async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([600, 800]); page.setCropBox(20, 30, 500, 700); page.setRotation(degrees(angle));
    const sideways = angle === 90 || angle === 270;
    const ink = { page: 1, points: [{ x: 100, y: 200 }, { x: 140, y: 200 }], color: '#ff0000', width: 4, viewport: { width: sideways ? 700 : 500, height: sideways ? 500 : 700 } };
    const parameters = { pdfBytes: await pdf.save(), sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0, textElements: [], pdfViewportSizes: {}, inkStrokes: [ink] };
    const out = await buildSignedPdf(parameters);
    const reopened = await PDFDocument.load(out);
    const images = reopened.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
    assert.equal(images.length, 0, 'direct ink must stay vector, rather than becoming a signature image');
    const folder = mkdtempSync(join(tmpdir(), 'novaquill-ink-'));
    try {
      const file = join(folder, 'signed.pdf'); writeFileSync(file, out);
      const rendered = spawnSync('pdftoppm', ['-r', '72', '-cropbox', '-singlefile', file, join(folder, 'page')]);
      if (!rendered.error) {
        assert.equal(rendered.status, 0, rendered.stderr.toString());
        const ppm = readFileSync(join(folder, 'page.ppm'));
        const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.toString('latin1'));
        assert.ok(header); const width = Number(header[1]); const height = Number(header[2]);
        assert.equal(width, ink.viewport.width); assert.equal(height, ink.viewport.height);
        const pixels = ppm.subarray(header[0].length);
        const offset = (200 * width + 110) * 3;
        assert.ok(pixels[offset] > 200 && pixels[offset + 1] < 80 && pixels[offset + 2] < 80, 'red ink should appear at the exact on-document coordinates');
      }
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
}

test('direct ink supports several pages and a one-point dot', async () => {
  const pdf = await PDFDocument.create(); pdf.addPage([600, 800]); pdf.addPage([600, 800]);
  const strokes = [1, 2].map((page) => ({ page, points: [{ x: 30, y: 40 }], color: '#0000ff', width: 2, viewport: { width: 600, height: 800 } }));
  const out = await buildSignedPdf({ pdfBytes: await pdf.save(), sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0, textElements: [], pdfViewportSizes: {}, inkStrokes: strokes });
  const reopened = await PDFDocument.load(out);
  assert.equal(reopened.getPageCount(), 2);
  assert.ok(reopened.getPage(0).node.Contents()); assert.ok(reopened.getPage(1).node.Contents());
});

test('detected native form fields export their entered values and flatten without hiding the text', async () => {
  const pdf = await PDFDocument.create(); const pg = pdf.addPage([600, 800]);
  const field = pdf.getForm().createTextField('Full name'); field.addToPage(pg, { x: 100, y: 650, width: 250, height: 30 }); field.setText('Old value');
  const out = await buildSignedPdf({ pdfBytes: await pdf.save(), sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0, textElements: [{ id: 'native', fieldName: 'Full name', page: 1, x: 100, y: 120, width: 250, height: 30, fontSize: 14, text: 'Mock Completed Name' }], pdfViewportSizes: { 1: { width: 600, height: 800 } } });
  const reopened = await PDFDocument.load(out); assert.equal(reopened.getForm().getFields().length, 0);
  const extracted = spawnSync('pdftotext', ['-', '-'], { input: Buffer.from(out), encoding: 'utf8' });
  assert.equal(extracted.status, 0); assert.match(extracted.stdout, /Mock Completed Name/); assert.doesNotMatch(extracted.stdout, /Old value/);
});

test('small numeric font sizes survive zoom and export for placed text and native fields', async () => {
  const { DOMMatrix, Path2D, ImageData } = await import('@napi-rs/canvas');
  globalThis.DOMMatrix = DOMMatrix; globalThis.Path2D = Path2D; globalThis.ImageData = ImageData;
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  for (const native of [false, true]) for (const zoom of [0.5, 2]) for (const points of [1, 5.5]) {
    const pdf = await PDFDocument.create(); const page = pdf.addPage([600, 800]);
    if (native) {
      const field = pdf.getForm().createTextField('Name');
      field.addToPage(page, { x: 100, y: 600, width: 250, height: 30 });
      field.setText('Old');
      field.acroField.setDefaultAppearance(`${field.acroField.getDefaultAppearance()}\n1 g`);
    }
    const out = await buildSignedPdf({ pdfBytes: await pdf.save(), sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0,
      textElements: [{ id: 'small', ...(native ? { fieldName: 'Name' } : {}), page: 1, x: 100 * zoom, y: 170 * zoom, width: 250 * zoom, height: 30 * zoom, fontSize: points * zoom, text: 'Small text' }],
      pdfViewportSizes: { 1: { width: 600 * zoom, height: 800 * zoom } } });
    const task = getDocument({ data: out, useSystemFonts: true });
    try {
      const result = await task.promise; const pg = await result.getPage(1); const text = await pg.getTextContent();
      const item = text.items.find(item => item.str === 'Small text');
      assert.ok(item, `text missing: native=${native}, zoom=${zoom}, points=${points}`);
      assert.ok(Math.abs(item.height - points) < 0.01, `export size ${item.height} must equal ${points} pt`);
      const operators = await pg.getOperatorList();
      const colours = operators.fnArray.flatMap((fn, index) => fn === OPS.setFillRGBColor ? [operators.argsArray[index]] : []);
      assert.ok(colours.some(args => args[0] === '#000000' || Array.from(args).every(value => value === 0)), 'exported text must use black, including fields originally configured white');
    } finally { await task.destroy(); }
  }
});

test('moving text out of a native field exports only at its new position', async () => {
  const pdf = await PDFDocument.create(); const page = pdf.addPage([600, 800]);
  const field = pdf.getForm().createTextField('Name');
  field.addToPage(page, { x: 100, y: 600, width: 250, height: 30 }); field.setText('Original field value');
  const out = await buildSignedPdf({ pdfBytes: await pdf.save(), sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0,
    textElements: [{ id: 'moved', sourceFieldName: 'Name', page: 1, x: 200, y: 350, width: 250, height: 30, fontSize: 8, text: 'Moved text' }],
    pdfViewportSizes: { 1: { width: 600, height: 800 } } });
  const { DOMMatrix, Path2D, ImageData } = await import('@napi-rs/canvas');
  globalThis.DOMMatrix = DOMMatrix; globalThis.Path2D = Path2D; globalThis.ImageData = ImageData;
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: out, useSystemFonts: true });
  try {
    const doc = await task.promise; const content = await (await doc.getPage(1)).getTextContent();
    assert.ok(!content.items.some(item => item.str === 'Original field value'));
    const moved = content.items.filter(item => item.str === 'Moved text');
    assert.equal(moved.length, 1);
    assert.equal(moved[0].transform[4], 208);
    assert.ok(Math.abs(moved[0].transform[5] - (800 - 350 - 15 - 8 * 0.35)) < 0.01);
  } finally { await task.destroy(); }
});

test('auto-fitted table entries preserve font, cell bounds and page position at different zoom levels', async () => {
  const { DOMMatrix, Path2D, ImageData } = await import('@napi-rs/canvas');
  globalThis.DOMMatrix = DOMMatrix; globalThis.Path2D = Path2D; globalThis.ImageData = ImageData;
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await PDFDocument.create(); pdf.addPage([600, 800]); pdf.addPage([420, 600]);
  const bytes = await pdf.save(); let previous;
  for (const zoom of [0.5, 1.5, 2]) {
    const elements = [1, 2].map(page => ({ id: `table-${page}`, page, x: 180 * zoom, y: 150 * zoom, width: 130 * zoom, height: 20 * zoom,
      fontSize: 10 * zoom, preferredFontSize: 10 * zoom, fontName: 'Times-Roman', autoFit: true, padding: 2 * zoom, text: 'Synthetic Longname Example For Fitting' }));
    const out = await buildSignedPdf({ pdfBytes: bytes, sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0, textElements: elements,
      pdfViewportSizes: { 1: { width: 600 * zoom, height: 800 * zoom }, 2: { width: 420 * zoom, height: 600 * zoom } } });
    const task = getDocument({ data: out, useSystemFonts: true });
    try {
      const doc = await task.promise; const actual = [];
      for (const number of [1, 2]) {
        const content = await (await doc.getPage(number)).getTextContent();
        const item = content.items.find(item => item.str === elements[0].text);
        assert.ok(item); assert.ok(item.width <= 126 + 0.01); assert.ok(item.height < 10);
        assert.equal(item.transform[4], 182);
        assert.equal(content.styles[item.fontName].fontFamily, 'serif');
        actual.push([item.height, item.width, ...item.transform]);
      }
      if (previous) actual.forEach((values, index) => values.forEach((value, column) => assert.ok(Math.abs(value - previous[index][column]) < 0.01, 'zoom must not change exported document geometry')));
      previous = actual;
    } finally { await task.destroy(); }
  }
});

test('a ruled entry exports on the label baseline at every zoom', async () => {
  const { DOMMatrix, Path2D, ImageData } = await import('@napi-rs/canvas');
  globalThis.DOMMatrix = DOMMatrix; globalThis.Path2D = Path2D; globalThis.ImageData = ImageData;
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await PDFDocument.create(); const page = pdf.addPage([600, 800]);
  page.drawText('Effective Date:', { x: 45, y: 650, size: 12 });
  const bytes = await pdf.save();
  for (const zoom of [0.56, 1, 2]) {
    const out = await buildSignedPdf({ pdfBytes: bytes, sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0,
      textElements: [{ id: 'rule', page: 1, x: 145 * zoom, y: 130 * zoom, width: 250 * zoom, height: 22 * zoom, baseline: 20 * zoom, fontSize: 12 * zoom, padding: 2 * zoom, autoFit: true, text: 'The black room' }],
      pdfViewportSizes: { 1: { width: 600 * zoom, height: 800 * zoom } } });
    const task = getDocument({ data: out, useSystemFonts: true });
    try {
      const content = await (await (await task.promise).getPage(1)).getTextContent();
      const original = content.items.find(item => item.str === 'Effective Date:');
      const inserted = content.items.find(item => item.str === 'The black room');
      assert.ok(original && inserted);
      assert.ok(Math.abs(original.transform[5] - inserted.transform[5]) < 0.01);
    } finally { await task.destroy(); }
  }
});

test('export uses classic cross-reference tables for the documented reader-compatibility input', async () => {
  const input = readFileSync(new URL('./fixtures/object-stream-input.pdf', import.meta.url));
  const out = await buildSignedPdf({ pdfBytes: input, sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0,
    textElements: [{ id: 'compatibility', page: 1, x: 40, y: 40, width: 200, height: 32, fontSize: 12, text: 'Compatibility test' }], pdfViewportSizes: {} });
  const text = Buffer.from(out).toString('latin1');
  const offset = Number(/startxref\s+(\d+)\s+%%EOF/.exec(text)[1]);
  assert.equal(text.slice(offset, offset + 4), 'xref');
  assert.doesNotMatch(text, /\/Type\s*\/ObjStm/);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: out.slice() });
  try {
    const preview = await task.promise;
    assert.equal(preview.numPages, 1);
    assert.match((await (await preview.getPage(1)).getTextContent()).items.map(item => item.str ?? '').join(' '), /Compatibility test/);
  } finally { await task.destroy(); }
});

test('twelve-page completed PDF retains visible content, filled forms and signatures in independent readers', async () => {
  const input = await PDFDocument.create();
  const fields = input.getForm();
  for (let number = 1; number <= 12; number++) {
    const page = input.addPage([600, 800]);
    page.drawText(`Original page ${number}`, { x: 50, y: 700 });
    const field = fields.createTextField(`name-${number}`);
    field.setText(`Existing form value ${number}`);
    field.addToPage(page, { x: 50, y: 550, width: 350, height: 30 });
  }
  const textElements = Array.from({ length: 12 }, (_, index) => ({ id: `edit-${index}`, page: index + 1, x: 50, y: 300, width: 300, height: 30, fontSize: 12, text: `Completed page ${index + 1}` }));
  const inkStrokes = Array.from({ length: 12 }, (_, index) => ({ page: index + 1, points: [{ x: 60, y: 400 }, { x: 130, y: 430 }, { x: 180, y: 400 }], color: '#0000ff', width: 3, viewport: { width: 600, height: 800 } }));
  const out = await buildSignedPdf({ pdfBytes: await input.save(), sigDataUrl: null, page: 12, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0, textElements, inkStrokes, pdfViewportSizes: {} });
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: out.slice() });
  try {
    const preview = await task.promise;
    assert.equal(preview.numPages, 12);
    for (let number = 1; number <= 12; number++) {
      const content = (await (await preview.getPage(number)).getTextContent()).items.map(item => item.str ?? '').join(' ');
      assert.ok(content.includes(`Original page ${number}`));
      assert.ok(content.includes(`Completed page ${number}`));
      assert.ok(content.includes(`Existing form value ${number}`));
    }
  } finally { await task.destroy(); }
  const folder = mkdtempSync(join(tmpdir(), 'novaquill-twelve-pages-'));
  try {
    const file = join(folder, 'completed.pdf'); writeFileSync(file, out);
    const rendered = spawnSync('pdftoppm', ['-r', '36', file, join(folder, 'page')]);
    assert.ifError(rendered.error);
    assert.equal(rendered.status, 0, rendered.stderr.toString());
    for (let number = 1; number <= 12; number++) {
      const ppm = readFileSync(join(folder, `page-${String(number).padStart(2, '0')}.ppm`));
      const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.toString('latin1'));
      assert.ok(header);
      const pixels = ppm.subarray(header[0].length);
      assert.ok(pixels.filter(value => value < 200).length > 200, `page ${number} must render real content`);
      let blue = 0;
      for (let i = 0; i < pixels.length; i += 3) if (pixels[i] < 100 && pixels[i + 1] < 100 && pixels[i + 2] > 150) blue++;
      assert.ok(blue > 10, `page ${number} must render its signature`);
    }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('lighter repeated initials export as vector strokes on all twelve pages, including rotated pages', async () => {
  const { repeatInkGroup, setInkGroupWidth } = await import('../src/lib/documentInk.ts');
  const { pagePlacement } = await import('../src/lib/pdfPlacement.ts');
  const input = await PDFDocument.create();
  for (let number = 1; number <= 12; number++) {
    const page = input.addPage([600, 800]);
    if (number % 2 === 0) page.setRotation(degrees(90));
    page.drawText(`Original page ${number}`, { x: 50, y: 700 });
  }
  const pages = input.getPages().map(page => { const { width, height } = pagePlacement(page); return { width, height }; });
  const strokes = [{ groupId: 'initials', page: 1, points: [{ x: 500, y: 750 }, { x: 530, y: 770 }], width: 4, color: '#111111', viewport: pages[0] }];
  const inkStrokes = repeatInkGroup(setInkGroupWidth(strokes, 'initials', 1, 0.5), 'initials', 1, pages);
  const out = await buildSignedPdf({ pdfBytes: await input.save(), sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0, textElements: [], inkStrokes, pdfViewportSizes: {} });
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: out.slice() });
  try {
    const preview = await task.promise;
    assert.equal(preview.numPages, 12);
    for (let page = 1; page <= 12; page++) {
      const operators = await (await preview.getPage(page)).getOperatorList();
      const widths = operators.argsArray.filter((_, index) => operators.fnArray[index] === OPS.setLineWidth).map(args => args[0]);
      assert.ok(widths.includes(0.5), `page ${page} exports the chosen thin line weight`);
      assert.ok(!widths.includes(4), `page ${page} does not export the original thick weight`);
    }
  } finally { await task.destroy(); }
});

test('a resized detected field exports a wrapped paragraph instead of the original widget value', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  const field = pdf.getForm().createTextField('Comments');
  field.addToPage(page, { x: 60, y: 650, width: 200, height: 24 });
  field.setText('Old widget value');
  const text = 'First paragraph contains enough words to wrap across several lines.\nSecond paragraph remains visible.';
  const out = await buildSignedPdf({ pdfBytes: await pdf.save(), sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0,
    textElements: [{ id: 'field-1-comments', detectedFieldId: 'comments', sourceFieldName: 'Comments', multiline: true, autoFit: false, page: 1, x: 60, y: 126, width: 180, height: 160, fontSize: 12, padding: 2, text }], pdfViewportSizes: { 1: { width: 600, height: 800 } } });
  const extracted = spawnSync('pdftotext', ['-', '-'], { input: Buffer.from(out), encoding: 'utf8' });
  assert.equal(extracted.status, 0);
  assert.match(extracted.stdout.replace(/\s+/g, ' '), /First paragraph contains enough words to wrap across several lines\. Second paragraph remains visible\./);
  assert.doesNotMatch(extracted.stdout, /Old widget value/);
});

test('completed paragraph and ink preserve classic PDF serialization and flattened form integrity', async () => {
  const input = await PDFDocument.create();
  const page = input.addPage([600, 800]);
  page.drawText('Original document', { x: 50, y: 750 });
  const field = input.getForm().createTextField('Name');
  field.addToPage(page, { x: 50, y: 680, width: 200, height: 25 });
  field.setText('Existing name');
  const out = await buildSignedPdf({ pdfBytes: await input.save({useObjectStreams: true}), sigDataUrl: null, page: 1, x: 0, y: 0, width: 200, signatureHeight: 80, rotation: 0,
    textElements: [{ id: 'text-paragraph', multiline: true, page: 1, x: 50, y: 200, width: 180, height: 120, fontSize: 12, text: 'A completed paragraph with multiple lines of text.\nAnother line.' }],
    inkStrokes: [{ page: 1, points: [{ x: 60, y: 400 }, { x: 100, y: 420 }], color: '#111111', width: 2, viewport: { width: 600, height: 800 } }],
    pdfViewportSizes: { 1: { width: 600, height: 800 } } });
  const serialized = Buffer.from(out).toString('latin1');
  assert.ok(serialized.startsWith('%PDF-'));
  const offset = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(serialized)[1]);
  assert.equal(serialized.slice(offset, offset + 4), 'xref');
  assert.doesNotMatch(serialized, /\/Type\s*\/ObjStm/);
  const reopened = await PDFDocument.load(out, { throwOnInvalidObject: true });
  assert.equal(reopened.getPageCount(), 1);
  assert.equal(reopened.getForm().getFields().length, 0);
  const result = spawnSync('pdftotext', ['-', '-'], { input: Buffer.from(out), encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Original document/);
  assert.match(result.stdout, /Existing name/);
  assert.match(result.stdout.replace(/\s+/g, ' '), /A completed paragraph with multiple lines of text\. Another line\./);
});
