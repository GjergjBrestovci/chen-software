import { measureTextWidth } from '../geometry';
import { messages } from '../i18n/messages.en';
import type { ErDocument } from '../model/types';
import { fileNameFor } from '../persistence/fileIO';
import { describeDiagram } from './drawing';
import { renderSvg } from './renderSvg';
import type { RenderedSvg } from './renderSvg';

/**
 * Image export: the same drawing as the PDF, as an SVG file or a PNG picture,
 * so a diagram can be pasted straight into a Word document, OneNote or slides.
 */

export const SVG_EXTENSION = '.svg';
export const PNG_EXTENSION = '.png';

/** Pixels per diagram unit, so the PNG stays sharp when it is scaled up in a document. */
export const PNG_SCALE = 2;

const BACKGROUND = '#ffffff';

export interface ImageOptions {
  /** Leave out the crown and plug, which are not Chen notation. */
  standardNotation: boolean;
  /** Put the diagram title, and the student's name if given, at the top, as the PDF does. */
  includeHeader: boolean;
  studentName: string;
}

const TITLE_SIZE = 16;
const NAME_SIZE = 11;
const LINE_GAP = 4;
const HEADER_GAP = 16;
const HEADER_PADDING = 16;

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Thrown when there is nothing on the canvas to make an image of. */
export class EmptyDiagramError extends Error {
  constructor() {
    super('The diagram is empty.');
    this.name = 'EmptyDiagramError';
  }
}

/** The diagram as SVG markup with a white background, ready to save. */
export function buildSvg(document: ErDocument, options: ImageOptions): RenderedSvg {
  const rendered = renderSvg(describeDiagram(document), {
    standardNotation: options.standardNotation,
  });
  if (rendered.width <= 0 || rendered.height <= 0) {
    throw new EmptyDiagramError();
  }
  // A transparent image turns dark text unreadable on a dark slide or page.
  // The view box starts where the diagram starts, not at 0,0.
  const [x0 = 0, y0 = 0, w0 = 0, h0 = 0] = (
    /viewBox="([^"]*)"/.exec(rendered.svg)?.[1]?.split(' ') ?? []
  ).map(Number);

  let header = '';
  const x = x0;
  let y = y0;
  let width = w0;
  let height = h0;
  if (options.includeHeader) {
    const title = document.title.trim().length > 0 ? document.title : messages.document.untitled;
    const name = options.studentName.trim();
    const headerHeight =
      HEADER_PADDING + TITLE_SIZE + (name.length > 0 ? LINE_GAP + NAME_SIZE : 0) + HEADER_GAP;
    const left = x0 + HEADER_PADDING;
    const textWidth = Math.max(
      measureTextWidth(title, TITLE_SIZE),
      name.length > 0 ? measureTextWidth(name, NAME_SIZE) : 0,
    );
    y = y0 - headerHeight;
    height = h0 + headerHeight;
    width = Math.max(w0, textWidth + 2 * HEADER_PADDING);
    header =
      `<text x="${String(left)}" y="${String(y + HEADER_PADDING + TITLE_SIZE)}" font-family="helvetica" font-size="${String(TITLE_SIZE)}" font-weight="bold" fill="#1a1a1a">${escapeText(title)}</text>` +
      (name.length > 0
        ? `<text x="${String(left)}" y="${String(y + HEADER_PADDING + TITLE_SIZE + LINE_GAP + NAME_SIZE)}" font-family="helvetica" font-size="${String(NAME_SIZE)}" fill="#1a1a1a">${escapeText(name)}</text>`
        : '');
  }

  const background = `<rect x="${String(x)}" y="${String(y)}" width="${String(width)}" height="${String(height)}" fill="${BACKGROUND}"/>`;
  // A function, not a string: a title may hold `$&` or `$$`, which a replacement
  // string would treat as patterns.
  const svg = rendered.svg.replace(
    /^<svg[^>]*>/,
    () =>
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${String(x)} ${String(y)} ${String(width)} ${String(height)}" width="${String(width)}" height="${String(height)}">${background}${header}`,
  );
  return { svg, width, height };
}

function download(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = globalThis.document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  globalThis.document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Hands the diagram to the browser as an `.svg` download named after the diagram. */
export function exportSvg(document: ErDocument, options: ImageOptions): void {
  const { svg } = buildSvg(document, options);
  download(new Blob([svg], { type: 'image/svg+xml' }), fileNameFor(document.title, SVG_EXTENSION));
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      resolve(image);
    };
    image.onerror = () => {
      reject(new Error('The diagram could not be drawn as an image.'));
    };
    image.src = url;
  });
}

/** Draws the SVG onto a canvas at `PNG_SCALE` and returns it as a PNG. */
export async function buildPng(document: ErDocument, options: ImageOptions): Promise<Blob> {
  const { svg, width, height } = buildSvg(document, options);
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = await loadImage(url);
    const canvas = globalThis.document.createElement('canvas');
    canvas.width = Math.ceil(width * PNG_SCALE);
    canvas.height = Math.ceil(height * PNG_SCALE);
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('This browser cannot draw images.');
    }
    context.fillStyle = BACKGROUND;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('The PNG could not be created.'));
        }
      }, 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Hands the diagram to the browser as a `.png` download named after the diagram. */
export async function exportPng(document: ErDocument, options: ImageOptions): Promise<void> {
  const blob = await buildPng(document, options);
  download(blob, fileNameFor(document.title, PNG_EXTENSION));
}
