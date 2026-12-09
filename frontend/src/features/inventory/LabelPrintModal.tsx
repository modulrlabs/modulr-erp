import React, { useEffect, useMemo, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import {
  AlertCircle,
  Barcode,
  Info,
  Minus,
  Plus,
  Printer,
  Tag,
  Wand2,
  X,
} from 'lucide-react';
import { generateProductBarcode, markLabelsPrinted } from '../../api/inventory';
import { formatLKR } from '../../lib/money';
import type { Product } from '../../types/erp';

export type LabelLayoutMode = 'STICKER' | 'SHELF_TAG';
export type LabelPaperFormat = 'THERMAL_58' | 'THERMAL_80' | 'A4_SHEET';

interface LabelPrintModalProps {
  isOpen: boolean;
  products: Product[];
  canManageProducts: boolean;
  shopName?: string;
  onClose: () => void;
  onProductsUpdated: () => void;
}

function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  return checkDigit === Number(code[12]);
}

function renderBarcodeSvgElement(
  svg: SVGSVGElement,
  value: string,
  compact: boolean
): void {
  const cleaned = value.trim();
  if (!cleaned) return;
  const format = isValidEan13(cleaned) ? 'EAN13' : 'CODE128';
  const options = {
    format,
    width: compact ? 1.45 : 1.75,
    height: compact ? 30 : 40,
    margin: 8,
    displayValue: true,
    fontSize: compact ? 10 : 12,
    fontOptions: 'bold',
    textMargin: 2,
    background: '#ffffff',
    lineColor: '#000000',
  };
  try {
    JsBarcode(svg, cleaned, options);
  } catch {
    try {
      JsBarcode(svg, cleaned, { ...options, format: 'CODE128' });
    } catch {
      svg.innerHTML = '';
    }
  }
}

function buildBarcodeSvgMarkup(value: string, compact: boolean): string {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  renderBarcodeSvgElement(svg, value, compact);
  svg.setAttribute('style', 'max-width:100%;height:auto;display:block;margin:0 auto;');
  return svg.outerHTML;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

interface BarcodeSvgProps {
  value: string;
  compact?: boolean;
}

const BarcodeSvg: React.FC<BarcodeSvgProps> = ({ value, compact = false }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!svgRef.current || !value.trim()) return;
    renderBarcodeSvgElement(svgRef.current, value, compact);
  }, [value, compact]);

  return (
    <svg
      ref={svgRef}
      className="max-w-full h-auto mx-auto block"
      aria-label={`Barcode ${value}`}
    />
  );
};

