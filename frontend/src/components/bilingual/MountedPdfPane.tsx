import React from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PageSize } from '../../types/paper';
import { BilingualPdfPage } from './BilingualPdfPage';

export interface MountedPdfPaneProps {
  paperId: string;
  flexGrow: number;
  currentVisiblePage: number;
  pageNumbers: number[];
  translatedPdf: PDFDocumentProxy | null;
  translatedPdfScale: number;
  pageSizes: Record<string, PageSize>;
  transPdfScrollRef: React.RefObject<HTMLDivElement | null>;
  transPdfPageElsRef: React.MutableRefObject<Map<number, HTMLDivElement>>;
  onScroll: () => void;
}

export const MountedPdfPane: React.FC<MountedPdfPaneProps> = ({
  paperId,
  flexGrow,
  currentVisiblePage,
  pageNumbers,
  translatedPdf,
  translatedPdfScale,
  pageSizes,
  transPdfScrollRef,
  transPdfPageElsRef,
  onScroll,
}) => (
  <div className="bi-pane bi-pane-pdf" style={{ flexGrow }}>
    <div className="bi-pane-header">
      <span className="bi-pane-lang-tag zh">ZH · 已挂载成品中文 PDF</span>
      <span className="bi-pane-meta">
        P.{currentVisiblePage} / {translatedPdf?.numPages ?? pageNumbers.length}
      </span>
    </div>
    <div
      ref={transPdfScrollRef}
      className="bi-pane-scroll bi-pdf-scroll"
      onScroll={onScroll}
    >
      {translatedPdf && (
        <div className="bi-pdf-pages-stack">
          {pageNumbers.map((pageNum) => (
            <BilingualPdfPage
              key={`bi-trans-${paperId}-${pageNum}`}
              paperId={paperId}
              pdfDoc={translatedPdf}
              pageNum={pageNum}
              scale={translatedPdfScale}
              pageSize={pageSizes[String(pageNum)] ?? { width: 612, height: 792 }}
              paneKind="translated"
              registerPageEl={(p, el) => {
                if (el) transPdfPageElsRef.current.set(p, el);
                else transPdfPageElsRef.current.delete(p);
              }}
            />
          ))}
        </div>
      )}
    </div>
  </div>
);
