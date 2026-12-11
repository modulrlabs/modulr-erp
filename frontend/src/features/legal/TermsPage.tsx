/* TODO: legal review — Template Terms of Service must be reviewed and customized
 * by a qualified Sri Lankan attorney-at-law prior to commercial SaaS launch. */
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, FileText, Scale, ShieldCheck } from 'lucide-react';
import { getBankDetails } from '../../api/billing';

interface LegalSection {
  titleEn: string;
  titleSi: string;
  bodyEn: string;
  bodySi: string;
}

// TODO: legal review — Verify refund eligibility, governing law jurisdiction (Colombo),
// and commercial SLA / liability caps with legal counsel before production rollout.
function buildTermsSections(whatsappDisplay?: string | null): LegalSection[] {
  const supportLabel = whatsappDisplay?.trim()
    ? `WhatsApp Support: ${whatsappDisplay.trim()}`
    : 'Contact Modulrlabs Support via your in-app dashboard';
  return [
  {
    titleEn: '1. Service Description (Modulr ERP / BiznezzERP)',
    titleSi: '1. සේවා විස්තරය (Modulr ERP / BiznezzERP)',
    bodyEn:
      'Modulr ERP (also marketed as BiznezzERP) provides a cloud-hosted and offline-resilient Multi-Tenant Point-of-Sale (POS), Inventory, Batch/Expiry (FEFO), Purchasing, Expense, Cash Register Shift, and Financial Reporting Software-as-a-Service (SaaS) platform operated by Modulrlabs for Sri Lankan retail, pharmacy, hardware, grocery, and wholesale SMEs.',
    bodySi:
      'Modulr ERP (BiznezzERP) යනු ශ්‍රී ලංකාවේ සිල්ලර වෙළඳසැල්, ෆාමසි, හාඩ්වෙයාර් සහ සුළු හා මධ්‍ය පරිමාණ ව්‍යාපාර සඳහා Modulrlabs විසින් සපයනු ලබන Cloud POS, තොග පාලන (Inventory / FEFO), මිලදී ගැනීම්, වියදම්, මුදල් රෙජිස්ටර් මාරු (Shifts) සහ ලාභ වාර්තාකරණ SaaS පද්ධතියකි.',
  },
  {
    titleEn: '2. 14-Day Free Trial, Subscriptions & Refund Terms',
    titleSi: '2. දින 14 නොමිලේ අත්හදා බැලීම, ගෙවීම් සහ මුදල් ආපසු ලබාදීමේ කොන්දේසි',
    bodyEn:
      'Every newly registered shop receives an automatic 14-day full-feature free trial with zero upfront payment. Subscriptions (Starter, Growth, Business Pro, and Pay-As-You-Go add-ons) are billed Monthly or Annually in LKR via bank transfer or authorized payment channels. Promotional offers such as FOUNDER50 (50% off for the first 6 months, capped at 50 shops) revert to standard listed LKR pricing after the promotional term. If a subscription expires without renewal, the shop transitions to non-destructive read-only mode so existing invoices and reports remain viewable while new write transactions are paused. Duplicate accidental payments verified within 7 days are eligible for refund upon written request (TODO: legal review — confirm statutory cooling-off & partial-month refund terms).',
    bodySi:
      'අලුතින් ලියාපදිංචි වන සෑම වෙළඳසැලකටම දින 14 ක සම්පූර්ණ නොමිලේ අත්හදා බැලීමේ කාලයක් ලැබේ. මාසික හෝ වාර්ෂික ගාස්තු (LKR) බැංකු හුවමාරු හෝ අනුමත ගෙවීම් මගින් ගෙවිය යුතුය. FOUNDER50 වැනි ප්‍රවර්ධන වට්ටම් නියමිත මාස 6 ක කාලයෙන් පසු සාමාන්‍ය මිල ගණන් වලට මාරු වේ. දායකත්වය කල් ඉකුත් වුවහොත් දත්ත මැකී නොයන අතර Read-Only (කියවීමට පමණක්) ආකාරයෙන් පවතී. වැරදීමකින් සිදුවන ද්විත්ව ගෙවීම් දින 7 ක් ඇතුළත ලිඛිතව දැනුම් දීමෙන් ආපසු ලබා ගත හැක (TODO: legal review).',
  },
  {
    titleEn: '3. Data Ownership (Your Shop Owns Its Data)',
    titleSi: '3. දත්ත අයිතිය (ඔබේ වෙළඳසැලේ සියලුම දත්ත ඔබට අයත් වේ)',
    bodyEn:
      'The registered shop ("Merchant") retains 100% ownership and all proprietary rights over all business data uploaded to or created inside the Service, including product catalogs, pricing, sales invoices, GRNs, customer & supplier ledgers, and financial reports. Modulrlabs never sells, rents, or exposes one shop\'s data to competing merchants. You may export your catalogs and sales/profit reports at any time during an active or read-only period.',
    bodySi:
      'පද්ධතිය තුළට ඇතුළත් කරන හෝ නිර්මාණය කරන සියලුම භාණ්ඩ ලැයිස්තු, මිල ගණන්, බිල්පත්, පාරිභෝගික සහ සැපයුම්කරු ගිණුම් සහ මූල්‍ය වාර්තා වල 100% අයිතිය ලියාපදිංචි වෙළඳසැල සතු වේ. Modulrlabs කිසිදු විටෙක ඔබේ ව්‍යාපාරික දත්ත තෙවන පාර්ශවයකට විකුණන්නේ හෝ හුවමාරු කරන්නේ නැත.',
  },
  {
    titleEn: '4. Collection, Retention, Backups & Security Measures',
    titleSi: '4. දත්ත රැස්කිරීම, සුරැකුම් පිටපත් (Backups) සහ ආරක්ෂාව',
    bodyEn:
      'We apply multi-tenant shop isolation, Argon2 password hashing, HttpOnly rotating refresh sessions, TLS transport encryption, immutable audit logging, and automated encrypted PostgreSQL backups with periodic isolated restore verification tests. Invoices, stock movements, and ledgers are retained throughout your subscription plus statutory retention periods where applicable; full details are governed by our Privacy Policy under the Sri Lanka Personal Data Protection Act, No. 9 of 2022.',
    bodySi:
      'බහු-වෙළඳසැල් දත්ත වෙන් කිරීම (Tenant Isolation), Argon2 මුරපද ආරක්ෂාව, TLS සංකේතනය, Audit Log සහ ස්වයංක්‍රීය PostgreSQL සුරැකුම් පිටපත් (Backups) මගින් ඔබේ දත්ත ආරක්ෂා කෙරේ. දත්ත රැස්කිරීම සහ රඳවා ගැනීම 2022 අංක 9 දරන ශ්‍රී ලංකා පුද්ගලික දත්ත ආරක්ෂණ පනතට අනුකූල පෞද්ගලිකත්ව ප්‍රතිපත්තිය මගින් පාලනය වේ.',
  },
  {
    titleEn: '5. Offline POS Mode & Merchant Responsibilities',
    titleSi: '5. Offline POS භාවිතය සහ වෙළඳසැල් වගකීම්',
    bodyEn:
      'Offline POS queueing lets bound shop terminals continue billing locally during temporary internet outages and synchronize once reconnected (verified server-side against catalog prices, sequence chains, and 72-hour offline grants). Merchants remain responsible for safeguarding staff credentials, manager approval PINs, authorized POS devices, and resolving flagged sync discrepancies.',
    bodySi:
      'අන්තර්ජාලය විසන්ධි වූ විට පවා ලියාපදිංචි POS උපාංග වලට තාවකාලිකව බිල්පත් නිකුත් කර නැවත සම්බන්ධ වූ පසු Server වෙත යැවිය හැක. කාර්ය මණ්ඩල මුරපද, Manager PIN අංක සහ අනුමත POS උපාංග ආරක්ෂා කර ගැනීම වෙළඳසැල් හිමිකරුගේ වගකීමකි.',
  },
  {
    titleEn: '6. Governing Law & Contact Address',
    titleSi: '6. නීතිමය බලපෑම සහ සම්බන්ධ කර ගැනීමේ ලිපිනය',
    bodyEn: `These Terms are governed by the laws of the Democratic Socialist Republic of Sri Lanka (TODO: legal review — confirm Arbitration/Colombo High Court venue clause). Contact Modulrlabs at: No. [TODO: legal review — Registered Office Address, Colombo, Sri Lanka] | Email: legal@modulrlabs.example (TODO: legal review) | ${supportLabel}.`,
    bodySi: `මෙම කොන්දේසි ශ්‍රී ලංකා ප්‍රජාතාන්ත්‍රික සමාජවාදී ජනරජයේ නීති මගින් පාලනය වේ (TODO: legal review). Modulrlabs සම්බන්ධ කර ගැනීමට: ලිපිනය: [TODO: legal review — ලියාපදිංචි කාර්යාල ලිපිනය, කොළඹ] | ${supportLabel}.`,
  },
];
}

