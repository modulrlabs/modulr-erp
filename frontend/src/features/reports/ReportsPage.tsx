import React, { useMemo, useState } from 'react';
import axios from 'axios';
import Decimal from 'decimal.js';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  Ban,
  BarChart3,
  Calendar,
  CreditCard,
  Download,
  Percent,
  Receipt,
  RefreshCw,
  RotateCcw,
  TrendingUp,
} from 'lucide-react';
import { Can } from '../../components/Can';
import { useAnyPermission } from '../../hooks/usePermission';
import {
  formatLKR,
  formatMoneyFixed,
  formatQuantityFixed,
  parseMoney,
} from '../../lib/money';
import type { DailyProfitPoint, DailySalesPoint } from '../../types/erp';
import {
  downloadReportCsv,
  getProfitReport,
  getReturnsByCashierReport,
  getSalesSummaryReport,
} from './reports.api';

const SUMMARY_REPORT_PERMS = [
  'dashboard.view_owner',
  'dashboard.view_operational',
  'dashboard.view_finance',
];
const PROFIT_REPORT_PERMS = ['dashboard.view_owner', 'dashboard.view_profit'];

type ReportTab = 'summary' | 'profit' | 'returns';
type DatePreset = 'today' | 'last7' | 'month' | 'custom';

function toLocalDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getPresetRange(preset: Exclude<DatePreset, 'custom'>): {
  dateFrom: string;
  dateTo: string;
} {
  const now = new Date();
  const dateTo = toLocalDateStr(now);

  if (preset === 'today') {
    return { dateFrom: dateTo, dateTo };
  }
  if (preset === 'month') {
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    return { dateFrom: toLocalDateStr(first), dateTo };
  }
  const sevenDaysAgo = new Date(now);
  sevenDaysAgo.setDate(now.getDate() - 6);
  return { dateFrom: toLocalDateStr(sevenDaysAgo), dateTo };
}

function computeBarPct(value: Decimal, max: Decimal): string {
  if (max.lte(0) || value.lte(0)) return '0';
  const pct = value.div(max).times(100);
  const clamped = pct.gt(100) ? new Decimal(100) : pct;
  const minVisible = clamped.lt(4) ? new Decimal(4) : clamped;
  return minVisible.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1);
}

