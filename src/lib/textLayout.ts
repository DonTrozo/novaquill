import { StandardFontEmbedder, StandardFonts } from "pdf-lib";

export type TextGeometry = {
  text: string; width: number; height: number; fontSize: number;
  fontName?: string; preferredFontSize?: number; autoFit?: boolean; padding?: number; baseline?: number; multiline?: boolean;
};

export function matchingFont(name = "", bold = false, italic = false): string {
  const lower = name.toLowerCase();
  bold ||= /bold|black|semibold|demi/.test(lower);
  italic ||= /italic|oblique/.test(lower);
  if (/courier|mono|consolas/.test(lower)) return bold ? italic ? "Courier-BoldOblique" : "Courier-Bold" : italic ? "Courier-Oblique" : "Courier";
  if (/times|georgia|cambria|^serif$/.test(lower)) return bold ? italic ? "Times-BoldItalic" : "Times-Bold" : italic ? "Times-Italic" : "Times-Roman";
  return bold ? italic ? "Helvetica-BoldOblique" : "Helvetica-Bold" : italic ? "Helvetica-Oblique" : "Helvetica";
}

export function textFont(name?: string) {
  const chosen = name && Object.values(StandardFonts).includes(name as StandardFonts) ? name : "Helvetica";
  return StandardFontEmbedder.for(chosen as Parameters<typeof StandardFontEmbedder.for>[0]);
}

export function cssFont(name?: string) {
  return {
    fontFamily: name?.startsWith("Times") ? '"Times New Roman", Times, serif' : name?.startsWith("Courier") ? '"Courier New", monospace' : 'Arial, Helvetica, sans-serif',
    fontWeight: name?.includes("Bold") ? 700 : 400,
    fontStyle: /Italic|Oblique/.test(name ?? "") ? "italic" : "normal",
  };
}

// Existing free text boxes also gain paragraph support.
export function isParagraph(item: TextGeometry & { id?: string; detectedFieldId?: string; fieldName?: string }) {
  return item.multiline ?? (Boolean(item.id?.startsWith("text-")) && !item.detectedFieldId && !item.fieldName);
}

export function paragraphLines(item: TextGeometry) {
  const font = textFont(item.fontName);
  const padding = item.padding ?? 2;
  const available = Math.max(1, item.width - 2 * padding);
  const size = item.fontSize;
  const measure = (value: string) => {
    try { return Array.from(value).reduce((sum, char) => sum + font.widthOfTextAtSize(char, size), 0); }
    catch { return Array.from(value).length * size * 0.65; }
  };
  const lines: string[] = [];
  for (const paragraph of item.text.replace(/\r\n?/g, "\n").split("\n")) {
    let line = "";
    for (const word of paragraph.match(/\S+|[^\S\n]+/g) ?? []) {
      if (line && !/^\s+$/.test(word) && measure(line + word) > available) {
        lines.push(line.trimEnd()); line = "";
      }
      for (const char of word) {
        if (line && measure(line + char) > available) {
          lines.push(line.trimEnd()); line = "";
          if (/\s/.test(char)) continue;
        }
        line += char;
      }
    }
    lines.push(line.trimEnd());
  }
  const lineHeight = size * 1.4;
  const ascent = Number(font.font.Ascender ?? font.font.FontBBox[3]) / 1000;
  return { lines, lineHeight, baseline: padding + size * ascent + (lineHeight - size) / 2,
    height: padding * 2 + lines.length * lineHeight, padding };
}

// The same metrics determine fit, baseline and alignment on screen and in the PDF.
export function layoutText(item: TextGeometry & { id?: string; detectedFieldId?: string; fieldName?: string }) {
  const font = textFont(item.fontName);
  const padding = item.padding ?? (item.autoFit ? Math.min(item.height * 0.1, 2) : 8);
  const preferred = item.preferredFontSize ?? item.fontSize;
  let unitWidth: number;
  try { // PDF drawText emits a single Tj string, without pair-kerning adjustments.
    unitWidth = Array.from(item.text).reduce((width, character) => width + font.widthOfTextAtSize(character, 1), 0); }
  catch { unitWidth = Array.from(item.text).length * 0.65; }
  const ascent = Number(font.font.Ascender ?? font.font.FontBBox[3]) / 1000;
  const descent = Number(font.font.Descender ?? font.font.FontBBox[1]) / 1000;
  const size = item.autoFit && !isParagraph(item) ? Math.max(0.01, Math.min(preferred, Math.max(0.01, item.width - padding * 2) / (unitWidth || 1), Math.max(0.01, item.height - padding * 2) / (ascent - descent))) : item.fontSize;
  const baseline = isParagraph(item) ? paragraphLines(item).baseline : item.baseline ?? (item.autoFit ? (item.height - (ascent - descent) * size) / 2 + ascent * size : item.height / 2 + size * 0.35);
  return { size, padding, baseline, textWidth: unitWidth * size, fontName: font.fontName };
}

export function scaleText<T extends TextGeometry & { x: number; y: number }>(item: T, ratio: number): T {
  return { ...item, x: item.x * ratio, y: item.y * ratio, width: item.width * ratio, height: item.height * ratio, fontSize: item.fontSize * ratio,
    ...(item.preferredFontSize !== undefined ? { preferredFontSize: item.preferredFontSize * ratio } : {}),
    ...(item.padding !== undefined ? { padding: item.padding * ratio } : {}),
    ...(item.baseline !== undefined ? { baseline: item.baseline * ratio } : {}) };
}

export function nativeInputBox(layout: { size: number; baseline: number }, metrics: { ascent: number; descent: number } | null) {
  const ascent = metrics && Number.isFinite(metrics.ascent) ? metrics.ascent : layout.size * 0.8;
  const descent = metrics && Number.isFinite(metrics.descent) ? metrics.descent : layout.size * 0.2;
  const height = Math.max(layout.size * 1.4, ascent + descent);
  return { top: layout.baseline - ascent - (height - ascent - descent) / 2, height };
}
