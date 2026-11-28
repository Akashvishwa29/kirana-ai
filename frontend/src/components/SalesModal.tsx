import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../services/api';
import { getLocaleCode } from '../i18n';
import { useAppContext } from '../hooks/useAppContext';
import { NativeDialog } from './NativeDialog';

export function SalesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { lang, logicalDate, triggerRefresh } = useAppContext();
  const [selected, setSelected] = useState('');
  const [month, setMonth] = useState('');
  const [kind, setKind] = useState<'sales' | 'stock'>('sales');
  const [data, setData] = useState<Awaited<ReturnType<typeof api.shopHistory>> | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [closing, setClosing] = useState(false);
  const date = selected || logicalDate;
  const shownMonth = month || date.slice(0, 7);
  const locale = getLocaleCode(lang);
  const copy = {
    en: ['Shop History', 'Sales', 'Stock Received', 'Recorded revenue', 'Recorded purchase amount', 'No activity recorded. Coverage is unverified.', 'Confirmed zero sales.', 'Mark sales complete', 'Loading…', 'Previous month', 'Next month', 'Coverage or prices are incomplete.'],
    hi: ['दुकान का इतिहास', 'बिक्री', 'आया हुआ माल', 'दर्ज राजस्व', 'दर्ज खरीद राशि', 'कोई गतिविधि दर्ज नहीं है। रिकॉर्ड की पुष्टि नहीं है।', 'शून्य बिक्री की पुष्टि है।', 'बिक्री पूरी चिह्नित करें', 'लोड हो रहा है…', 'पिछला महीना', 'अगला महीना', 'रिकॉर्ड या कीमतें अधूरी हैं।'],
    mr: ['दुकानाचा इतिहास', 'विक्री', 'प्राप्त माल', 'नोंदवलेले उत्पन्न', 'नोंदवलेली खरेदी रक्कम', 'कोणतीही नोंद नाही. नोंदींची पडताळणी झालेली नाही.', 'शून्य विक्रीची पुष्टी आहे.', 'विक्री पूर्ण म्हणून चिन्हांकित करा', 'लोड होत आहे…', 'मागील महिना', 'पुढील महिना', 'नोंदी किंवा किमती अपूर्ण आहेत.'],
    gu: ['દુકાનનો ઇતિહાસ', 'વેચાણ', 'મળેલો માલ', 'નોંધાયેલી આવક', 'નોંધાયેલી ખરીદી રકમ', 'કોઈ પ્રવૃત્તિ નોંધાઈ નથી. રેકોર્ડ ચકાસેલા નથી.', 'શૂન્ય વેચાણની પુષ્ટિ છે.', 'વેચાણ પૂર્ણ તરીકે નોંધો', 'લોડ થઈ રહ્યું છે…', 'પાછલો મહિનો', 'આગલો મહિનો', 'રેકોર્ડ અથવા ભાવ અધૂરા છે.'],
  }[lang];
  const value = (amount: number | null | undefined) => amount == null ? '—'
    : new Intl.NumberFormat(locale, { style: 'currency', currency: 'INR' }).format(amount);

  useEffect(() => {
    if (!open || !date) return;
    const controller = new AbortController();
    setData(null);
    setError('');
    api.shopHistory(date, kind, controller.signal).then((result) => {
      if (!controller.signal.aborted) setData(result);
    }).catch((err: Error) => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [open, date, kind, revision]);

  const first = new Date(`${shownMonth}-01T00:00:00Z`);
  const shift = (offset: number) => new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + offset, 1)).toISOString().slice(0, 7);
  const days = shownMonth ? new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate() : 0;
  const complete = data && ['COMPLETE', 'CONFIRMED_ZERO'].includes(data.status);
  const closeSales = async () => {
    setClosing(true);
    setError('');
    try {
      await api.closeSalesDay({ date });
      triggerRefresh();
      setRevision((n) => n + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setClosing(false);
    }
  };

  return (
    <NativeDialog open={open} onClose={onClose} title={copy[0]}>
      {shownMonth && <div className="space-y-4">
        <div className="space-y-2 rounded-xl border border-stone-200 p-3">
          <div className="flex items-center justify-between font-semibold">
            <button className="p-2" type="button" aria-label={copy[9]} onClick={() => setMonth(shift(-1))}><ChevronLeft size={18} /></button>
            {new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first)}
            <button className="p-2 disabled:opacity-30" type="button" aria-label={copy[10]} disabled={shownMonth >= logicalDate.slice(0, 7)}
              onClick={() => setMonth(shift(1))}><ChevronRight size={18} /></button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-sm">
            {Array.from({ length: 7 }, (_, i) => <span key={i} className="text-stone-500">{new Intl.DateTimeFormat(locale, {
              weekday: 'short', timeZone: 'UTC',
            }).format(new Date(Date.UTC(2026, 0, 4 + i)))}</span>)}
            {Array.from({ length: first.getUTCDay() }, (_, i) => <span key={`blank-${i}`} />)}
            {Array.from({ length: days }, (_, i) => {
              const day = `${shownMonth}-${String(i + 1).padStart(2, '0')}`;
              return <button type="button" key={day} aria-label={day} aria-pressed={date === day}
                disabled={day > logicalDate} onClick={() => setSelected(day)}
                className="min-h-9 rounded-lg hover:bg-emerald-50 aria-pressed:bg-emerald-700 aria-pressed:text-white disabled:opacity-30">{i + 1}</button>;
            })}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <strong className="mr-auto">{date}</strong>
          {(['sales', 'stock'] as const).map((tab, i) => <button type="button" key={tab} aria-pressed={kind === tab}
            onClick={() => setKind(tab)} className="rounded-lg border px-3 py-2 text-sm aria-pressed:border-emerald-700 aria-pressed:text-emerald-800">{copy[i + 1]}</button>)}
        </div>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {!data && !error && <p role="status">{copy[8]}</p>}
        {data && <>
          <div className="flex justify-between rounded-lg bg-emerald-50 p-3 font-semibold">
            <span>{copy[kind === 'sales' ? 3 : 4]}</span><span>{value(data.total)}</span>
          </div>
          {!!data.units && <p className="text-sm">{Object.entries(data.units).map(([unit, qty]) => `${qty} ${unit}`).join(' · ')}</p>}
          {!data.items.length && <p className="text-sm">{copy[kind === 'sales' && complete ? 6 : 5]}</p>}
          {data.items.length > 0 && ((kind === 'sales' && !complete) ||
            data.items.some((item) => (kind === 'sales' ? item.revenue : item.line_total) == null)) &&
            <p className="text-sm text-amber-800">{copy[11]}</p>}
          <ul className="divide-y divide-stone-200">
            {data.items.map((item, i) => <li key={i} className="flex justify-between gap-2 py-2 text-sm">
              <div><p className="font-medium">{item.product_name}</p><p className="text-stone-600">
                {item.quantity ?? item.quantity_received} {item.unit} × {value(item.price ?? item.purchase_rate)}
                {[item.supplier_name, item.invoice_number].filter(Boolean).map((part) => ` · ${part}`)}
              </p></div><span>{value(item.revenue ?? item.line_total)}</span>
            </li>)}
          </ul>
          {kind === 'sales' && !complete && <button type="button" disabled={closing} onClick={closeSales}
            className="rounded-lg border px-3 py-2 text-sm font-semibold text-emerald-800">{copy[7]}</button>}
        </>}
      </div>}
    </NativeDialog>
  );
}
