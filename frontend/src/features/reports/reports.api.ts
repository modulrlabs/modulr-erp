import { apiClient } from '../../api/client';
import type {
  ProfitReport,
  ReportExportType,
  ReturnsByCashierReport,
  SalesSummaryReport,
} from '../../types/erp';

export interface SummaryReportParams {
  date_from: string;
  date_to: string;
}

export interface ProfitReportParams {
  date_from: string;
  date_to: string;
  limit?: number;
}

export interface ExportReportParams {
  date_from: string;
  date_to: string;
  report_type: ReportExportType;
}

export async function getSalesSummaryReport(
  params: SummaryReportParams
): Promise<SalesSummaryReport> {
  const response = await apiClient.get<SalesSummaryReport>('/sales/reports/summary/', {
    params,
  });
  return response.data;
}

export async function getProfitReport(
  params: ProfitReportParams
): Promise<ProfitReport> {
  const response = await apiClient.get<ProfitReport>('/sales/reports/profit/', {
    params,
  });
  return response.data;
}

export async function getReturnsByCashierReport(
  params: SummaryReportParams
): Promise<ReturnsByCashierReport> {
  const response = await apiClient.get<ReturnsByCashierReport>(
    '/sales/reports/returns-by-cashier/',
    { params }
  );
  return response.data;
}

function parseFilenameFromHeader(headerValue: string | undefined, fallback: string): string {
  if (!headerValue) return fallback;
  const match = /filename\*?=(?:UTF-8'')?["']?([^"';\n]+)["']?/i.exec(headerValue);
  return match?.[1]?.trim() || fallback;
}

export async function downloadReportCsv(params: ExportReportParams): Promise<void> {
  const response = await apiClient.get<Blob>('/sales/reports/export/', {
    params,
    responseType: 'blob',
  });

  const fallbackFilename = `modulr_${params.report_type}_${params.date_from}_to_${params.date_to}.csv`;
  const contentDisposition = response.headers['content-disposition'] as string | undefined;
  const filename = parseFilenameFromHeader(contentDisposition, fallbackFilename);

  const blob = new Blob([response.data], { type: 'text/csv;charset=utf-8;' });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(url);
}
