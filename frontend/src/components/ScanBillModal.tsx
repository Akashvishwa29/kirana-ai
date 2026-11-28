import { useEffect, useState } from 'react';
import { Camera, CheckCircle2, Pencil, Plus, RotateCw, Trash2, Upload } from 'lucide-react';
import { api, ApiError } from '../services/api';
import { useAppContext } from '../hooks/useAppContext';
import { getLocalizedProductLabel } from '../i18n';
import { CommandResponse, ExtractedItem, ProductItem } from '../types';
import { NativeDialog } from './NativeDialog';

export function ScanBillModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { lang, t, mode, triggerRefresh, speak, announce } = useAppContext();
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [cmdResult, setCmdResult] = useState<CommandResponse | null>(null);
  const [items, setItems] = useState<ExtractedItem[]>([]);
  const [supplier, setSupplier] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [docDate, setDocDate] = useState('');
  const [docTotal, setDocTotal] = useState('');
  const [tax, setTax] = useState('');
  const [discount, setDiscount] = useState('');
  const [editHeader, setEditHeader] = useState(false);
  const [editRow, setEditRow] = useState<number | null>(null);
  const extra = {
    en: ['Edit', 'Add New Product', 'Product name with pack size', 'Selling price', 'Tax', 'Discount'],
    hi: ['बदलें', 'नया सामान जोड़ें', 'पैक आकार सहित नाम', 'बिक्री मूल्य', 'कर', 'छूट'],
    mr: ['बदला', 'नवीन वस्तू जोडा', 'पॅक आकारासह नाव', 'विक्री किंमत', 'कर', 'सवलत'],
    gu: ['બદલો', 'નવી વસ્તુ ઉમેરો', 'પેકના કદ સાથે નામ', 'વેચાણ ભાવ', 'કર', 'છૂટ'],
  }[lang];
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    api.products().then((r) => setProducts(r.products || [])).catch(() => {});
  }, [open, mode]);

  const resetForm = () => {
    setImageFile(null);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setRotationDeg(0);
    setCmdResult(null);
    setItems([]);
    setSupplier('');
    setInvoiceNo('');
    setDocDate('');
    setDocTotal('');
    setTax('');
    setDiscount('');
    setEditHeader(false);
    setEditRow(null);
    setDuplicateWarning(null);
    setConfirmDuplicate(false);
    setError(null);
    setSuccessMsg(null);
  };

  const handleSelectFile = (file: File) => {
    setError(null);
    setSuccessMsg(null);
    setImageFile(file);
    setRotationDeg(0);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
  };

  const getRotatedBlob = async (): Promise<Blob> => {
    if (!imageFile) throw new Error('No image');
    if (rotationDeg % 360 === 0 && imageFile.size <= 450_000) return imageFile;
    const img = new Image();
    img.src = previewUrl!;
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error('Image load error'));
    });
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 2000 / Math.max(img.width, img.height));
    const swap = rotationDeg % 180 !== 0;
    canvas.width = Math.round(scale * (swap ? img.height : img.width));
    canvas.height = Math.round(scale * (swap ? img.width : img.height));
    const ctx = canvas.getContext('2d')!;
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotationDeg * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.drawImage(img, -img.width / 2, -img.height / 2);
    return await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/jpeg', 0.86));
  };

  const handleScan = async () => {
    if (!imageFile) return;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const blob = await getRotatedBlob();
      const form = new FormData();
      form.append('image', blob, imageFile.name || 'bill.jpg');
      form.append('selected_mode', 'ADD_STOCK');
      const res: CommandResponse = await api.extractImage(form);
      setCmdResult(res);
      setItems(res.extraction.items || []);
      setSupplier(res.extraction.supplier || '');
      setInvoiceNo(res.extraction.invoice_number || '');
      setDocDate(res.extraction.document_date || '');
      setTax(String(res.extraction.document_tax ?? ''));
      setDiscount(String(res.extraction.document_discount ?? ''));
      setEditHeader(false);
      setEditRow(null);
      setDocTotal(res.extraction.document_total == null ? '' : String(res.extraction.document_total));
      setIdempotencyKey(`bill_${crypto.randomUUID()}`);
      setDuplicateWarning(null);
      setConfirmDuplicate(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to scan bill image.');
    } finally {
      setBusy(false);
    }
  };

  const startManualFallback = () => {
    setEditHeader(true);
    setEditRow(0);
    setError(null);
    setSuccessMsg(null);
    const first = products[0];
    setIdempotencyKey(`manual_bill_${crypto.randomUUID()}`);
    setCmdResult({
      ok: true,
      mode,
      channel: 'website',
      message_id: 'manual',
      extraction: {
        source: 'manual',
        parser_mode: 'LOCAL_DETERMINISTIC',
        transcript: 'Manual bill entry',
        language: lang,
        intent: 'PURCHASE',
        supplier: null,
        invoice_number: null,
        document_date: null,
        document_total: null,
        items: [],
        needs_review: false,
        clarification: null,
      },
      preview_token: null,
      preview_expires_at: null,
      document_hash: null,
      query_answer: null,
      ai_warning: null,
    });
    setItems(
      first
        ? [
            {
              original_name: first.name,
              normalized_name: first.name,
              product_id: first.id,
              qty: 1,
              unit: first.base_unit === 'g' ? 'kg' : first.base_unit === 'ml' ? 'L' : 'pcs',
              base_qty: null,
              base_unit: first.base_unit,
              rate: null,
              amount: null,
              needs_review: false,
              issue: null,
            },
          ]
        : []
    );
  };

  const addRow = () => {
    setEditRow(items.length);
    const first = products[0];
    setItems((prev) => [
      ...prev,
      {
        original_name: first?.name || '',
        normalized_name: first?.name || null,
        product_id: first?.id || null,
        qty: 1,
        unit: first ? (first.base_unit === 'g' ? 'kg' : first.base_unit === 'ml' ? 'L' : 'pcs') : 'kg',
        base_qty: null,
        base_unit: first?.base_unit || 'g',
        rate: null,
        amount: null,
        needs_review: false,
        issue: null,
      },
    ]);
  };

  const countUnit = /^(packs?|packets?|pkts?|bags?|bottles?|pouches?|pieces?|pcs?|units?|nos?|पैक|पैकेट|बोतल|पीस|पॅकेट|પેકેટ)$/i;
  const statusLabels = {
    en: ['Existing Product', 'New Product', 'Needs review'],
    hi: ['मौजूदा सामान', 'नया सामान', 'जाँच ज़रूरी'],
    mr: ['विद्यमान वस्तू', 'नवीन वस्तू', 'पडताळणी आवश्यक'],
    gu: ['હાલની વસ્તુ', 'નવી વસ્તુ', 'ચકાસણી જરૂરી'],
  }[lang];
  const rowErrors = items.map((item) => {
    const fields: Array<{ field: string; label: string }> = [];
    if (item.new_product) {
      if (item.new_product.name.trim().length < 2 || item.new_product.name.trim().length > 160) {
        fields.push({ field: 'new_product.name', label: extra[2] });
      }
      const price = item.new_product.selling_price;
      if (price == null || !Number.isFinite(price) || price < 0 || price > 1_000_000) {
        fields.push({ field: 'new_product.selling_price', label: extra[3] });
      }
      if (item.rate == null && item.amount == null) fields.push({ field: 'rate', label: t('billRate') });
    } else if (!item.product_id) {
      fields.push({ field: 'product_id', label: item.issue || t('selectProduct') });
    }
    const name = item.new_product?.name ?? item.normalized_name ?? '';
    const unit = item.unit?.trim() ?? '';
    if (!unit || (mode === 'LIVE' && !countUnit.test(unit) &&
      !(/^(box(?:es)?|cartons?)$/i.test(unit) && /\b(box|carton)\b/i.test(name)))) {
      fields.push({ field: 'unit', label: t('unitLabel') });
    }
    if (item.qty == null || !Number.isFinite(item.qty) || item.qty <= 0 ||
      (mode === 'LIVE' && (!Number.isSafeInteger(item.qty) || item.qty > 2147483647))) {
      fields.push({ field: 'qty', label: t('quantityLabel') });
    }
    if (item.rate != null && (!Number.isFinite(item.rate) || item.rate < 0)) fields.push({ field: 'rate', label: t('billRate') });
    if (item.amount != null && (!Number.isFinite(item.amount) || item.amount < 0 ||
      (item.qty != null && item.rate != null && Math.abs(Math.round(item.qty * item.rate * 100) - Math.round(item.amount * 100)) > 1))) {
      fields.push({ field: 'amount', label: t('billLineTotal') });
    }
    return fields;
  });

  const updateRow = (idx: number, patch: Partial<ExtractedItem>) => {
    setError(null);
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx) return it;
        const next = { ...it, ...patch };
        if (patch.product_id !== undefined) {
          const prod = products.find((p) => p.id === patch.product_id);
          if (prod) {
            next.normalized_name = prod.name;
            next.base_unit = prod.base_unit;
            next.unit = prod.base_unit === 'pcs' && countUnit.test(it.unit?.trim() ?? '') ? 'pack' : it.unit;
            next.needs_review = false;
            next.issue = null;
          }
        }
        return next;
      })
    );
  };

  const handleConfirmCommit = async () => {
    if (!cmdResult) return;
    setBusy(true);
    setError(null);
    setDuplicateWarning(null);
    try {
      const valid = items.map((it) => ({
        product_id: it.new_product ? undefined : it.product_id,
        new_product: it.new_product,
        bill_product_name: cmdResult.extraction.source === 'photo' ? it.original_name.slice(0, 500) : undefined,
        qty: Number(it.qty),
        unit: it.unit?.trim() ?? '',
        rate: it.rate ?? null,
        amount: it.amount ?? null,
      }));
      const invalid = rowErrors.findIndex((fields) => fields.length);
      if (!valid.length || invalid >= 0) {
        if (invalid >= 0) setEditRow(invalid);
        return;
      }

      await api.commitTransaction({
        mode,
        shop_id: 1,
        transaction_type: 'PURCHASE',
        source: cmdResult.extraction.source === 'photo' ? 'photo' : 'manual',
        channel: 'website',
        idempotency_key: idempotencyKey || `bill_${crypto.randomUUID()}`,
        preview_token: cmdResult.preview_token || undefined,
        supplier: supplier || null,
        invoice_number: invoiceNo || null,
        document_hash: cmdResult.document_hash || null,
        document_date: docDate || null,
        document_total: docTotal ? Number(docTotal) : null,
        document_tax: tax ? Number(tax) : null,
        document_discount: discount ? Number(discount) : null,
        original_input: cmdResult.extraction.transcript,
        confirm_duplicate: confirmDuplicate,
        items: valid,
      });

      const msg = t('scanSuccess');
      setSuccessMsg(msg);
      announce(msg);
      speak(msg, lang);
      triggerRefresh();
      setCmdResult(null);
      setItems([]);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'POSSIBLE_DUPLICATE') {
        setDuplicateWarning(err.message);
      } else {
        const details = err instanceof ApiError && Array.isArray(err.details)
          ? (err.details as Array<{ index?: number; message: string }>) : [];
        const first = details[0];
        if (first?.index != null) setEditRow(first.index);
        setError(first ? `${first.index == null ? '' : `#${first.index + 1} · `}${first.message}`
          : err instanceof Error ? err.message : 'Failed to update stock');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <NativeDialog
      open={open}
      onClose={() => {
        resetForm();
        onClose();
      }}
      title={t('scanBillTitle')}
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-4">
        <p className="text-xs text-[#64748B] bg-[#F5F7F2] rounded-xl p-3 border border-stone-200">
          {t('scanPrivacy')}
        </p>

        {successMsg && (
          <div role="status" className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-center justify-between gap-2 text-sm font-semibold text-[#14532D]">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-[#15803D]" />
              <span>{successMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                resetForm();
                onClose();
              }}
              className="px-3 py-1.5 rounded-lg bg-[#15803D] text-white text-xs"
            >
              {t('backHome')}
            </button>
          </div>
        )}

        {error && (
          <div role="alert" className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-[#DC2626]">
            {error}
          </div>
        )}

        {/* Upload / Camera Controls */}
        {!cmdResult && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex items-center justify-center gap-2 px-4 py-4 rounded-2xl bg-[#15803D] text-white font-semibold text-sm cursor-pointer hover:bg-[#14532D] min-h-[56px]">
                <Camera className="w-5 h-5" />
                <span>{t('scanOpenCamera')}</span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="sr-only"
                  onChange={(e) => e.target.files?.[0] && handleSelectFile(e.target.files[0])}
                />
              </label>
              <label className="flex items-center justify-center gap-2 px-4 py-4 rounded-2xl bg-white border border-stone-300 font-semibold text-sm cursor-pointer hover:bg-stone-50 min-h-[56px]">
                <Upload className="w-5 h-5 text-[#15803D]" />
                <span>{t('scanUploadImage')}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  onChange={(e) => e.target.files?.[0] && handleSelectFile(e.target.files[0])}
                />
              </label>
            </div>

            {previewUrl && (
              <div className="bg-stone-50 rounded-2xl border border-stone-200 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#64748B]">{rotationDeg}°</span>
                  <button
                    type="button"
                    onClick={() => setRotationDeg((d) => (d + 90) % 360)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-stone-300 text-xs font-semibold min-h-[36px]"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    <span>{t('scanRotate')}</span>
                  </button>
                </div>
                <div className="max-h-64 overflow-hidden flex justify-center bg-white rounded-xl p-2 border border-stone-200">
                  <img
                    src={previewUrl}
                    alt="Supplier bill preview"
                    className="max-h-56 object-contain"
                    style={{ transform: `rotate(${rotationDeg}deg)` }}
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleScan}
                  className="w-full py-3 rounded-xl bg-[#15803D] text-white font-semibold text-sm hover:bg-[#14532D] min-h-[48px]"
                >
                  {busy ? t('processing') : t('scanWithAi')}
                </button>
              </div>
            )}

            <div className="text-center pt-1">
              <button
                type="button"
                onClick={startManualFallback}
                className="text-xs font-semibold text-[#15803D] hover:underline py-2"
              >
                Or enter bill items manually →
              </button>
            </div>
          </div>
        )}

        {/* Editable Extraction Review */}
        {cmdResult && (
          <div className="space-y-4">
            {duplicateWarning && (
              <div role="alert" className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-xs sm:text-sm space-y-2">
                <div>{duplicateWarning}</div>
                <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmDuplicate}
                    onChange={(e) => setConfirmDuplicate(e.target.checked)}
                    className="accent-[#D97706] w-4 h-4"
                  />
                  <span>{t('duplicateConfirmCheck')}</span>
                </label>
              </div>
            )}

            <div className="flex items-start justify-between gap-2 rounded-xl bg-stone-50 p-3 text-sm">
              <div><strong>{supplier || '—'}</strong><p>{[invoiceNo, docDate].filter(Boolean).join(' · ') || '—'}</p></div>
              <button type="button" className="p-2" aria-label={extra[0]} aria-expanded={editHeader} onClick={() => setEditHeader(!editHeader)}><Pencil size={16} /></button>
            </div>
            {editHeader && <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                aria-label={t('supplierName')}
                value={supplier}
                onChange={(e) => { setSupplier(e.target.value); setError(null); }}
                placeholder={t('supplierName')}
                className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]"
              />
              <input
                aria-label={t('invoiceNumber')}
                value={invoiceNo}
                onChange={(e) => { setInvoiceNo(e.target.value); setError(null); }}
                placeholder={t('invoiceNumber')}
                className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]"
              />
              <input
                type="date"
                aria-label={t('billDate')}
                value={docDate}
                onChange={(e) => { setDocDate(e.target.value); setError(null); }}
                placeholder="YYYY-MM-DD"
                className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]"
              />
              <input type="number" min="0" step="0.01" aria-label={t('billTotal')} placeholder={t('billTotal')}
                value={docTotal} onChange={(event) => { setDocTotal(event.target.value); setError(null); }}
                className="rounded-xl border border-stone-300 px-3 py-2 text-sm min-h-[42px]" />

              {[{ label: extra[4], value: tax, set: setTax }, { label: extra[5], value: discount, set: setDiscount }].map((field) =>
                <input key={field.label} type="number" step="0.01" min="0" aria-label={field.label} placeholder={field.label}
                  value={field.value} onChange={(event) => { field.set(event.target.value); setError(null); }} className="rounded-xl border px-3 py-2 text-sm" />)}
            </div>}

            <div className="space-y-2">
              {items.map((it, idx) => (
                <div
                  key={idx}
                  className={`grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-3 rounded-xl border ${
                    rowErrors[idx].length ? 'border-amber-300 bg-amber-50/50' : 'border-stone-200'
                  }`}
                >
                  <div className="flex items-center gap-2 sm:col-span-12">
                    <div className="mr-auto min-w-0 text-sm">
                      <strong>{it.new_product?.name || it.normalized_name || it.original_name || t('selectProduct')}</strong>
                      <p className="text-xs text-stone-600">{statusLabels[it.new_product ? 1 : it.product_id ? 0 : 2]}</p>
                      <p className="text-stone-600">{it.qty ?? '—'} {it.unit} × {it.rate == null ? '—' : `₹${it.rate}`}</p>
                    </div>
                    <span className="text-sm">{it.amount == null && (it.rate == null || it.qty == null) ? '—' :
                      `₹${(it.amount ?? it.rate! * it.qty!).toFixed(2)}`}</span>
                    <button type="button" className="p-2" aria-label={extra[0]} aria-expanded={editRow === idx} onClick={() => setEditRow(editRow === idx ? null : idx)}><Pencil size={15} /></button>
                    <button type="button" className="p-2 text-red-700" aria-label={t('removeBillItem')}
                      onClick={() => {
                        setItems((prev) => prev.filter((_, i) => i !== idx));
                        setEditRow(null); setError(null); setDuplicateWarning(null); setDocTotal(''); setTax(''); setDiscount('');
                      }}><Trash2 size={15} /></button>
                  </div>
                  {rowErrors[idx].length > 0 && <p className="text-xs text-amber-900 sm:col-span-12">
                    {rowErrors[idx].map((entry) => entry.label).join(' · ')}
                  </p>}
                  {it.new_product && <label className="text-xs sm:col-span-6">
                    {extra[3]}
                    <input aria-label={`${extra[3]} · ${it.new_product.name}`} type="number" min="0" step="0.01"
                      aria-invalid={rowErrors[idx].some((field) => field.field === 'new_product.selling_price')}
                      className="mt-1 block min-h-[42px] w-full rounded-lg border px-2 py-1"
                      value={it.new_product.selling_price ?? ''} onChange={(event) => updateRow(idx, { new_product: {
                        ...it.new_product!, selling_price: event.target.value === '' ? null : Number(event.target.value),
                      } })} />
                  </label>}
                  {editRow === idx && <>
                  {!it.new_product && <div className="sm:col-span-6">
                    <select
                      aria-label={t('selectProduct')}
                      value={it.product_id ?? ''}
                      onChange={(e) => updateRow(idx, { product_id: e.target.value ? Number(e.target.value) : null, new_product: undefined })}
                      className="w-full rounded-lg border border-stone-300 px-2.5 py-2 text-sm bg-white min-h-[42px]"
                    >
                      <option value="">{t('selectProduct')}</option>
                      {products.filter((p) => !it.ambiguous_candidates?.length || it.ambiguous_candidates.some((c) => c.id === p.id)).map((p) => (
                        <option key={p.id} value={p.id}>
                          {getLocalizedProductLabel(p, lang)} ({p.name})
                        </option>
                      ))}
                    </select>
                    {mode === 'LIVE' && !it.product_id && !it.ambiguous_candidates?.length && <button type="button"
                      className="mt-2 text-xs font-semibold text-emerald-800" onClick={() => updateRow(idx, {
                        new_product: { name: it.original_name, selling_price: null },
                      })}>{extra[1]}</button>}
                  </div>}
                  <div className="sm:col-span-3">
                    <input
                      type="number"
                      step="any"
                      min="0.001"
                      aria-label={t('quantityLabel')}
                      value={it.qty ?? ''}
                      onChange={(e) => updateRow(idx, { qty: e.target.value ? Number(e.target.value) : null, ...(it.rate != null && { amount: null }) })}
                      className="w-full rounded-lg border border-stone-300 px-2.5 py-2 text-sm min-h-[42px]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="text"
                      aria-label={t('unitLabel')}
                      value={it.unit ?? ''}
                      onChange={(e) => updateRow(idx, { unit: e.target.value })}
                      className="w-full rounded-lg border border-stone-300 px-2.5 py-2 text-sm min-h-[42px]"
                    />
                  </div>
                  <label className="sm:col-span-6 text-xs">
                    {t('billRate')}
                    <input type="number" min="0" step="0.01" value={it.rate ?? ''}
                      onChange={(event) => updateRow(idx, { rate: event.target.value === '' ? null : Number(event.target.value), amount: null })}
                      className="mt-1 block min-h-[42px] w-full rounded-lg border border-stone-300 px-2.5 py-2 text-sm" />
                  </label>
                  <label className="sm:col-span-6 text-xs">
                    {t('billLineTotal')}
                    <input type="number" min="0" step="0.01" value={it.amount ?? ''}
                      onChange={(event) => updateRow(idx, { amount: event.target.value === '' ? null : Number(event.target.value) })}
                      className="mt-1 block min-h-[42px] w-full rounded-lg border border-stone-300 px-2.5 py-2 text-sm" />
                  </label>

                  {it.new_product && <div className="sm:col-span-12 flex flex-wrap gap-2">
                    <input aria-label={extra[2]} value={it.new_product.name} placeholder={extra[2]} className="rounded-lg border px-2 py-1"
                      onChange={(event) => updateRow(idx, { new_product: { ...it.new_product!, name: event.target.value } })} />
                  </div>}
                  </>}
                </div>
              ))}
              <button
                type="button"
                onClick={addRow}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803D] py-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('addBillItem')}</span>
              </button>
            </div>

            <div className="flex justify-between rounded-xl bg-emerald-50 p-3 text-sm font-semibold">
              <span>{t('billTotal')}</span><span>{docTotal ? `₹${docTotal}` : items.length && items.every(
                (item) => item.amount != null || (item.rate != null && item.qty != null),
              ) ? `₹${(items.reduce((sum, item) => sum + (item.amount ?? item.rate! * item.qty!), 0) + Number(tax) - Number(discount)).toFixed(2)}` : '—'}</span>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetForm}
                className="px-4 py-2.5 rounded-xl border border-stone-300 text-sm font-semibold min-h-[44px]"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={busy || items.length === 0}
                onClick={handleConfirmCommit}
                className="px-5 py-2.5 rounded-xl bg-[#15803D] text-white text-sm font-semibold hover:bg-[#14532D] min-h-[44px]"
              >
                {busy ? t('loading') : t('scanConfirmUpdate')}
              </button>
            </div>
          </div>
        )}
      </div>
    </NativeDialog>
  );
}
