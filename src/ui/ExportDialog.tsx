import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { messages } from '../i18n/messages.en';
import type { Orientation, PageSize } from '../export/pageLayout';
import { useDocumentStore } from '../store/documentStore';
import { useUiStore } from '../store/uiStore';
import type { ExportFormat } from '../store/uiStore';

const EXPORT_LABEL: Record<ExportFormat, string> = {
  pdf: messages.pdf.export,
  png: messages.pdf.exportPng,
  svg: messages.pdf.exportSvg,
};

/**
 * Export as a PDF page (SPEC.md §8), or as a PNG or SVG image to paste into a
 * document or slides. The page options only apply to the PDF.
 *
 * PDF export options (SPEC.md §8). The choices are remembered, so a student
 * types their name once and every later export matches.
 *
 * jsPDF, svg2pdf.js and the image code are imported only when Export is pressed, which keeps
 * them out of the bundle everyone downloads when the app opens.
 */
export function ExportDialog(): ReactElement | null {
  const open = useUiStore((state) => state.exportDialogOpen);
  const options = useUiStore((state) => state.pdfOptions);
  const setPdfOptions = useUiStore((state) => state.setPdfOptions);
  const format = useUiStore((state) => state.exportFormat);
  const setFormat = useUiStore((state) => state.setExportFormat);
  const close = useUiStore((state) => state.closeExportDialog);
  const notify = useUiStore((state) => state.notify);
  const [exporting, setExporting] = useState(false);
  const firstFieldRef = useRef<HTMLSelectElement>(null);
  const isPdf = format === 'pdf';

  useEffect(() => {
    if (open) {
      firstFieldRef.current?.focus();
    }
  }, [open]);

  if (!open) {
    return null;
  }

  const onExport = async (): Promise<void> => {
    setExporting(true);
    try {
      const document = useDocumentStore.getState().document;
      if (format === 'pdf') {
        const { exportPdf } = await import('../export/exportPdf');
        await exportPdf(document, options);
      } else {
        const { exportPng, exportSvg } = await import('../export/exportImage');
        const imageOptions = {
          standardNotation: options.standardNotation,
          includeHeader: options.includeHeader,
          studentName: options.studentName,
        };
        if (format === 'png') {
          await exportPng(document, imageOptions);
        } else {
          exportSvg(document, imageOptions);
        }
      }
      close();
    } catch (error) {
      if (format === 'pdf') {
        notify(messages.pdf.failed);
      } else if (error instanceof Error && error.name === 'EmptyDiagramError') {
        notify(messages.pdf.imageEmpty);
      } else {
        notify(messages.pdf.imageFailed);
      }
    } finally {
      setExporting(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };

  return (
    <div className="chen-dialog-backdrop" onKeyDown={onKeyDown}>
      <div
        className="chen-dialog chen-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={messages.pdf.exportAny}
      >
        <h2>{messages.pdf.exportAny}</h2>

        <label className="chen-field">
          <span>{messages.pdf.format}</span>
          <select
            ref={firstFieldRef}
            value={format}
            onChange={(event) => {
              setFormat(event.target.value as ExportFormat);
            }}
          >
            <option value="pdf">{messages.pdf.formatPdf}</option>
            <option value="png">{messages.pdf.formatPng}</option>
            <option value="svg">{messages.pdf.formatSvg}</option>
          </select>
        </label>

        {isPdf && (
          <>
            <label className="chen-field">
              <span>{messages.pdf.pageSize}</span>
              <select
                value={options.pageSize}
                onChange={(event) => {
                  setPdfOptions({ pageSize: event.target.value as PageSize });
                }}
              >
                <option value="a4">{messages.pdf.a4}</option>
                <option value="letter">{messages.pdf.letter}</option>
              </select>
            </label>

            <label className="chen-field">
              <span>{messages.pdf.orientation}</span>
              <select
                value={options.orientation}
                onChange={(event) => {
                  setPdfOptions({ orientation: event.target.value as Orientation });
                }}
              >
                <option value="auto">{messages.pdf.auto}</option>
                <option value="portrait">{messages.pdf.portrait}</option>
                <option value="landscape">{messages.pdf.landscape}</option>
              </select>
            </label>
          </>
        )}

        <label className="chen-check">
          <input
            type="checkbox"
            checked={options.includeHeader}
            onChange={(event) => {
              setPdfOptions({ includeHeader: event.target.checked });
            }}
          />
          {messages.pdf.includeHeader}
        </label>

        <label className="chen-field">
          <span>{messages.pdf.studentName}</span>
          <input
            value={options.studentName}
            placeholder={messages.pdf.studentNamePlaceholder}
            disabled={!options.includeHeader}
            onChange={(event) => {
              setPdfOptions({ studentName: event.target.value });
            }}
          />
        </label>

        <label className="chen-check">
          <input
            type="checkbox"
            checked={options.standardNotation}
            onChange={(event) => {
              setPdfOptions({ standardNotation: event.target.checked });
            }}
          />
          <span>
            {messages.pdf.standardNotation}
            <small>{messages.pdf.standardNotationHint}</small>
          </span>
        </label>

        <div className="chen-dialog-actions">
          <button type="button" onClick={close}>
            {messages.dialog.cancel}
          </button>
          <button
            type="button"
            className="chen-dialog-primary"
            disabled={exporting}
            onClick={() => {
              void onExport();
            }}
          >
            {exporting ? messages.pdf.exporting : EXPORT_LABEL[format]}
          </button>
        </div>
      </div>
    </div>
  );
}