export const TermsPage: React.FC = () => {
  const [lang, setLang] = useState<'BOTH' | 'EN' | 'SI'>('BOTH');
  const { data: bankStatus } = useQuery({
    queryKey: ['public', 'bank-details'],
    queryFn: getBankDetails,
    staleTime: 60_000,
    retry: 1,
  });
  const sections = buildTermsSections(bankStatus?.whatsapp_display);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Home</span>
            </Link>
            <div className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
                <Scale className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-base sm:text-lg font-extrabold text-slate-900">
                  Terms of Service / සේවා කොන්දේසි
                </h1>
                <p className="text-xs text-slate-500">Modulr ERP (BiznezzERP) — Modulrlabs</p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1">
            {(['BOTH', 'EN', 'SI'] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setLang(option)}
                className={`min-h-[38px] rounded-lg px-3 py-1 text-xs font-bold cursor-pointer transition-colors ${
                  lang === option
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {option === 'BOTH' ? 'EN + සිංහල' : option === 'EN' ? 'English' : 'සිංහල'}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {/* Draft legal review warning notice */}
        <div
          role="note"
          className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs sm:text-sm text-amber-950 flex items-start gap-3"
        >
          <FileText className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-bold">Draft Template Notice (TODO: legal review)</p>
            <p className="mt-0.5 leading-relaxed">
              This document is a working legal template for Modulr ERP and must be reviewed and
              finalized by a qualified Sri Lankan lawyer before commercial launch.
            </p>
          </div>
        </div>

        <div className="space-y-4">
          {sections.map((sec) => (
            <section
              key={sec.titleEn}
              className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xs space-y-3"
            >
              {(lang === 'BOTH' || lang === 'EN') && (
                <div className="space-y-1.5">
                  <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
                    {sec.titleEn}
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">{sec.bodyEn}</p>
                </div>
              )}
              {(lang === 'BOTH' || lang === 'SI') && (
                <div
                  className={
                    lang === 'BOTH' ? 'pt-3 border-t border-slate-100 space-y-1.5' : 'space-y-1.5'
                  }
                >
                  <h2 className="text-sm sm:text-base font-bold text-indigo-950">{sec.titleSi}</h2>
                  <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">{sec.bodySi}</p>
                </div>
              )}
            </section>
          ))}
        </div>

        <footer className="rounded-2xl border border-slate-200 bg-white p-5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-slate-600">
            <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
            <span>Last template update: December 2026</span>
          </div>
          <div className="flex flex-wrap items-center gap-3 font-bold">
            <Link to="/privacy" className="text-indigo-600 hover:underline py-2">
              Read Privacy Policy / පෞද්ගලිකත්ව ප්‍රතිපත්තිය
            </Link>
            <Link
              to="/register"
              className="inline-flex min-h-[44px] items-center rounded-xl bg-indigo-600 px-4 py-2 text-white hover:bg-indigo-700"
            >
              Create Store Account
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
};
