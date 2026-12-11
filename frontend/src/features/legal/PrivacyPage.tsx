/* TODO: legal review — Template Privacy Policy aligned with Sri Lanka Personal Data
 * Protection Act, No. 9 of 2022 (PDPA). Must be reviewed and finalized by a qualified
 * Sri Lankan privacy / corporate lawyer prior to commercial launch. */
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, FileText, Lock, ShieldCheck } from 'lucide-react';
import { getBankDetails } from '../../api/billing';

interface PrivacySection {
  titleEn: string;
  titleSi: string;
  bodyEn: string;
  bodySi: string;
}

// TODO: legal review — Confirm Data Protection Officer (DPO) appointment, statutory
// retention durations, and Data Protection Authority (DPA Sri Lanka) registration details.
function buildPrivacySections(whatsappDisplay?: string | null): PrivacySection[] {
  const supportLabel = whatsappDisplay?.trim()
    ? `WhatsApp Support: ${whatsappDisplay.trim()}`
    : 'Contact Modulrlabs Support via your in-app dashboard';
  return [
  {
    titleEn: '1. Alignment with Sri Lanka Personal Data Protection Act, No. 9 of 2022 (PDPA)',
    titleSi: '1. 2022 අංක 9 දරන ශ්‍රී ලංකා පුද්ගලික දත්ත ආරක්ෂණ පනත (PDPA) සමඟ අනුකූලතාව',
    bodyEn:
      'This Privacy Policy is structured in accordance with the principles of lawfulness, fairness, purpose limitation, data minimization, accuracy, storage limitation, integrity, confidentiality, and accountability set out in the Sri Lanka Personal Data Protection Act, No. 9 of 2022 ("PDPA"). For merchant billing and onboarding details, Modulrlabs acts as Data Controller. For retail customer and supplier information recorded inside a shop tenant, the subscribed Merchant acts as Data Controller and Modulrlabs processes such records strictly as a Data Processor on the Merchant\'s behalf.',
    bodySi:
      'මෙම පෞද්ගලිකත්ව ප්‍රතිපත්තිය 2022 අංක 9 දරන ශ්‍රී ලංකා පුද්ගලික දත්ත ආරක්ෂණ පනතේ (PDPA) නීත්‍යානුකූලභාවය, දත්ත අවම කිරීම, නිරවද්‍යතාවය සහ රහස්‍යභාවය යන මූලධර්ම වලට අනුකූලව සකස් කර ඇත. වෙළඳසැල් ලියාපදිංචි දත්ත සඳහා Modulrlabs දත්ත පාලක (Data Controller) ලෙසත්, වෙළඳසැල් විසින් ඇතුළත් කරන පාරිභෝගික/සැපයුම්කරු දත්ත සඳහා වෙළඳසැල දත්ත පාලක ලෙසත් Modulrlabs දත්ත සැකසුම්කරු (Data Processor) ලෙසත් ක්‍රියා කරයි.',
  },
  {
    titleEn: '2. What Data We Collect & Why (Data Minimization)',
    titleSi: '2. අප රැස්කරන දත්ත සහ අරමුණ (දත්ත අවම කිරීම)',
    bodyEn:
      'We collect only the minimum personal and business data necessary to operate the ERP/POS service securely: (a) Merchant onboarding profile (shop name, address, contact phone, owner name, email, username); (b) Staff account credentials & role permissions (passwords stored exclusively as Argon2 hashes; optional manager return PINs hashed before storage); (c) Operational ERP records entered by your shop (invoices, GRNs, batches, credit balances, operating expenses, and optional customer phone numbers provided for WhatsApp receipt handoff); and (d) Security & diagnostics telemetry (IP address and action metadata inside immutable tenant AuditLogs, POS terminal device UUIDs for offline synchronization integrity, and PII-scrubbed application crash telemetry when monitoring is enabled). We NEVER sell personal data or store payment card PAN/CVV numbers.',
    bodySi:
      'සේවාව ආරක්ෂිතව පවත්වා ගැනීමට අවශ්‍ය අවම දත්ත පමණක් රැස් කෙරේ: (අ) වෙළඳසැලේ නම, ලිපිනය, දුරකථන අංකය, හිමිකරුගේ නම සහ විද්‍යුත් තැපෑල; (ආ) කාර්ය මණ්ඩල පරිශීලක නාම සහ ආරක්ෂිතව Hash කරන ලද මුරපද / PIN අංක; (ඇ) ඔබ ඇතුළත් කරන බිල්පත්, තොග, ණය සහ WhatsApp බිල්පත් සඳහා ලබාදෙන පාරිභෝගික දුරකථන අංක; (ඈ) ආරක්ෂක Audit Log සහ පද්ධති දෝෂ වාර්තා (පුද්ගලික තොරතුරු ඉවත් කර). කිසිදු විටෙක පුද්ගලික දත්ත තෙවන පාර්ශවයකට විකුණන්නේ නැත.',
  },
  {
    titleEn: '3. Data Retention & Automated Backups',
    titleSi: '3. දත්ත රඳවා තබා ගැනීම සහ සුරැකුම් පිටපත් (Retention & Backups)',
    bodyEn:
      'Shop business records are retained while your account remains active (including read-only retention after trial/subscription expiry to prevent accidental data loss). Financial audit logs, stock movements, and fiscal invoices remain immutable for tax/accounting integrity. Automated daily encrypted PostgreSQL backups are stored safely on isolated storage and periodically verified via isolated throwaway restore checks. Upon verified written account termination request by a Shop Owner (subject to Sri Lankan statutory tax/accounting retention obligations), tenant data is permanently purged from active databases within [TODO: legal review — e.g., 30 days] and aged out of rolling backups within [TODO: legal review — e.g., 90 days].',
    bodySi:
      'ඔබේ ගිණුම සක්‍රීයව පවතින තුරු සහ කල් ඉකුත් වූ පසු Read-Only කාලසීමාව තුළ දත්ත සුරැකිව තබා ගැනේ. දෛනික සංකේතනය කළ PostgreSQL පිටපත් (Backups) ආරක්ෂිතව ගබඩා කර පරීක්ෂා කරනු ලැබේ. වෙළඳසැල් හිමිකරුගේ ලිඛිත ඉල්ලීම මත ගිණුම වසා දැමූ පසු නීතිමය රඳවා ගැනීමේ කාලසීමාවන්ට යටත්ව දත්ත සම්පූර්ණයෙන්ම මකා දමනු ලැබේ (TODO: legal review).',
  },
  {
    titleEn: '4. Security Safeguards',
    titleSi: '4. දත්ත ආරක්ෂණ පියවර',
    bodyEn:
      'Technical and organizational safeguards include: strict row-level tenant boundaries on every database table; Argon2id password hashing; short-lived memory-only access tokens paired with HttpOnly rotating refresh cookies and CSRF header checks; brute-force rate limiting and IP/username lockouts; encrypted HTTPS/TLS transport via Caddy; administrative SSH/server ports restricted behind a private Tailscale network with key-only authentication; offline IndexedDB minimization excluding cost prices and auth tokens with automatic purge on logout; and automated PII/header/phone scrubbing on crash telemetry.',
    bodySi:
      'සෑම වෙළඳසැලකම දත්ත වෙන් කර තැබීම, Argon2 මුරපද ආරක්ෂාව, HttpOnly ආරක්ෂිත ටෝකන, Brute-force සීමා කිරීම, HTTPS/TLS සංකේතනය, Tailscale හරහා පමණක් පරිපාලන ප්‍රවේශය, සහ දෝෂ වාර්තා වලින් දුරකථන අංක හා මුරපද ස්වයංක්‍රීයව ඉවත් කිරීම ඇතුළු ආරක්ෂණ ක්‍රමවේද භාවිතා වේ.',
  },
  {
    titleEn: '5. Your Rights Under the Sri Lanka PDPA (No. 9 of 2022)',
    titleSi: '5. 2022 අංක 9 දරන පනත යටතේ ඔබේ අයිතිවාසිකම්',
    bodyEn:
      'Under Part II of the Sri Lanka PDPA, individuals have rights to: (a) request access to their personal data; (b) request rectification/correction of inaccurate records; (c) request erasure where processing is no longer necessary and not required by fiscal law; (d) object to direct marketing or automated decision-making; and (e) withdraw consent where processing relies on consent. Retail end-customers should direct requests regarding shop-collected phone numbers or credit records to the relevant Merchant shop first. Merchants and individuals may escalate unresolved complaints to the Data Protection Authority of Sri Lanka (TODO: legal review — confirm statutory response timeline & DPO details).',
    bodySi:
      'ශ්‍රී ලංකා PDPA පනත යටතේ ඔබේ පුද්ගලික දත්ත වෙත ප්‍රවේශ වීමට, වැරදි දත්ත නිවැරදි කිරීමට, අනවශ්‍ය දත්ත මකා දැමීමට සහ අනුමැතිය ඉල්ලා අස්කර ගැනීමට ඔබට අයිතිය ඇත. පාරිභෝගික බිල්පත්/ණය දත්ත සම්බන්ධ ඉල්ලීම් අදාළ වෙළඳසැල වෙත යොමු කළ යුතු අතර, නොවිසඳුණු ගැටලු ශ්‍රී ලංකා දත්ත ආරක්ෂණ අධිකාරිය (DPA Sri Lanka) වෙත ඉදිරිපත් කළ හැක (TODO: legal review).',
  },
  {
    titleEn: '6. Contact Address & Data Protection Inquiries',
    titleSi: '6. සම්බන්ධ කර ගැනීමේ ලිපිනය සහ දත්ත ආරක්ෂණ විමසීම්',
    bodyEn: `For privacy requests, data exports, or security disclosures, contact Modulrlabs Data Protection Desk: Address: [TODO: legal review — Registered Office Address, Colombo, Sri Lanka] | Email: privacy@modulrlabs.example (TODO: legal review) | ${supportLabel}.`,
    bodySi: `පෞද්ගලිකත්ව විමසීම් හෝ දත්ත ඉවත් කිරීමේ ඉල්ලීම් සඳහා Modulrlabs අමතන්න: ලිපිනය: [TODO: legal review — ලියාපදිංචි කාර්යාල ලිපිනය, කොළඹ] | ${supportLabel}.`,
  },
];
}

