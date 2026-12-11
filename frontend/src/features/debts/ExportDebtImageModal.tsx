import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Download, Copy, Share2, Check, CheckCircle2, ArrowRight, QrCode, ListChecks, Clock } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { generateVietQrEmvCo, removeVietnameseTones } from '@tinhtien/shared';
import { Avatar } from '../../components/common/Avatar.js';
import { Modal } from '../../components/common/Modal.js';
import { formatVND } from '../../utils/format.js';
import { toBlob } from 'html-to-image';
import { toast } from 'sonner';
import { api } from '../../services/api.js';
import { getFontEmbedCss } from '../../utils/fontEmbed.js';
import {
  buildTransferBreakdown,
  summarizeActivity,
  ROUNDING_OPTIONS,
  type RoundingUnit,
  type BreakdownItem
} from './debtBreakdown.js';

interface Member {
  id: string;
  name: string;
  status?: string;
  avatarUrl?: string | null;
  bankAccount?: {
    bankBin: string;
    bankCode?: string;
    bankName?: string;
    accountNumber: string;
    accountHolder?: string;
  } | null;
}

type Mode = 'DEBTS' | 'QR';

// Ảnh 1x1 trong suốt: ảnh đại diện lỗi tải (link ngoài, chặn CORS) không làm hỏng cả ảnh xuất
const TRANSPARENT_PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const qrMemo = (s: string) =>
  removeVietnameseTones(s).replace(/[^a-zA-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

interface ExportDebtImageModalProps {
  isOpen: boolean;
  onClose: () => void;
  groupName: string;
  groupCode: string;
  members: Member[];
  debtsData: any;
  dashboardData?: any;
  activities?: any[];
}

const PREF_KEY = 'tinhtien_debt_image_prefs';
const MAX_ITEMS_PER_LINE = 6;
const CARD_WIDTH = 420;
const MAX_DETAIL_FETCH = 40;

function loadPrefs(): { unit: RoundingUnit; showDetail: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    const unit = ROUNDING_OPTIONS.some((o) => o.value === raw.unit) ? raw.unit : 0;
    return { unit, showDetail: raw.showDetail !== false };
  } catch {
    return { unit: 0, showDetail: true };
  }
}

const shortDate = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/** Số gọn cho phần giải thích: 600.000 -> 600k, 1.200.000 -> 1,2tr (số lẻ giữ nguyên) */
const shortVND = (n: number) => {
  if (n >= 1_000_000 && n % 100_000 === 0) return `${(n / 1_000_000).toLocaleString('vi-VN')}tr`;
  if (n >= 1000 && n % 1000 === 0) return `${(n / 1000).toLocaleString('vi-VN')}k`;
  return formatVND(n);
};

/**
 * Một khoản: dòng 1 = tên · ngày (+ số tiền khi cần), dòng 2 = cách tính.
 * Ẩn số tiền khi dòng chuyển chỉ có đúng 1 khoản trùng số -> đỡ lặp số.
 */
const BreakdownRow: React.FC<{ item: BreakdownItem; detail?: any; toName: string; showAmount: boolean }> = ({
  item,
  detail,
  toName,
  showAmount
}) => {
  const plus = item.sign === 1;
  const split = detail ? summarizeActivity(detail, item.debtorId) : null;
  const meta: string[] = [];

  if (item.sourceType === 'EXPENSE') {
    if (split) {
      meta.push(
        split.isEqual
          ? `${shortVND(split.total)} ÷ ${split.people} người`
          : `${shortVND(split.total)}, ${split.people} người chia theo phần`
      );
      const payers = split.payers.length ? split.payers : [item.payerName];
      // "Bình trả" là hiển nhiên khi đang chuyển cho chính Bình -> chỉ ghi khi khác
      if (!plus || payers.length > 1 || payers[0] !== toName) meta.push(`${payers.join(', ')} trả`);
      if (split.share !== item.original) meta.push(`phần ${item.debtorName} ${shortVND(split.share)}`);
    } else {
      if (item.activityTotal) meta.push(`tổng ${shortVND(item.activityTotal)}`);
      if (!plus) meta.push(`${item.payerName} trả`);
    }
  }
  if (!plus) meta.push('được trừ');
  if (item.settled > 0) meta.push(`đã trả bớt ${shortVND(item.settled)}`);
  const title = item.sourceType === 'INITIAL_DEBT' ? 'Nợ cũ' : item.title;

  return (
    <div className="leading-snug">
      <div className="flex items-baseline gap-2">
        <div className="min-w-0 flex-1 truncate text-[12px]">
          <span className="font-semibold text-slate-700">{title}</span>
          <span className="text-slate-400"> · {shortDate(item.date)}</span>
        </div>
        {showAmount && (
          <span
            className={`text-[12px] font-semibold tabular-nums whitespace-nowrap ${plus ? 'text-slate-600' : 'text-emerald-600'}`}
          >
            {plus ? '' : '−'}
            {formatVND(item.remaining)}
          </span>
        )}
      </div>
      {meta.length > 0 && <div className="text-[10.5px] text-slate-400">{meta.join(' · ')}</div>}
    </div>
  );
};

export const ExportDebtImageModal: React.FC<ExportDebtImageModalProps> = ({
  isOpen,
  onClose,
  groupName,
  groupCode,
  members,
  debtsData,
  dashboardData,
  activities = []
}) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>('DEBTS');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  // Ảnh tạo sẵn: iPhone chỉ cho mở bảng chia sẻ NGAY trong lúc bấm, không chờ tạo ảnh được
  const [readyBlob, setReadyBlob] = useState<Blob | null>(null);
  const renderSeqRef = useRef(0);

  const [prefs, setPrefs] = useState(loadPrefs);
  const updatePrefs = (next: Partial<typeof prefs>) => {
    setPrefs((p) => {
      const merged = { ...p, ...next };
      try {
        localStorage.setItem(PREF_KEY, JSON.stringify(merged));
      } catch {
        /* bỏ qua: trình duyệt chặn lưu trữ */
      }
      return merged;
    });
  };
  const { unit, showDetail } = prefs;

  const { pairwiseDebts = [], obligations = [] } = debtsData || {};
  const totalExpense = dashboardData?.group?.totalExpense || 0;
  const memberById = new Map((members as any[]).map((m) => [m.id, m]));

  // Dùng NỢ RÒNG TỪNG CẶP: đúng con số app cho phép "Báo trả" (phương án tối giản có thể bảo
  // người A chuyển cho người C mà A không trực tiếp nợ -> app sẽ không ghi nhận được).
  const { groups: byDebtor, lines: transferPlan, droppedCount } = buildTransferBreakdown(
    pairwiseDebts,
    obligations,
    activities,
    unit
  );

  // Khoản đã "Báo trả" nhưng người nhận chưa xác nhận: vẫn còn trong công nợ, ghi chú để khỏi hiểu nhầm
  const pendingPayments: any[] = dashboardData?.pendingPayments || [];
  const pendingOf = (fromId: string, toId: string, cap: number) =>
    Math.min(
      cap,
      pendingPayments
        .filter((p) => p.payer_member_id === fromId && p.recipient_member_id === toId)
        .reduce((sum, p) => sum + (p.total_amount || 0), 0)
    );
  const totalPending = transferPlan.reduce((sum, t) => sum + pendingOf(t.fromId, t.toId, t.exact), 0);

  // QR thanh toán: gom theo người nhận, mỗi người trả 1 mã có sẵn số tiền CHÍNH XÁC (không làm tròn)
  const byCreditor: { id: string; name: string; total: number; items: typeof transferPlan }[] = [];
  for (const t of transferPlan) {
    let g = byCreditor.find((x) => x.id === t.toId);
    if (!g) {
      g = { id: t.toId, name: t.to, total: 0, items: [] };
      byCreditor.push(g);
    }
    g.total += t.exact;
    g.items.push(t);
  }
  byCreditor.sort((a, b) => b.total - a.total);
  const membersWithBank = (members as Member[]).filter((m) => m.status !== 'REMOVED' && m.bankAccount?.accountNumber);
  const missingBank = byCreditor.filter((g) => !memberById.get(g.id)?.bankAccount?.accountNumber);
  const qrFor = (memberId: string, amount?: number, memo?: string) => {
    const bank = memberById.get(memberId)?.bankAccount;
    if (!bank?.accountNumber || !bank.bankBin) return null;
    return generateVietQrEmvCo({
      bankBin: bank.bankBin,
      accountNumber: bank.accountNumber,
      amount,
      memo,
      accountHolderName: bank.accountHolder
    });
  };

  // Tải chi tiết cách chia (tổng tiền, số người, ai trả) cho các khoản đang hiện trên ảnh
  const [details, setDetails] = useState<Record<string, any>>({});
  const neededKey = [
    ...new Set(
      transferPlan.flatMap((t) => t.items.slice(0, MAX_ITEMS_PER_LINE).map((it) => it.activityId || '')).filter(Boolean)
    )
  ]
    .slice(0, MAX_DETAIL_FETCH)
    .sort()
    .join(',');
  useEffect(() => {
    if (!isOpen || !showDetail || !neededKey) return;
    let cancelled = false;
    (async () => {
      const ids = neededKey.split(',');
      for (let i = 0; i < ids.length; i += 6) {
        const batch = ids.slice(i, i + 6);
        const results = await Promise.all(batch.map((id) => api.getActivityDetail(groupCode, id).catch(() => null)));
        if (cancelled) return;
        setDetails((prev) => {
          const next = { ...prev };
          batch.forEach((id, k) => {
            const r: any = results[k];
            if (r?.success && r.data) next[id] = r.data;
          });
          return next;
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, showDetail, neededKey, groupCode]);

  // Thu nhỏ bản xem trước cho vừa màn hình điện thoại; ảnh xuất ra vẫn rộng đủ CARD_WIDTH
  const previewRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [cardHeight, setCardHeight] = useState(0);
  useLayoutEffect(() => {
    if (!isOpen) return;
    const measure = () => {
      const avail = previewRef.current?.clientWidth || CARD_WIDTH;
      setScale(Math.min(1, avail / CARD_WIDTH));
      setCardHeight(cardRef.current?.offsetHeight || 0);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (previewRef.current) ro.observe(previewRef.current);
    if (cardRef.current) ro.observe(cardRef.current);
    return () => ro.disconnect();
  }, [isOpen]);
  const unitLabel = ROUNDING_OPTIONS.find((o) => o.value === unit)?.label;

  const currentDateStr = new Date().toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });

  /**
   * Chụp thẻ thành ảnh PNG. Safari hay thiếu ảnh/font ở lần chụp đầu -> chờ font tải xong
   * và chụp nháp 1 lần trước khi chụp thật.
   */
  const renderBlob = useCallback(async () => {
    const node = cardRef.current;
    if (!node) return null;
    if (document.fonts?.ready) await document.fonts.ready.catch(() => undefined);
    const fontEmbedCSS = await getFontEmbedCss();
    const opts = {
      pixelRatio: 3,
      backgroundColor: '#ffffff',
      imagePlaceholder: TRANSPARENT_PX,
      // Nhúng sẵn font (tránh ảnh bị font dự phòng); không lấy được thì bỏ qua thay vì báo lỗi
      ...(fontEmbedCSS ? { fontEmbedCSS } : { skipFonts: true }),
      width: node.offsetWidth,
      height: node.offsetHeight
    };
    await toBlob(node, { ...opts, pixelRatio: 1 }).catch(() => null);
    return toBlob(node, opts);
  }, []);

  // Tạo sẵn ảnh mỗi khi mở hộp / đổi chế độ / nội dung ảnh thay đổi
  const renderKey = [
    mode,
    unit,
    showDetail,
    Object.keys(details).length,
    transferPlan.map((t) => `${t.fromId}>${t.toId}:${t.amount}:${pendingOf(t.fromId, t.toId, t.exact)}`).join('|'),
    (members as Member[]).map((m) => `${m.id}:${m.name}:${m.bankAccount?.accountNumber || ''}`).join('|')
  ].join('#');
  useEffect(() => {
    if (!isOpen) {
      setReadyBlob(null);
      return;
    }
    const seq = ++renderSeqRef.current;
    setReadyBlob(null);
    const timer = window.setTimeout(async () => {
      try {
        const blob = await renderBlob();
        if (seq === renderSeqRef.current) setReadyBlob(blob);
      } catch (err) {
        console.error(err);
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [isOpen, renderKey, renderBlob]);

  const getBlob = async () => readyBlob || (await renderBlob());
  const fileName = `${mode === 'QR' ? 'qr-thanh-toan' : 'cong-no'}-${groupCode}.png`;

  const downloadBlob = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = fileName.replace('.png', `-${Date.now()}.png`);
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  // Tải ảnh về máy
  const handleDownload = async () => {
    try {
      setIsGenerating(true);
      const blob = await getBlob();
      if (!blob) throw new Error('Blob generation failed');
      downloadBlob(blob);
      toast.success('Đã tải ảnh về máy!');
    } catch (err) {
      console.error(err);
      toast.error('Không thể tạo ảnh, vui lòng thử lại');
    } finally {
      setIsGenerating(false);
    }
  };

  // Sao chép ảnh vào Clipboard (dán ngay vào Messenger/Zalo)
  const handleCopyImage = async () => {
    try {
      setIsGenerating(true);
      if (!(navigator.clipboard && 'write' in navigator.clipboard && window.ClipboardItem)) {
        const blob = await getBlob();
        if (blob) downloadBlob(blob);
        return;
      }
      // Truyền Promise vào ClipboardItem: Safari yêu cầu gọi write() ngay trong lúc bấm
      await navigator.clipboard.write([
        new ClipboardItem({
          'image/png': getBlob().then((b) => {
            if (!b) throw new Error('Blob generation failed');
            return b;
          })
        })
      ]);
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2500);
      toast.success('Đã sao chép ảnh! Dán (Ctrl+V) vào Messenger / Zalo.');
    } catch (err) {
      console.error(err);
      const blob = await getBlob().catch(() => null);
      if (blob) {
        downloadBlob(blob);
        toast.info('Trình duyệt không cho sao chép ảnh — đã tải ảnh về máy');
      } else {
        toast.error('Không thể tạo ảnh, vui lòng thử lại');
      }
    } finally {
      setIsGenerating(false);
    }
  };

  // Chia sẻ trực tiếp qua iOS / Android Share Sheet vào Messenger / Zalo
  const handleShare = async () => {
    if (!readyBlob) {
      toast.info('Ảnh đang được tạo, bấm lại sau giây lát nhé');
      return;
    }
    const file = new File([readyBlob], fileName, { type: 'image/png' });
    if (!(navigator.canShare && navigator.canShare({ files: [file] }))) {
      handleCopyImage();
      return;
    }
    try {
      await navigator.share({
        files: [file],
        title: mode === 'QR' ? `QR thanh toán nhóm ${groupName}` : `Bảng công nợ nhóm ${groupName}`
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') return; // người dùng tự đóng bảng chia sẻ
      console.error(err);
      downloadBlob(readyBlob);
      toast.info('Không mở được bảng chia sẻ — đã tải ảnh về máy');
    }
  };

  const bankLine = (memberId: string) => {
    const bank = memberById.get(memberId)?.bankAccount;
    if (!bank?.accountNumber) return null;
    return (
      <div className="text-[11px] text-slate-500 leading-tight">
        <span className="font-bold text-slate-700">{bank.bankCode || bank.bankName}</span> ·{' '}
        <span className="font-mono font-bold text-slate-700">{bank.accountNumber}</span>
        {bank.accountHolder ? <span> · {bank.accountHolder}</span> : null}
      </div>
    );
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Ảnh công nợ gửi nhóm" maxWidth="md">
      <div className="space-y-4">
        {/* Chọn loại ảnh */}
        <div className="flex bg-slate-200/70 p-1 rounded-2xl text-xs font-bold">
          <button
            type="button"
            onClick={() => setMode('DEBTS')}
            className={`flex-1 px-3 py-2 rounded-xl transition flex items-center justify-center gap-1.5 ${
              mode === 'DEBTS' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <ListChecks className="w-3.5 h-3.5" /> Bảng công nợ
          </button>
          <button
            type="button"
            onClick={() => setMode('QR')}
            className={`flex-1 px-3 py-2 rounded-xl transition flex items-center justify-center gap-1.5 ${
              mode === 'QR' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" /> QR thanh toán
          </button>
        </div>

        {/* Nút thao tác nhanh */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <button
            onClick={handleDownload}
            disabled={isGenerating}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-sm transition active:scale-95 disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>Tải ảnh PNG</span>
          </button>

          <button
            onClick={handleCopyImage}
            disabled={isGenerating}
            className="bg-slate-900 hover:bg-slate-800 text-white font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-sm transition active:scale-95 disabled:opacity-50"
          >
            {isCopied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
            <span>{isCopied ? 'Đã sao chép' : 'Sao chép ảnh'}</span>
          </button>

          {typeof navigator !== 'undefined' && 'share' in navigator && (
            <button
              onClick={handleShare}
              disabled={isGenerating}
              className="col-span-2 sm:col-span-1 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center space-x-1.5 transition active:scale-95 disabled:opacity-50"
            >
              <Share2 className="w-4 h-4 text-slate-600" />
              <span>{readyBlob ? 'Gửi vào Mess' : 'Đang tạo ảnh...'}</span>
            </button>
          )}
        </div>

        {mode === 'QR' && missingBank.length > 0 && (
          <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
            Chưa cài VietQR: <b>{missingBank.map((g) => g.name).join(', ')}</b>. Vào tab <b>Thành viên</b> bấm biểu
            tượng QR để cài tài khoản nhận tiền.
          </div>
        )}

        {/* Tùy chọn nội dung ảnh */}
        {mode === 'DEBTS' && (
        <div className="space-y-2.5 rounded-2xl border border-slate-200/80 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">Làm tròn</span>
            <div className="flex rounded-xl bg-slate-100 p-0.5">
              {ROUNDING_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => updatePrefs({ unit: o.value })}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                    unit === o.value ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center justify-between gap-2 cursor-pointer">
            <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">Chi tiết từng khoản</span>
            <input
              type="checkbox"
              checked={showDetail}
              onChange={(e) => updatePrefs({ showDetail: e.target.checked })}
              className="w-4 h-4 accent-slate-900"
            />
          </label>
          {unit > 0 && (
            <p className="text-[10.5px] text-slate-400 leading-snug">
              Chỉ làm tròn số trên ảnh để chuyển khoản cho tiện. Công nợ trong app vẫn giữ số chính xác.
            </p>
          )}
        </div>
        )}

        {/* Xem trước ảnh */}
        <div className="bg-slate-100/80 p-3 rounded-2xl">
          <div
            ref={previewRef}
            className="w-full flex justify-center overflow-hidden"
            style={{ height: cardHeight ? cardHeight * scale : undefined }}
          >
            <div style={{ transform: `scale(${scale})`, transformOrigin: 'top center' }}>
          <div
            ref={cardRef}
            className="bg-white rounded-[22px] overflow-hidden text-slate-900"
            style={{ width: CARD_WIDTH, fontFamily: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif" }}
          >
            {/* Đầu thẻ */}
            <div className="px-4 pt-4 pb-3 bg-gradient-to-br from-slate-900 to-slate-700 text-white">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[10px] font-semibold text-white/60 uppercase tracking-wider">
                    {mode === 'QR' ? 'QR thanh toán' : 'Công nợ nhóm'}
                  </div>
                  <div className="text-[17px] font-extrabold leading-tight truncate">{groupName}</div>
                </div>
                <div className="text-right flex-shrink-0">
                  <div className="text-[10px] text-white/60">{currentDateStr}</div>
                  {totalExpense > 0 && (
                    <div className="text-[11px] font-bold text-white/90">Chi {formatVND(totalExpense)}</div>
                  )}
                </div>
              </div>
            </div>

            {mode === 'DEBTS' ? (
            <>
            {/* Ai chuyển cho ai */}
            <div className="px-3 py-3">
              {transferPlan.length === 0 ? (
                <div className="py-5 text-center">
                  <CheckCircle2 className="w-7 h-7 text-emerald-500 mx-auto" />
                  <div className="text-sm font-extrabold text-emerald-700 mt-1">Không ai nợ ai 🎉</div>
                </div>
              ) : (
                <div className="space-y-2">
                  {byDebtor.map((g) => {
                    const m: any = memberById.get(g.id);
                    return (
                      <div key={g.id} className="rounded-2xl border border-slate-100 bg-slate-50/60 px-3.5 py-2.5">
                        <div className="flex items-center gap-2">
                          <Avatar name={g.name} avatarUrl={m?.avatarUrl} size="xs" />
                          <span className="text-[13px] font-extrabold text-slate-900 truncate">{g.name}</span>
                          <span className="text-[11px] font-semibold text-slate-400 whitespace-nowrap">chuyển cho</span>
                          {g.items.length > 1 && (
                            <span className="ml-auto text-[10.5px] text-slate-400 whitespace-nowrap">
                              tổng <span className="font-bold tabular-nums">{formatVND(g.total)}</span>
                            </span>
                          )}
                        </div>
                        <div className="mt-1.5 pl-8 space-y-2">
                          {g.items.map((t) => {
                            const shown = t.items.slice(0, MAX_ITEMS_PER_LINE);
                            const rest = t.items.slice(MAX_ITEMS_PER_LINE);
                            const restSum = rest.reduce((sum, it) => sum + it.sign * it.remaining, 0);
                            const single = t.items.length === 1 && t.items[0].sign === 1 && t.items[0].remaining === t.exact;
                            return (
                              <div key={t.toId}>
                                <div className="flex items-center gap-1.5 text-[13px]">
                                  <ArrowRight className="w-3 h-3 text-slate-300 flex-shrink-0" />
                                  <span className="font-bold text-slate-800 truncate">{t.to}</span>
                                  <span className="ml-auto font-extrabold text-rose-600 tabular-nums whitespace-nowrap">
                                    {t.amount !== t.exact && <span className="font-semibold text-rose-400">≈ </span>}
                                    {formatVND(t.amount)}
                                  </span>
                                </div>
                                {pendingOf(t.fromId, t.toId, t.exact) > 0 && (
                                  <div className="flex items-center justify-end gap-1 text-[10.5px] font-semibold text-amber-600">
                                    <Clock className="w-2.5 h-2.5" />
                                    <span>
                                      {pendingOf(t.fromId, t.toId, t.exact) >= t.exact
                                        ? 'Đã báo trả, chờ xác nhận'
                                        : `Đã báo trả ${formatVND(pendingOf(t.fromId, t.toId, t.exact))}, chờ xác nhận`}
                                    </span>
                                  </div>
                                )}
                                {showDetail && t.items.length > 0 && (
                                  <div className="mt-1 ml-[5px] pl-3 border-l-2 border-slate-200 space-y-1.5">
                                    {shown.map((it) => (
                                      <BreakdownRow
                                        key={it.id}
                                        item={it}
                                        toName={t.to}
                                        showAmount={!single}
                                        detail={it.activityId ? details[it.activityId] : undefined}
                                      />
                                    ))}
                                    {rest.length > 0 && (
                                      <div className="flex items-baseline gap-2 text-[11px] text-slate-400">
                                        <span className="flex-1">+ {rest.length} khoản khác</span>
                                        <span className="font-semibold tabular-nums">
                                          {restSum < 0 ? '−' : ''}
                                          {formatVND(Math.abs(restSum))}
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {totalPending > 0 && (
              <div className="mx-3 mb-2 text-[10px] leading-snug text-amber-600 font-semibold text-center">
                Trong đó {formatVND(totalPending)} đã báo trả, đang chờ người nhận xác nhận.
              </div>
            )}
            {(unit > 0 || droppedCount > 0) && (
              <div className="mx-3 mb-2 text-[9.5px] leading-snug text-slate-400 text-center">
                {unit > 0 && <>≈ là số đã làm tròn đến {unitLabel}. </>}
                {droppedCount > 0 && <>{droppedCount} khoản nhỏ làm tròn về 0đ nên không ghi. </>}
                Số chính xác xem trong app.
              </div>
            )}
            </>
            ) : (
              <div className="px-3 py-3 space-y-2.5">
                {transferPlan.length > 0 ? (
                  byCreditor.map((g) => {
                    const m = memberById.get(g.id) as Member | undefined;
                    const hasBank = Boolean(m?.bankAccount?.accountNumber);
                    return (
                      <div key={g.id} className="rounded-2xl border border-slate-100 bg-slate-50/60 px-3.5 py-2.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <Avatar name={g.name} avatarUrl={m?.avatarUrl} size="xs" />
                          <span className="text-[13px] font-extrabold text-slate-900 truncate">{g.name}</span>
                          <span className="ml-auto text-[11.5px] font-bold text-emerald-700 whitespace-nowrap">
                            nhận {formatVND(g.total)}
                          </span>
                        </div>
                        <div className="pl-8 mt-0.5">
                          {hasBank ? (
                            bankLine(g.id)
                          ) : (
                            <div className="text-[11px] text-amber-600 font-semibold">
                              Chưa cài tài khoản nhận tiền — hỏi {g.name} số tài khoản
                            </div>
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-2 mt-2">
                          {g.items.map((t) => {
                            const qr = qrFor(t.toId, t.exact, qrMemo(`${t.from} tra ${t.to}`));
                            const pending = pendingOf(t.fromId, t.toId, t.exact);
                            return (
                              <div
                                key={t.fromId}
                                className="bg-white rounded-xl border border-slate-200 p-2 flex flex-col items-center"
                              >
                                {qr ? (
                                  <QRCodeSVG value={qr} size={104} level="M" />
                                ) : (
                                  <div className="w-[104px] h-[104px] rounded-lg bg-slate-100 flex items-center justify-center text-[10px] text-slate-400">
                                    Chưa có QR
                                  </div>
                                )}
                                <div className="mt-1.5 text-[11px] font-bold text-slate-700 truncate max-w-full">
                                  {t.from} quét
                                </div>
                                <div className="text-[12.5px] font-extrabold text-rose-600 tabular-nums">
                                  {formatVND(t.exact)}
                                </div>
                                {pending > 0 && (
                                  <div className="text-[9.5px] font-semibold text-amber-600 text-center">
                                    Đã báo trả, chờ xác nhận
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })
                ) : membersWithBank.length > 0 ? (
                  <>
                    <div className="text-center text-[12px] font-bold text-emerald-700">
                      Không ai nợ ai 🎉 · QR nhận tiền của các thành viên
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {membersWithBank.map((m) => {
                        const qr = qrFor(m.id);
                        return (
                          <div key={m.id} className="bg-white rounded-xl border border-slate-200 p-2 flex flex-col items-center">
                            {qr && <QRCodeSVG value={qr} size={104} level="M" />}
                            <div className="mt-1.5 text-[11.5px] font-extrabold text-slate-800 truncate max-w-full">
                              {m.name}
                            </div>
                            <div className="text-[10px] text-slate-500 truncate max-w-full">
                              {m.bankAccount?.bankCode} · {m.bankAccount?.accountNumber}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <div className="py-5 text-center text-[12px] text-slate-500">Chưa thành viên nào cài VietQR nhận tiền.</div>
                )}
                {transferPlan.length > 0 && (
                  <div className="px-3 py-2 rounded-xl bg-slate-50 text-[10.5px] text-slate-500 text-center">
                    Mở app ngân hàng → Quét QR có tên mình → số tiền điền sẵn
                  </div>
                )}
              </div>
            )}
            <div className="pb-2.5 text-center text-[9px] font-semibold text-slate-300">Sổ Nợ Nghĩa Tình</div>
          </div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
};
