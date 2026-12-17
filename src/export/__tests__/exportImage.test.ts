// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  EmptyDiagramError,
  PNG_SCALE,
  buildPng,
  buildSvg,
  exportPng,
  exportSvg,
} from '../exportImage';
import { createEmptyDocument, setTitle } from '../../model/operations';
import { readDocumentJson } from '../../persistence/migrations';
import type { ErDocument } from '../../model/types';

function university(): ErDocument {
  const outcome = readDocumentJson(
    readFileSync(`${process.cwd()}/fixtures/university.erd.json`, 'utf8'),
  );
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.value.document;
}

const OPTIONS = { standardNotation: false };

/** jsdom has no object URLs, image decoding or canvas; these stand in for them. */
let downloads: string[];
let drawn: { width: number; height: number; fill: string | null; images: number };
let blobFromCanvas: Blob | null;
let imageLoads: boolean;
const revokeObjectURL = vi.fn();
let getContext: MockInstance<HTMLCanvasElement['getContext']>;

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_url: string) {
    queueMicrotask(() => {
      if (imageLoads) this.onload?.();
      else this.onerror?.();
    });
  }
}

beforeEach(() => {
  downloads = [];
  drawn = { width: 0, height: 0, fill: null, images: 0 };
  blobFromCanvas = new Blob(['png'], { type: 'image/png' });
  imageLoads = true;
  vi.stubGlobal('Image', FakeImage);
  URL.createObjectURL = vi.fn(() => 'blob:fake');
  revokeObjectURL.mockReset();
  URL.revokeObjectURL = revokeObjectURL;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
  getContext.mockImplementation(function (this: HTMLCanvasElement) {
    const size = (): { width: number; height: number } => ({
      width: this.width,
      height: this.height,
    });
    return {
      set fillStyle(value: string) {
        drawn.fill = value;
      },
      fillRect: () => {
        Object.assign(drawn, size());
      },
      drawImage: () => {
        drawn.images += 1;
      },
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
    callback(blobFromCanvas);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('buildSvg', () => {
  it('draws the diagram on a white background covering the whole view box', () => {
    const { svg, width, height } = buildSvg(university(), OPTIONS);
    const viewBox = /viewBox="([^"]*)"/.exec(svg)?.[1]?.split(' ') ?? [];
    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
    expect(svg).toMatch(
      new RegExp(
        `^<svg[^>]*><rect x="${viewBox[0] ?? ''}" y="${viewBox[1] ?? ''}" width="${viewBox[2] ?? ''}" height="${viewBox[3] ?? ''}" fill="#ffffff"/>`,
      ),
    );
    expect(svg).toContain('STUDENT');
  });

  it('refuses an empty diagram', () => {
    expect(() => buildSvg(createEmptyDocument(), OPTIONS)).toThrow(EmptyDiagramError);
  });
});

describe('exportSvg', () => {
  it('downloads an .svg named after the diagram', () => {
    exportSvg(setTitle(university(), 'My ER Diagram'), OPTIONS);
    expect(downloads).toEqual(['my-er-diagram.svg']);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake');
  });
});

describe('buildPng', () => {
  it('draws the SVG at double size on white', async () => {
    const { width, height } = buildSvg(university(), OPTIONS);
    const blob = await buildPng(university(), OPTIONS);
    expect(blob.type).toBe('image/png');
    expect(drawn).toEqual({
      width: Math.ceil(width * PNG_SCALE),
      height: Math.ceil(height * PNG_SCALE),
      fill: '#ffffff',
      images: 1,
    });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake');
  });

  it('fails when the browser cannot load the SVG', async () => {
    imageLoads = false;
    await expect(buildPng(university(), OPTIONS)).rejects.toThrow(/could not be drawn/);
  });

  it('fails when the browser has no 2D canvas', async () => {
    getContext.mockReturnValue(null);
    await expect(buildPng(university(), OPTIONS)).rejects.toThrow(/cannot draw/);
  });

  it('fails when the canvas gives no PNG back', async () => {
    blobFromCanvas = null;
    await expect(buildPng(university(), OPTIONS)).rejects.toThrow(/PNG could not be created/);
  });
});

describe('exportPng', () => {
  it('downloads a .png named after the diagram', async () => {
    await exportPng(setTitle(university(), 'My ER Diagram'), OPTIONS);
    expect(downloads).toEqual(['my-er-diagram.png']);
  });
});