export const LabelPrintModal: React.FC<LabelPrintModalProps> = ({
  isOpen,
  products,
  canManageProducts,
  shopName = 'Modulr ERP',
  onClose,
  onProductsUpdated,
}) => {
  const [layoutMode, setLayoutMode] = useState<LabelLayoutMode>('STICKER');
  const [paperFormat, setPaperFormat] = useState<LabelPaperFormat>('THERMAL_80');
  const [quantities, setQuantities] = useState<Record<number, number>>(() =>
    Object.fromEntries(products.map((p) => [p.id, 1]))
  );
  const [productOverrides, setProductOverrides] = useState<Record<number, Product>>({});
  const [generatingId, setGeneratingId] = useState<number | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const localProducts = useMemo(
    () => products.map((p) => productOverrides[p.id] ?? p),
    [products, productOverrides]
  );

  const totalLabelsCount = useMemo(
    () =>
      localProducts.reduce((sum, p) => {
        if (!p.barcode) return sum;
        return sum + Math.max(0, quantities[p.id] ?? 1);
      }, 0),
    [localProducts, quantities]
  );

  const missingBarcodeCount = useMemo(
    () => localProducts.filter((p) => !p.barcode).length,
    [localProducts]
  );

  if (!isOpen) return null;

  const setQty = (productId: number, nextQty: number) => {
    const clamped = Math.max(1, Math.min(200, nextQty));
    setQuantities((prev) => ({ ...prev, [productId]: clamped }));
  };

  const handleGenerateInline = async (product: Product) => {
    setErrorMsg(null);
    try {
      setGeneratingId(product.id);
      const updated = await generateProductBarcode(product.public_id);
      setProductOverrides((prev) => ({ ...prev, [updated.id]: updated }));
      onProductsUpdated();
    } catch {
      setErrorMsg(`Failed to generate barcode for ${product.name}.`);
    } finally {
      setGeneratingId(null);
    }
  };

  const buildPrintDocumentHtml = (expandedItems: Product[]): string => {
    const isShelfTag = layoutMode === 'SHELF_TAG';
    const isA4 = paperFormat === 'A4_SHEET';
    const rollWidth = paperFormat === 'THERMAL_58' ? '54mm' : '74mm';
    const pageRule =
      paperFormat === 'THERMAL_58'
        ? '@page { size: 58mm auto; margin: 2mm; }'
        : paperFormat === 'THERMAL_80'
        ? '@page { size: 80mm auto; margin: 2mm; }'
        : '@page { size: A4 portrait; margin: 8mm; }';

    const renderLabelCard = (item: Product): string => {
      const priceText = escapeHtml(formatLKR(item.selling_price));
      const nameText = escapeHtml(item.name);
      const skuText = escapeHtml(item.barcode || '');
      const categoryText = escapeHtml(item.category_name || shopName);
      const barcodeSvg = buildBarcodeSvgMarkup(item.barcode || '', isShelfTag || isA4);

      if (isShelfTag) {
        return `
          <div class="label-card shelf-tag">
            <div class="shelf-top">
              <div class="prod-name">${nameText}</div>
              <div class="sku-meta">${categoryText} • ${skuText}</div>
            </div>
            <div class="shelf-price">${priceText}</div>
            <div class="barcode-wrap">${barcodeSvg}</div>
          </div>
        `;
      }

      return `
        <div class="label-card sticker-label">
          <div class="prod-name">${nameText}</div>
          <div class="barcode-wrap">${barcodeSvg}</div>
          <div class="sticker-price">${priceText}</div>
        </div>
      `;
    };

    let bodyMarkup: string;
    if (isA4) {
      // Paginate into exact 24-label (3 x 8) A4 sticker sheets
      const pages: Product[][] = [];
      for (let i = 0; i < expandedItems.length; i += 24) {
        pages.push(expandedItems.slice(i, i + 24));
      }
      bodyMarkup = pages
        .map(
          (pageItems, idx) => `
            <div class="a4-page${idx < pages.length - 1 ? ' page-break' : ''}">
              ${pageItems.map(renderLabelCard).join('')}
            </div>
          `
        )
        .join('');
    } else {
      bodyMarkup = `
        <div class="thermal-stream">
          ${expandedItems.map(renderLabelCard).join('')}
        </div>
      `;
    }

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Print Barcode Labels</title>
  <style>
    ${pageRule}
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #000000;
      font-family: Arial, Helvetica, sans-serif;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .thermal-stream {
      width: ${rollWidth};
      margin: 0 auto;
    }
    .thermal-stream .label-card {
      width: 100%;
      border-bottom: 1px dashed #999999;
      padding: 2.5mm 1.5mm;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .thermal-stream .label-card:last-child {
      border-bottom: none;
    }
    .a4-page {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      grid-auto-rows: 33mm;
      gap: 2mm;
      width: 100%;
    }
    .a4-page.page-break {
      page-break-after: always;
      break-after: page;
    }
    .a4-page .label-card {
      border: 0.5pt dashed #cbd5e1;
      padding: 1.5mm 2mm;
      height: 33mm;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .sticker-label {
      text-align: center;
    }
    .sticker-label .prod-name {
      font-size: 9pt;
      font-weight: 700;
      line-height: 1.15;
      max-height: 2.3em;
      overflow: hidden;
    }
    .sticker-label .sticker-price {
      font-size: 11pt;
      font-weight: 800;
      line-height: 1.1;
    }
    .shelf-tag {
      text-align: left;
    }
    .shelf-tag .prod-name {
      font-size: 9.5pt;
      font-weight: 700;
      line-height: 1.15;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .shelf-tag .sku-meta {
      font-size: 7pt;
      color: #334155;
      font-family: monospace;
      margin-top: 0.5mm;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .shelf-tag .shelf-price {
      font-size: 14pt;
      font-weight: 900;
      letter-spacing: -0.02em;
      margin: 0.5mm 0;
    }
    .barcode-wrap {
      text-align: center;
      overflow: hidden;
    }
  </style>
</head>
<body>${bodyMarkup}</body>
</html>`;
  };

  const handlePrint = async () => {
    setErrorMsg(null);
    const printableProducts = localProducts.filter(
      (p) => Boolean(p.barcode) && (quantities[p.id] ?? 1) > 0
    );
    if (printableProducts.length === 0) {
      setErrorMsg('Generate or select at least one product with a valid barcode before printing.');
      return;
    }

    const expanded: Product[] = [];
    for (const p of printableProducts) {
      const count = Math.max(1, quantities[p.id] ?? 1);
      for (let i = 0; i < count; i += 1) {
        expanded.push(p);
      }
    }

    try {
      setIsPrinting(true);
      const html = buildPrintDocumentHtml(expanded);

      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);

      const cleanup = () => {
        if (document.body.contains(iframe)) {
          document.body.removeChild(iframe);
        }
      };

      const doc = iframe.contentWindow?.document;
      if (!doc || !iframe.contentWindow) {
        cleanup();
        setErrorMsg('Unable to initialize browser print frame.');
        return;
      }

      doc.open();
      doc.write(html);
      doc.close();

      iframe.contentWindow.focus();
      iframe.contentWindow.onafterprint = cleanup;
      iframe.contentWindow.print();
      window.setTimeout(cleanup, 2000);

      // Clear needs_label_reprint flag for printed products
      if (canManageProducts) {
        const idsToClear = printableProducts.map((p) => p.id);
        await markLabelsPrinted(idsToClear);
        setProductOverrides((prev) => {
          const next = { ...prev };
          for (const item of printableProducts) {
            next[item.id] = { ...(next[item.id] ?? item), needs_label_reprint: false };
          }
          return next;
        });
        onProductsUpdated();
      }
    } catch {
      setErrorMsg('Printing succeeded or started, but updating reprint flags failed.');
    } finally {
      setIsPrinting(false);
    }
  };

  const previewProduct = localProducts.find((p) => Boolean(p.barcode)) || localProducts[0];

  return (
    <div className="print:hidden fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="label-print-studio-title"
        className="w-full max-w-4xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[92vh] flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Barcode className="h-5 w-5" />
            </div>
            <div>
              <h2 id="label-print-studio-title" className="text-base font-bold text-slate-900">
                Barcode Label &amp; Shelf Price Tag Studio
              </h2>
              <p className="text-xs text-slate-500">
                Configure thermal roll or A4 sticker sheets for {localProducts.length} selected
                product{localProducts.length === 1 ? '' : 's'} ({totalLabelsCount} total label
                {totalLabelsCount === 1 ? '' : 's'})
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close label print modal"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {errorMsg && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-red-700 font-semibold flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Merchant Reality Tip Banner */}
          <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-amber-900 flex items-start gap-2.5">
            <Info className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
            <p className="leading-relaxed font-medium">
              <strong>Tip:</strong> Standard thermal receipt paper fades under heat/moisture over
              time—great for fast-moving items. For long-term shelf tags or clothing, use the{' '}
              <strong>A4 Sticker Sheet</strong> option on a standard printer.
            </p>
          </div>

          {/* Layout & Paper Format Controls */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 p-4 space-y-2.5 bg-slate-50/50">
              <span className="block font-bold uppercase tracking-wider text-slate-600">
                1. Label Layout Mode
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setLayoutMode('STICKER')}
                  className={`min-h-[44px] flex flex-col items-start justify-center rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                    layoutMode === 'STICKER'
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="font-bold flex items-center gap-1.5">
                    <Barcode className="h-3.5 w-3.5" /> Product Sticker
                  </span>
                  <span className="text-[11px] text-slate-500 mt-0.5">
                    Name + SVG Barcode + Price
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setLayoutMode('SHELF_TAG')}
                  className={`min-h-[44px] flex flex-col items-start justify-center rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                    layoutMode === 'SHELF_TAG'
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="font-bold flex items-center gap-1.5">
                    <Tag className="h-3.5 w-3.5" /> Shelf Price Tag
                  </span>
                  <span className="text-[11px] text-slate-500 mt-0.5">
                    Large LKR Price + SKU + Barcode
                  </span>
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 p-4 space-y-2.5 bg-slate-50/50">
              <span className="block font-bold uppercase tracking-wider text-slate-600">
                2. Paper / Printer Format
              </span>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setPaperFormat('THERMAL_58')}
                  className={`min-h-[44px] rounded-xl border px-2.5 py-2 font-bold text-center transition-colors cursor-pointer ${
                    paperFormat === 'THERMAL_58'
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Thermal 58mm
                </button>
                <button
                  type="button"
                  onClick={() => setPaperFormat('THERMAL_80')}
                  className={`min-h-[44px] rounded-xl border px-2.5 py-2 font-bold text-center transition-colors cursor-pointer ${
                    paperFormat === 'THERMAL_80'
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Thermal 80mm
                </button>
                <button
                  type="button"
                  onClick={() => setPaperFormat('A4_SHEET')}
                  className={`min-h-[44px] rounded-xl border px-2.5 py-2 font-bold text-center transition-colors cursor-pointer ${
                    paperFormat === 'A4_SHEET'
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  A4 (3×8 Sheet)
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left: Selected Items & Per-Product Quantity */}
            <div className="lg:col-span-7 rounded-xl border border-slate-200 overflow-hidden">
              <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 font-bold uppercase tracking-wider text-slate-600">
                3. Copies per Product
              </div>
              <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                {localProducts.map((p) => {
                  const qty = quantities[p.id] ?? 1;
                  return (
                    <div
                      key={p.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-4 py-3"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">{p.name}</div>
                        <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-slate-500">
                          <span className="font-semibold text-slate-700">
                            {formatLKR(p.selling_price)}
                          </span>
                          {p.barcode ? (
                            <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded text-slate-700">
                              {p.barcode}
                            </span>
                          ) : (
                            <span className="text-red-600 font-semibold">Missing barcode</span>
                          )}
                          {p.needs_label_reprint && (
                            <span className="rounded-full bg-amber-100 text-amber-800 px-2 py-0.5 text-[10px] font-bold">
                              Price Changed
                            </span>
                          )}
                        </div>
                      </div>

                      {p.barcode ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setQty(p.id, qty - 1)}
                            aria-label={`Decrease copies for ${p.name}`}
                            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <input
                            type="number"
                            min={1}
                            max={200}
                            value={qty}
                            onChange={(e) => setQty(p.id, Number.parseInt(e.target.value || '1', 10))}
                            aria-label={`Copy quantity for ${p.name}`}
                            className="w-16 min-h-[44px] rounded-lg border border-slate-300 text-center font-bold text-sm text-slate-900"
                          />
                          <button
                            type="button"
                            onClick={() => setQty(p.id, qty + 1)}
                            aria-label={`Increase copies for ${p.name}`}
                            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        canManageProducts && (
                          <button
                            type="button"
                            onClick={() => void handleGenerateInline(p)}
                            disabled={generatingId === p.id}
                            className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-indigo-50 border border-indigo-200 px-3 py-2 font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer shrink-0"
                          >
                            <Wand2 className="h-3.5 w-3.5" />
                            <span>
                              {generatingId === p.id ? 'Generating...' : 'Generate EAN-13'}
                            </span>
                          </button>
                        )
                      )}
                    </div>
                  );
                })}
              </div>
              {missingBarcodeCount > 0 && (
                <div className="bg-red-50 px-4 py-2 text-[11px] font-semibold text-red-700 border-t border-red-100">
                  {missingBarcodeCount} item{missingBarcodeCount === 1 ? '' : 's'} without a barcode
                  will be skipped unless generated first.
                </div>
              )}
            </div>

            {/* Right: Live Sticker / Shelf Tag Preview */}
            <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-slate-100/70 p-4 flex flex-col items-center justify-center space-y-3">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Live Print Preview ({paperFormat.replace('_', ' ')})
              </span>

              {previewProduct && previewProduct.barcode ? (
                <div
                  className={`bg-white border border-slate-300 rounded-lg p-3 shadow-xs text-black ${
                    paperFormat === 'THERMAL_58'
                      ? 'w-52'
                      : paperFormat === 'THERMAL_80'
                      ? 'w-68'
                      : 'w-60'
                  }`}
                >
                  {layoutMode === 'SHELF_TAG' ? (
                    <div className="space-y-1 text-left">
                      <p className="text-xs font-bold leading-tight truncate text-black">
                        {previewProduct.name}
                      </p>
                      <p className="text-[10px] font-mono text-slate-600 truncate">
                        {previewProduct.category_name || shopName} • {previewProduct.barcode}
                      </p>
                      <p className="text-xl font-black tracking-tight text-black pt-0.5">
                        {formatLKR(previewProduct.selling_price)}
                      </p>
                      <div className="pt-0.5 overflow-hidden">
                        <BarcodeSvg value={previewProduct.barcode} compact />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1 text-center">
                      <p className="text-xs font-bold leading-tight line-clamp-2 text-black">
                        {previewProduct.name}
                      </p>
                      <div className="overflow-hidden">
                        <BarcodeSvg
                          value={previewProduct.barcode}
                          compact={paperFormat === 'A4_SHEET'}
                        />
                      </div>
                      <p className="text-sm font-extrabold text-black">
                        {formatLKR(previewProduct.selling_price)}
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-slate-300 bg-white px-6 py-8 text-center text-slate-400">
                  Generate a barcode to preview label output.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="border-t border-slate-100 px-5 py-4 bg-slate-50/70 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3 shrink-0">
          <span className="text-xs text-slate-500">
            {canManageProducts
              ? 'Printing automatically clears pending "Price Changed" reprint badges.'
              : 'Ready to send formatted barcode labels to your printer.'}
          </span>
          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={totalLabelsCount === 0 || isPrinting}
              onClick={() => void handlePrint()}
              className="min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              <Printer className="h-4 w-4" />
              <span>
                {isPrinting ? 'Preparing...' : `Print ${totalLabelsCount} Label${totalLabelsCount === 1 ? '' : 's'}`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