export const PrivacyPage: React.FC = () => {
  const [lang, setLang] = useState<'BOTH' | 'EN' | 'SI'>('BOTH');
  const { data: bankStatus } = useQuery({
    queryKey: ['public', 'bank-details'],
    queryFn: getBankDetails,
    staleTime: 60_000,
    retry: 1,
  });
  const sections = buildPrivacySections(bankStatus?.whatsapp_display);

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
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white">
                <Lock className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-base sm:text-lg font-extrabold text-slate-900">
                  Privacy Policy / පෞද්ගලිකත්ව ප්‍රතිපත්තිය
                </h1>
                <p className="text-xs text-slate-500">
                  Aligned with Sri Lanka PDPA, No. 9 of 2022 — Modulrlabs
                </p>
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
        <div
          role="note"
          className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs sm:text-sm text-amber-950 flex items-start gap-3"
        >
          <FileText className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-bold">Draft Template Notice (TODO: legal review)</p>
            <p className="mt-0.5 leading-relaxed">
              This privacy notice template aligns with the Sri Lanka Personal Data Protection Act,
              No. 9 of 2022, and must be reviewed by a qualified Sri Lankan lawyer before public
              launch.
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
            <Link to="/terms" className="text-indigo-600 hover:underline py-2">
              Read Terms of Service / සේවා කොන්දේසි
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
