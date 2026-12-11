import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Download, Copy, Share2, Check } from 'lucide-react';
import { toBlob } from 'html-to-image';
import { toast } from 'sonner';
import { Modal } from '../../components/common/Modal.js';
import { formatVND, formatDateTime } from '../../utils/format.js';
import { getFontEmbedCss } from '../../utils/fontEmbed.js';
import { payerNames, rangeLabel, type ExportExpense, type ExportMember } from './activityExport.js';

const CARD_WIDTH = 420;
const PREF_KEY = 'tinhtien.activityImage.showDetail';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  groupName?: string;
  groupCode: string;
  activities: any[];
  /** null = đang tải chi tiết khoản chi */
  expenses: ExportExpense[] | null;
  members: ExportMember[];
  from: string;
  to: string;
  total: number;
}

export const ExportActivitiesImageModal: React.FC<Props> = ({
  isOpen,
  onClose,
  groupName,
  groupCode,
  activities,
  expenses,
  members,
  from,
  to,
  total
}) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  // Ảnh tạo sẵn: iPhone chỉ cho mở bảng chia sẻ NGAY trong lúc bấm, không chờ tạo ảnh được
  const [readyBlob, setReadyBlob] = useState<Blob | null>(null);
  const renderSeqRef = useRef(0);

  const [showDetail, setShowDetail] = useState(() => {
    try {
      return localStorage.getItem(PREF_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const toggleDetail = (v: boolean) => {
    setShowDetail(v);
    try {
      localStorage.setItem(PREF_KEY, v ? '1' : '0');
    } catch {
      /* bỏ qua */
    }
  };

  const byActivity = new Map<string, ExportExpense[]>();
  for (const e of expenses || []) {
    const list = byActivity.get(e.activity_id) || [];
    list.push(e);
    byActivity.set(e.activity_id, list);
  }

  // Thu nhỏ bản xem trước cho vừa màn hình; ảnh xuất ra vẫn rộng đủ CARD_WIDTH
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

  /** Chụp thẻ thành PNG; chụp nháp 1 lần trước để Safari tải đủ font. */
  const renderBlob = useCallback(async () => {
    const node = cardRef.current;
    if (!node) return null;
    if (document.fonts?.ready) await document.fonts.ready.catch(() => undefined);
    const fontEmbedCSS = await getFontEmbedCss();
    const opts = {
      pixelRatio: 3,
      backgroundColor: '#ffffff',
      ...(fontEmbedCSS ? { fontEmbedCSS } : { skipFonts: true }),
      width: node.offsetWidth,
      height: node.offsetHeight
    };
    await toBlob(node, { ...opts, pixelRatio: 1 }).catch(() => null);
    return toBlob(node, opts);
  }, []);

  const renderKey = [
    showDetail,
    expenses ? expenses.length : -1,
    from,
    to,
    activities.map((a) => `${a.id}:${a.total_amount}:${a.status}`).join('|')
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
  const fileName = `khoan-chi-${groupCode}.png`;

  const downloadBlob = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = fileName.replace('.png', `-${Date.now()}.png`);
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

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

  // Bảng chia sẻ iOS / Android: chọn "Lưu hình ảnh" để lưu vào Ảnh, hoặc gửi Messenger / Zalo
  const handleShare = async () => {
    if (!readyBlob) {
      toast.info('Ảnh đang được tạo, bấm lại sau giây lát nhé');
      return;
    }
    const file = new File([readyBlob], fileName, { type: 'image/png' });
    if (!(navigator.canShare && navigator.canShare({ files: [file] }))) {
      handleDownload();
      return;
    }
    try {
      await navigator.share({ files: [file], title: `Khoản chi nhóm ${groupName || ''}`.trim() });
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      console.error(err);
      downloadBlob(readyBlob);
      toast.info('Không mở được bảng chia sẻ — đã tải ảnh về máy');
    }
  };

  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Ảnh danh sách khoản chi" maxWidth="md">
      <div className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {canShare && (
            <button
              onClick={handleShare}
              disabled={isGenerating}
              className="col-span-2 sm:col-span-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center space-x-1.5 shadow-sm transition active:scale-95 disabled:opacity-50"
            >
              <Share2 className="w-4 h-4" />
              <span>{readyBlob ? 'Lưu / Chia sẻ ảnh' : 'Đang tạo ảnh...'}</span>
            </button>
          )}
          <button
            onClick={handleDownload}
            disabled={isGenerating}
            className={`${
              canShare ? 'bg-slate-100 hover:bg-slate-200 text-slate-800' : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
            } font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center space-x-1.5 transition active:scale-95 disabled:opacity-50`}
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
        </div>
        {canShare && (
          <p className="text-[10.5px] text-slate-400 leading-snug -mt-2">
            Trên điện thoại: bấm "Lưu / Chia sẻ ảnh" rồi chọn <b>Lưu hình ảnh</b> để lưu vào thư viện ảnh.
          </p>
        )}

        <label className="flex items-center justify-between gap-2 cursor-pointer rounded-2xl border border-slate-200/80 p-3">
          <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">Chi tiết từng khoản</span>
          <input
            type="checkbox"
            checked={showDetail}
            onChange={(e) => toggleDetail(e.target.checked)}
            className="w-4 h-4 accent-slate-900"
          />
        </label>

        {/* Bản xem trước = đúng ảnh sẽ xuất */}
        <div
          ref={previewRef}
          className="w-full overflow-hidden rounded-2xl border border-slate-200 bg-slate-50"
          style={{ height: cardHeight ? cardHeight * scale : undefined }}
        >
          <div style={{ transform: `scale(${scale})`, transformOrigin: 'top left', width: CARD_WIDTH }}>
            <div
              ref={cardRef}
              style={{
                width: CARD_WIDTH,
                fontFamily: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
                background: '#ffffff',
                color: '#0f172a',
                padding: 20
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 700, color: '#059669', textTransform: 'uppercase', letterSpacing: 1 }}>
                Danh sách khoản chi
              </div>
              <div style={{ fontSize: 20, fontWeight: 800, marginTop: 2 }}>{groupName || 'Nhóm'}</div>
              <div style={{ fontSize: 11, color: '#64748b', marginTop: 4 }}>{rangeLabel(from, to)}</div>

              <div
                style={{
                  marginTop: 12,
                  padding: '10px 12px',
                  background: '#ecfdf5',
                  borderRadius: 12,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}
              >
                <span style={{ fontSize: 12, color: '#065f46', fontWeight: 600 }}>{activities.length} hoạt động</span>
                <span style={{ fontSize: 18, fontWeight: 800, color: '#047857' }}>{formatVND(total)}</span>
              </div>

              <div style={{ marginTop: 12 }}>
                {activities.map((a, i) => {
                  const cancelled = a.status === 'CANCELLED';
                  const items = byActivity.get(a.id) || [];
                  const payers = payerNames(a, members);
                  return (
                    <div
                      key={a.id}
                      style={{
                        padding: '9px 0',
                        borderTop: i === 0 ? 'none' : '1px solid #e2e8f0',
                        opacity: cancelled ? 0.5 : 1
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 13,
                              fontWeight: 700,
                              textDecoration: cancelled ? 'line-through' : undefined
                            }}
                          >
                            {a.title}
                            {cancelled && <span style={{ fontWeight: 500, color: '#e11d48' }}> · Đã hủy</span>}
                          </div>
                          <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 1 }}>
                            {formatDateTime(a.occurred_at)}
                            {payers ? ` · ${payers} trả` : ''}
                          </div>
                        </div>
                        <div style={{ fontSize: 13, fontWeight: 800, whiteSpace: 'nowrap' }}>
                          {formatVND(a.total_amount)}
                        </div>
                      </div>
                      {showDetail && items.length > 1 && (
                        <div style={{ marginTop: 4, paddingLeft: 8, borderLeft: '2px solid #e2e8f0' }}>
                          {items.map((e) => (
                            <div
                              key={e.id}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                fontSize: 11,
                                color: '#475569',
                                lineHeight: 1.6
                              }}
                            >
                              <span>{e.title}</span>
                              <span>{formatVND(e.amount)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div
                style={{
                  marginTop: 10,
                  paddingTop: 10,
                  borderTop: '1px dashed #cbd5e1',
                  fontSize: 10,
                  color: '#94a3b8',
                  display: 'flex',
                  justifyContent: 'space-between'
                }}
              >
                <span>Tổng không tính hoạt động đã hủy</span>
                <span>Xuất lúc {formatDateTime(new Date().toISOString())}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
};