const DailySalesChart: React.FC<{ points: DailySalesPoint[] }> = ({ points }) => {
  const [activeDate, setActiveDate] = useState<string | null>(null);

  const maxSales = useMemo(() => {
    return points.reduce(
      (max, pt) => {
        const val = parseMoney(pt.net_sales);
        return val.gt(max) ? val : max;
      },
      new Decimal(0)
    );
  }, [points]);

  if (points.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-slate-400">
        No daily sales data available for the selected range.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto pb-2">
      <div className="min-w-[420px] flex items-end gap-3 h-56 pt-8 px-2 border-b border-slate-200">
        {points.map((pt) => {
          const valDec = parseMoney(pt.net_sales);
          const heightPct = computeBarPct(valDec, maxSales);
          const isHovered = activeDate === pt.date;
          return (
            <div
              key={pt.date}
              className="relative flex-1 flex flex-col items-center h-full justify-end group"
              onMouseEnter={() => setActiveDate(pt.date)}
              onMouseLeave={() => setActiveDate(null)}
              onClick={() => setActiveDate(isHovered ? null : pt.date)}
            >
              {isHovered && (
                <div className="absolute -top-2 z-10 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-lg whitespace-nowrap pointer-events-none">
                  <div>{pt.date}</div>
                  <div className="font-bold text-indigo-300">{formatLKR(pt.net_sales)}</div>
                  <div className="text-[10px] text-slate-300">
                    {pt.invoice_count} invoice{pt.invoice_count === 1 ? '' : 's'}
                  </div>
                </div>
              )}

              <button
                type="button"
                aria-label={`${pt.date}: ${formatLKR(pt.net_sales)}`}
                style={{ height: `${heightPct}%` }}
                className="w-full max-w-[44px] min-h-[4px] rounded-t-lg bg-indigo-600 hover:bg-indigo-500 transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
              <span className="mt-2 text-[10px] font-semibold text-slate-500 whitespace-nowrap">
                {pt.date.slice(5)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const DailyProfitChart: React.FC<{ points: DailyProfitPoint[] }> = ({ points }) => {
  const [activeDate, setActiveDate] = useState<string | null>(null);

  const maxVal = useMemo(() => {
    return points.reduce(
      (max, pt) => {
        const rev = parseMoney(pt.net_revenue);
        const prof = parseMoney(pt.gross_profit);
        let nextMax = rev.gt(max) ? rev : max;
        if (prof.gt(nextMax)) nextMax = prof;
        return nextMax;
      },
      new Decimal(0)
    );
  }, [points]);

  if (points.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-slate-400">
        No daily profit data available for the selected range.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-4 text-xs font-semibold text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded bg-indigo-500" /> Net Revenue
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded bg-emerald-500" /> Gross Profit
        </span>
      </div>

      <div className="overflow-x-auto pb-2">
        <div className="min-w-[460px] flex items-end gap-4 h-56 pt-10 px-2 border-b border-slate-200">
          {points.map((pt) => {
            const revDec = parseMoney(pt.net_revenue);
            const profDec = parseMoney(pt.gross_profit);
            const revHeight = computeBarPct(revDec, maxVal);
            const profHeight = computeBarPct(profDec, maxVal);
            const isHovered = activeDate === pt.date;

            return (
              <div
                key={pt.date}
                className="relative flex-1 flex flex-col items-center h-full justify-end"
                onMouseEnter={() => setActiveDate(pt.date)}
                onMouseLeave={() => setActiveDate(null)}
                onClick={() => setActiveDate(isHovered ? null : pt.date)}
              >
                {isHovered && (
                  <div className="absolute -top-2 z-10 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-lg whitespace-nowrap pointer-events-none">
                    <div>{pt.date}</div>
                    <div className="text-indigo-300">Rev: {formatLKR(pt.net_revenue)}</div>
                    <div className="text-emerald-300">Profit: {formatLKR(pt.gross_profit)}</div>
                    <div className="text-slate-300">Margin: {formatMoneyFixed(pt.margin_pct)}%</div>
                  </div>
                )}

                <div className="w-full h-full flex items-end justify-center gap-1">
                  <div
                    style={{ height: `${revHeight}%` }}
                    className="w-3.5 sm:w-5 min-h-[4px] rounded-t bg-indigo-500 transition-all"
                  />
                  <div
                    style={{ height: `${profHeight}%` }}
                    className={`w-3.5 sm:w-5 min-h-[4px] rounded-t transition-all ${
                      profDec.isNegative() ? 'bg-red-500' : 'bg-emerald-500'
                    }`}
                  />
                </div>
                <span className="mt-2 text-[10px] font-semibold text-slate-500 whitespace-nowrap">
                  {pt.date.slice(5)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export const ReportsPage: React.FC = () => {
  const canViewSummary = useAnyPermission(SUMMARY_REPORT_PERMS);
  const canViewProfit = useAnyPermission(PROFIT_REPORT_PERMS);

  const initialRange = useMemo(() => getPresetRange('last7'), []);
  const [preset, setPreset] = useState<DatePreset>('last7');
  const [dateFrom, setDateFrom] = useState(initialRange.dateFrom);
  const [dateTo, setDateTo] = useState(initialRange.dateTo);
  const [activeTab, setActiveTab] = useState<ReportTab>(() =>
    canViewSummary ? 'summary' : 'profit'
  );
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const isDateRangeValid = Boolean(dateFrom && dateTo && dateFrom <= dateTo);
  const effectiveTab: ReportTab =
    activeTab === 'profit' && !canViewProfit ? 'summary' : activeTab;

  const summaryQuery = useQuery({
    queryKey: ['reports', 'summary', dateFrom, dateTo],
    queryFn: () => getSalesSummaryReport({ date_from: dateFrom, date_to: dateTo }),
    enabled: canViewSummary && effectiveTab === 'summary' && isDateRangeValid,
  });

  const profitQuery = useQuery({
    queryKey: ['reports', 'profit', dateFrom, dateTo, 20],
    queryFn: () => getProfitReport({ date_from: dateFrom, date_to: dateTo, limit: 20 }),
    enabled: canViewProfit && effectiveTab === 'profit' && isDateRangeValid,
  });

  const returnsByCashierQuery = useQuery({
    queryKey: ['reports', 'returns-by-cashier', dateFrom, dateTo],
    queryFn: () => getReturnsByCashierReport({ date_from: dateFrom, date_to: dateTo }),
    enabled: canViewSummary && effectiveTab === 'returns' && isDateRangeValid,
  });

  const handlePresetClick = (nextPreset: Exclude<DatePreset, 'custom'>) => {
    const range = getPresetRange(nextPreset);
    setPreset(nextPreset);
    setDateFrom(range.dateFrom);
    setDateTo(range.dateTo);
  };

  const handleExportCsv = async () => {
    if (!isDateRangeValid || effectiveTab === 'returns') return;
    setExportError(null);
    try {
      setIsExporting(true);
      await downloadReportCsv({
        date_from: dateFrom,
        date_to: dateTo,
        report_type: effectiveTab,
      });
    } catch (err: unknown) {
      if (axios.isAxiosError(err)) {
        setExportError('Failed to export CSV report. Please check your permissions and try again.');
      } else {
        setExportError('An unexpected error occurred while exporting CSV.');
      }
    } finally {
      setIsExporting(false);
    }
  };

  const activeQuery =
    effectiveTab === 'profit'
      ? profitQuery
      : effectiveTab === 'returns'
        ? returnsByCashierQuery
        : summaryQuery;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            Sales &amp; Profit Reports
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Analyze revenue, tax, payment breakdowns, margins, and export CSV reports
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => activeQuery.refetch()}
            disabled={activeQuery.isFetching || !isDateRangeValid}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs sm:text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${activeQuery.isFetching ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={isExporting || !isDateRangeValid || effectiveTab === 'returns'}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
          >
            <Download className="h-4 w-4" />
            <span>
              {isExporting
                ? 'Exporting...'
                : effectiveTab === 'profit'
                ? 'Export Profit CSV'
                : 'Export Summary CSV'}
            </span>
          </button>
        </div>
      </div>

      {/* Top Filter Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'today', label: 'Today' },
              { id: 'last7', label: 'Last 7 Days' },
              { id: 'month', label: 'This Month' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handlePresetClick(item.id)}
              className={`min-h-[44px] inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
                preset === item.id
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <Calendar className="h-3.5 w-3.5" />
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-lg">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              From Date
            </label>
            <input
              type="date"
              aria-label="Date from"
              value={dateFrom}
              onChange={(e) => {
                setPreset('custom');
                setDateFrom(e.target.value);
              }}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-800 focus:border-indigo-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              To Date
            </label>
            <input
              type="date"
              aria-label="Date to"
              value={dateTo}
              onChange={(e) => {
                setPreset('custom');
                setDateTo(e.target.value);
              }}
              className="block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-xs sm:text-sm text-slate-800 focus:border-indigo-600 focus:outline-none"
            />
          </div>
        </div>

        {!isDateRangeValid && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-800 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>&quot;From Date&quot; must be on or before &quot;To Date&quot;.</span>
          </div>
        )}
      </div>

      {/* Export Error */}
      {exportError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs sm:text-sm font-semibold text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{exportError}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <Can anyOf={SUMMARY_REPORT_PERMS}>
          <button
            type="button"
            onClick={() => setActiveTab('summary')}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              effectiveTab === 'summary'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <BarChart3 className="h-4 w-4" />
            <span>Sales Summary</span>
          </button>
        </Can>

        <Can anyOf={PROFIT_REPORT_PERMS}>
          <button
            type="button"
            onClick={() => setActiveTab('profit')}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              effectiveTab === 'profit'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <TrendingUp className="h-4 w-4" />
            <span>Profit &amp; Margin</span>
          </button>
        </Can>

        <Can anyOf={SUMMARY_REPORT_PERMS}>
          <button
            type="button"
            onClick={() => setActiveTab('returns')}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
              effectiveTab === 'returns'
                ? 'bg-amber-600 text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <RotateCcw className="h-4 w-4" />
            <span>Returns by Cashier</span>
          </button>
        </Can>
      </div>

      {/* TAB 1: Sales Summary */}
      {effectiveTab === 'summary' && canViewSummary && (
        <div className="space-y-6">
          {summaryQuery.isLoading && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[1, 2, 3, 4].map((n) => (
                <div
                  key={n}
                  className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white p-4"
                />
              ))}
            </div>
          )}

          {summaryQuery.isError && !summaryQuery.isLoading && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>Failed to load sales summary report.</span>
            </div>
          )}

          {summaryQuery.data && (
            <>
              {/* KPI Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl border border-indigo-200 bg-gradient-to-br from-indigo-50/70 to-white p-4 shadow-sm">
                  <div className="flex items-center justify-between text-indigo-700">
                    <span className="text-[11px] font-bold uppercase tracking-wider">
                      Net Sales
                    </span>
                    <TrendingUp className="h-4 w-4" />
                  </div>
                  <p className="mt-2 text-2xl font-black text-slate-900">
                    {formatLKR(summaryQuery.data.net_sales)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {summaryQuery.data.invoice_count} active invoice
                    {summaryQuery.data.invoice_count === 1 ? '' : 's'}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500">
                    <span className="text-[11px] font-bold uppercase tracking-wider">
                      Gross Sales
                    </span>
                    <Receipt className="h-4 w-4 text-slate-600" />
                  </div>
                  <p className="mt-2 text-2xl font-black text-slate-900">
                    {formatLKR(summaryQuery.data.gross_sales)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Tax: {formatLKR(summaryQuery.data.total_tax)}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500">
                    <span className="text-[11px] font-bold uppercase tracking-wider">
                      Returns &amp; Discounts
                    </span>
                    <RotateCcw className="h-4 w-4 text-amber-600" />
                  </div>
                  <p className="mt-2 text-2xl font-black text-amber-700">
                    {formatLKR(summaryQuery.data.total_returns)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Discounts: {formatLKR(summaryQuery.data.total_discount)}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500">
                    <span className="text-[11px] font-bold uppercase tracking-wider">
                      Voided Invoices
                    </span>
                    <Ban className="h-4 w-4 text-red-600" />
                  </div>
                  <p className="mt-2 text-2xl font-black text-red-600">
                    {summaryQuery.data.voided_count}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Voided Total: {formatLKR(summaryQuery.data.voided_amount)}
                  </p>
                </div>
              </div>

              {/* Payment Method Breakdown */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CreditCard className="h-4 w-4 text-indigo-600" />
                    <h2 className="text-sm font-bold text-slate-900">
                      Payment Method Breakdown
                    </h2>
                  </div>
                  <div className="flex flex-wrap gap-4 text-xs font-semibold text-slate-600">
                    <span>
                      Cash Collected:{' '}
                      <strong className="text-emerald-700">
                        {formatLKR(summaryQuery.data.total_cash_collected)}
                      </strong>
                    </span>
                    <span>
                      Credit Issued:{' '}
                      <strong className="text-amber-700">
                        {formatLKR(summaryQuery.data.total_credit_issued)}
                      </strong>
                    </span>
                  </div>
                </div>

                {summaryQuery.data.payment_breakdown.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No active sales recorded in this date range.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {summaryQuery.data.payment_breakdown.map((row) => (
                      <div
                        key={row.payment_method}
                        className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-slate-800">
                            {row.payment_method}
                          </span>
                          <span className="text-[11px] font-semibold text-slate-500">
                            {row.invoice_count} inv
                          </span>
                        </div>
                        <p className="text-lg font-black text-slate-900">
                          {formatLKR(row.total_amount)}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Paid: {formatLKR(row.amount_paid)} • Credit:{' '}
                          {formatLKR(row.credit_amount)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Daily Sales Trend Chart */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
                <h2 className="text-sm font-bold text-slate-900">Daily Net Sales Trend</h2>
                <DailySalesChart points={summaryQuery.data.daily_trend} />
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: Profit & Margin (Strictly Gated) */}
      {effectiveTab === 'profit' && canViewProfit && (
        <div className="space-y-6">
          {profitQuery.isLoading && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              {[1, 2, 3, 4, 5].map((n) => (
                <div
                  key={n}
                  className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white p-4"
                />
              ))}
            </div>
          )}

          {profitQuery.isError && !profitQuery.isLoading && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>Failed to load profit &amp; margin report.</span>
            </div>
          )}

          {profitQuery.data && (
            <>
              {/* Profit Bridge KPI Cards: Revenue -> COGS -> Gross Profit -> Expenses -> Net Profit */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Total Revenue
                  </span>
                  <p className="mt-2 text-xl font-black text-slate-900">
                    {formatLKR(profitQuery.data.net_revenue)}
                  </p>
                  <p className="mt-1 text-[11px] text-amber-700">
                    Disc: {formatLKR(profitQuery.data.total_discount)}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Cost of Goods (COGS)
                  </span>
                  <p className="mt-2 text-xl font-black text-slate-900">
                    {formatLKR(profitQuery.data.net_cogs)}
                  </p>
                </div>

                <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 shadow-sm">
                  <div className="flex items-center justify-between text-emerald-700">
                    <span className="text-[11px] font-bold uppercase tracking-wider">
                      Gross Profit
                    </span>
                    <TrendingUp className="h-4 w-4" />
                  </div>
                  <p className="mt-2 text-xl font-black text-slate-900">
                    {formatLKR(profitQuery.data.gross_profit)}
                  </p>
                  <p className="mt-1 text-[11px] font-semibold text-emerald-700">
                    Gross Margin: {formatMoneyFixed(profitQuery.data.margin_pct)}%
                  </p>
                </div>

                <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-4 shadow-sm">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-rose-700">
                    Operating Expenses
                  </span>
                  <p className="mt-2 text-xl font-black text-rose-800">
                    - {formatLKR(profitQuery.data.total_expenses ?? '0.00')}
                  </p>
                </div>

                <div
                  className={`rounded-xl border p-4 shadow-sm ${
                    parseMoney(profitQuery.data.net_profit).isNegative()
                      ? 'border-red-200 bg-gradient-to-br from-red-50/80 to-white'
                      : 'border-emerald-300 bg-gradient-to-br from-emerald-50 to-white'
                  }`}
                >
                  <div className="flex items-center justify-between text-emerald-800">
                    <span className="text-[11px] font-bold uppercase tracking-wider">
                      Net Profit
                    </span>
                    <TrendingUp className="h-4 w-4" />
                  </div>
                  <p
                    className={`mt-2 text-2xl font-black ${
                      parseMoney(profitQuery.data.net_profit).isNegative()
                        ? 'text-red-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    {formatLKR(profitQuery.data.net_profit ?? profitQuery.data.gross_profit)}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between text-slate-500">
                    <span className="text-[11px] font-bold uppercase tracking-wider">
                      Net Margin %
                    </span>
                    <Percent className="h-4 w-4 text-emerald-600" />
                  </div>
                  <p className="mt-2 text-2xl font-black text-emerald-700">
                    {formatMoneyFixed(profitQuery.data.net_margin_pct ?? profitQuery.data.margin_pct)}%
                  </p>
                </div>
              </div>

              {/* Daily Profit Trend Chart */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
                <h2 className="text-sm font-bold text-slate-900">
                  Daily Revenue vs. Gross Profit
                </h2>
                <DailyProfitChart points={profitQuery.data.daily_profit} />
              </div>

              {/* Top Products by Profit */}
              <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
                <div className="border-b border-slate-100 bg-slate-50/70 px-4 py-3">
                  <h2 className="text-sm font-bold text-slate-900">Top Products by Profit</h2>
                </div>

                {profitQuery.data.top_products.length === 0 ? (
                  <p className="p-6 text-center text-xs text-slate-400">
                    No product sales recorded in this date range.
                  </p>
                ) : (
                  <>
                    {/* Desktop Table */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left text-xs divide-y divide-slate-100">
                        <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                          <tr>
                            <th className="py-3 pl-4 pr-3">Product</th>
                            <th className="py-3 px-3">SKU / Barcode</th>
                            <th className="py-3 px-3 text-right">Units Sold</th>
                            <th className="py-3 px-3 text-right">Net Revenue</th>
                            <th className="py-3 px-3 text-right">COGS</th>
                            <th className="py-3 px-3 text-right">Gross Profit</th>
                            <th className="py-3 pr-4 pl-3 text-right">Margin %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-medium">
                          {profitQuery.data.top_products.map((item) => (
                            <tr key={item.product_id} className="hover:bg-slate-50/70">
                              <td className="py-3 pl-4 pr-3 font-bold text-slate-900">
                                {item.product_name}
                              </td>
                              <td className="py-3 px-3 font-mono text-slate-500">
                                {item.sku || '—'}
                              </td>
                              <td className="py-3 px-3 text-right text-slate-700">
                                {formatQuantityFixed(item.units_sold)}
                              </td>
                              <td className="py-3 px-3 text-right text-slate-800">
                                {formatLKR(item.net_revenue)}
                              </td>
                              <td className="py-3 px-3 text-right text-slate-600">
                                {formatLKR(item.cogs)}
                              </td>
                              <td className="py-3 px-3 text-right font-bold text-emerald-700">
                                {formatLKR(item.gross_profit)}
                              </td>
                              <td className="py-3 pr-4 pl-3 text-right font-bold text-slate-900">
                                {formatMoneyFixed(item.margin_pct)}%
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Stacked Cards */}
                    <div className="md:hidden divide-y divide-slate-100">
                      {profitQuery.data.top_products.map((item) => (
                        <div key={item.product_id} className="p-4 space-y-2 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-bold text-slate-900">
                                {item.product_name}
                              </p>
                              <p className="font-mono text-[11px] text-slate-500">
                                SKU: {item.sku || '—'} • Qty: {formatQuantityFixed(item.units_sold)}
                              </p>
                            </div>
                            <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                              {formatMoneyFixed(item.margin_pct)}%
                            </span>
                          </div>
                          <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
                            <div>
                              <span className="block text-slate-400">Revenue</span>
                              <span className="font-bold text-slate-800">
                                {formatLKR(item.net_revenue)}
                              </span>
                            </div>
                            <div>
                              <span className="block text-slate-400">COGS</span>
                              <span className="font-semibold text-slate-600">
                                {formatLKR(item.cogs)}
                              </span>
                            </div>
                            <div className="text-right">
                              <span className="block text-slate-400">Profit</span>
                              <span className="font-black text-emerald-700">
                                {formatLKR(item.gross_profit)}
                              </span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 3: Returns by Cashier (Fraud Monitoring) */}
      {effectiveTab === 'returns' && canViewSummary && (
        <div className="space-y-6">
          {returnsByCashierQuery.isLoading && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[1, 2, 3, 4].map((n) => (
                <div
                  key={n}
                  className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white p-4"
                />
              ))}
            </div>
          )}

          {returnsByCashierQuery.isError && !returnsByCashierQuery.isLoading && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:text-sm text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>Failed to load returns by cashier report.</span>
            </div>
          )}

          {returnsByCashierQuery.data && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl border border-amber-200 bg-gradient-to-br from-amber-50/70 to-white p-4 shadow-sm">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
                    Total Returns
                  </span>
                  <p className="mt-2 text-2xl font-black text-slate-900">
                    {returnsByCashierQuery.data.totals.return_count}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {returnsByCashierQuery.data.totals.exchange_count} exchanges
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Total Refunded Value
                  </span>
                  <p className="mt-2 text-2xl font-black text-slate-900">
                    {formatLKR(returnsByCashierQuery.data.totals.total_refund_amount)}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Cash Disbursed
                  </span>
                  <p className="mt-2 text-2xl font-black text-slate-900">
                    {formatLKR(returnsByCashierQuery.data.totals.cash_refunded)}
                  </p>
                </div>

                <div className="rounded-xl border border-red-200 bg-red-50/40 p-4 shadow-sm">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-red-700">
                    Damaged Write-Offs
                  </span>
                  <p className="mt-2 text-2xl font-black text-red-700">
                    {formatLKR(returnsByCashierQuery.data.totals.damaged_value)}
                  </p>
                  <p className="mt-1 text-[11px] text-red-600">
                    {formatQuantityFixed(returnsByCashierQuery.data.totals.damaged_qty)} units written off
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
                <div className="border-b border-slate-100 bg-slate-50/70 px-4 py-3 flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-900">
                    Returns &amp; Refunds Breakdown by Staff Member
                  </h2>
                </div>

                {returnsByCashierQuery.data.by_cashier.length === 0 ? (
                  <p className="p-8 text-center text-xs text-slate-400">
                    No sales returns or exchanges recorded in this date range.
                  </p>
                ) : (
                  <>
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left text-xs divide-y divide-slate-100">
                        <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                          <tr>
                            <th className="py-3 pl-4 pr-3">Staff Member</th>
                            <th className="py-3 px-3 text-right">Returns</th>
                            <th className="py-3 px-3 text-right">Exchanges</th>
                            <th className="py-3 px-3 text-right">Total Refunded</th>
                            <th className="py-3 px-3 text-right">Cash Out</th>
                            <th className="py-3 px-3 text-right">Damaged Write-off</th>
                            <th className="py-3 pr-4 pl-3">Approving Manager(s)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-medium">
                          {returnsByCashierQuery.data.by_cashier.map((row) => (
                            <tr key={row.cashier_id} className="hover:bg-slate-50/70">
                              <td className="py-3 pl-4 pr-3">
                                <p className="font-bold text-slate-900">{row.cashier_name}</p>
                                <p className="text-[11px] text-slate-500">
                                  @{row.cashier_username} • {row.cashier_role}
                                </p>
                              </td>
                              <td className="py-3 px-3 text-right font-bold text-slate-800">
                                {row.return_count}
                              </td>
                              <td className="py-3 px-3 text-right text-slate-600">
                                {row.exchange_count}
                              </td>
                              <td className="py-3 px-3 text-right font-bold text-slate-900">
                                {formatLKR(row.total_refund_amount)}
                              </td>
                              <td className="py-3 px-3 text-right text-slate-700">
                                {formatLKR(row.cash_refunded)}
                              </td>
                              <td className="py-3 px-3 text-right">
                                {parseMoney(row.damaged_value).gt(0) ? (
                                  <span className="font-bold text-red-700">
                                    {formatLKR(row.damaged_value)} ({formatQuantityFixed(row.damaged_qty)})
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Rs. 0.00</span>
                                )}
                              </td>
                              <td className="py-3 pr-4 pl-3">
                                {row.approving_managers.length > 0 ? (
                                  <div className="flex flex-wrap gap-1">
                                    {row.approving_managers.map((mgr) => (
                                      <span
                                        key={mgr}
                                        className="rounded-full bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-bold text-indigo-700"
                                      >
                                        {mgr}
                                      </span>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="md:hidden divide-y divide-slate-100">
                      {returnsByCashierQuery.data.by_cashier.map((row) => (
                        <div key={row.cashier_id} className="p-4 space-y-2 text-xs">
                          <div className="flex items-start justify-between">
                            <div>
                              <p className="text-sm font-bold text-slate-900">
                                {row.cashier_name}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                @{row.cashier_username} • {row.return_count} returns
                              </p>
                            </div>
                            <span className="font-black text-slate-900">
                              {formatLKR(row.total_refund_amount)}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-2 text-[11px]">
                            <div>
                              <span className="block text-slate-400">Cash Disbursed</span>
                              <span className="font-bold text-slate-800">
                                {formatLKR(row.cash_refunded)}
                              </span>
                            </div>
                            <div>
                              <span className="block text-slate-400">Damaged Write-Off</span>
                              <span
                                className={`font-bold ${
                                  parseMoney(row.damaged_value).gt(0)
                                    ? 'text-red-700'
                                    : 'text-slate-600'
                                }`}
                              >
                                {formatLKR(row.damaged_value)}
                              </span>
                            </div>
                          </div>
                          {row.approving_managers.length > 0 && (
                            <p className="text-[11px] text-slate-500">
                              Approved by:{' '}
                              <span className="font-semibold text-indigo-700">
                                {row.approving_managers.join(', ')}
                              </span>
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
