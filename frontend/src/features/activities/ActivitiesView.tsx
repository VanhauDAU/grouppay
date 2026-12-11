import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Plus,
  Calendar,
  Receipt,
  Search,
  ChevronRight,
  Trash2,
  AlertTriangle,
  SlidersHorizontal,
  FileSpreadsheet,
  Printer,
  Image as ImageIcon,
  Pencil,
  History,
  X
} from 'lucide-react';
import { formatVND, formatDateTime } from '../../utils/format.js';
import { Modal } from '../../components/common/Modal.js';
import { api } from '../../services/api.js';
import { toast } from 'sonner';
import {
  toLocalInput,
  parseFrom,
  parseTo,
  payerNames,
  statusLabel,
  splitLabel,
  rangeLabel,
  exportActivitiesXlsx,
  type ExportExpense
} from './activityExport.js';
import { ExportActivitiesImageModal } from './ExportActivitiesImageModal.js';
import { CreateActivityModal } from './CreateActivityModal.js';

type StatusFilter = 'ALL' | 'ACTIVE' | 'CANCELLED';
type Preset = 'today' | '7d' | 'month' | 'lastMonth' | 'all';

function presetRange(p: Preset): { from: string; to: string } {
  const now = new Date();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0);
  const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59);
  switch (p) {
    case 'today':
      return { from: toLocalInput(startOfDay(now)), to: toLocalInput(endOfDay(now)) };
    case '7d': {
      const s = new Date(now);
      s.setDate(s.getDate() - 6);
      return { from: toLocalInput(startOfDay(s)), to: toLocalInput(endOfDay(now)) };
    }
    case 'month':
      return {
        from: toLocalInput(new Date(now.getFullYear(), now.getMonth(), 1, 0, 0)),
        to: toLocalInput(endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0)))
      };
    case 'lastMonth':
      return {
        from: toLocalInput(new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0)),
        to: toLocalInput(endOfDay(new Date(now.getFullYear(), now.getMonth(), 0)))
      };
    default:
      return { from: '', to: '' };
  }
}

const PRESETS: { id: Preset; label: string }[] = [
  { id: 'today', label: 'Hôm nay' },
  { id: '7d', label: '7 ngày qua' },
  { id: 'month', label: 'Tháng này' },
  { id: 'lastMonth', label: 'Tháng trước' },
  { id: 'all', label: 'Tất cả' }
];

interface Member {
  id: string;
  name: string;
  status: string;
}

interface ActivitiesViewProps {
  groupCode: string;
  groupName?: string;
  currentMemberId?: string | null;
  /** Thiết bị này giữ mã chủ nhóm */
  isOwner?: boolean;
  members: Member[];
  activities: any[];
  onRefresh: () => void;
  onOpenCreateModal: () => void;
}

export const ActivitiesView: React.FC<ActivitiesViewProps> = ({
  groupCode,
  groupName,
  currentMemberId,
  isOwner = false,
  members,
  activities,
  onRefresh,
  onOpenCreateModal
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedActivity, setSelectedActivity] = useState<any | null>(null);
  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Bộ lọc thời gian / trạng thái
  const [showFilters, setShowFilters] = useState(false);
  const [fromValue, setFromValue] = useState('');
  const [toValue, setToValue] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [isExporting, setIsExporting] = useState(false);
  const [printData, setPrintData] = useState<{ expenses: ExportExpense[] } | null>(null);
  const [isImageOpen, setIsImageOpen] = useState(false);
  const [editingActivity, setEditingActivity] = useState<any | null>(null);
  const [imageExpenses, setImageExpenses] = useState<ExportExpense[] | null>(null);

  const fromMs = parseFrom(fromValue);
  const toMs = parseTo(toValue);
  const rangeInvalid = fromMs !== null && toMs !== null && fromMs > toMs;
  const activeFilterCount = (fromValue ? 1 : 0) + (toValue ? 1 : 0) + (statusFilter !== 'ALL' ? 1 : 0);

  // Lọc hoạt động
  const filteredActivities = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return activities.filter((act) => {
      if (q && !String(act.title).toLowerCase().includes(q)) return false;
      if (statusFilter === 'ACTIVE' && act.status === 'CANCELLED') return false;
      if (statusFilter === 'CANCELLED' && act.status !== 'CANCELLED') return false;
      if (fromMs !== null || toMs !== null) {
        const t = new Date(act.occurred_at).getTime();
        if (isNaN(t)) return false;
        if (fromMs !== null && t < fromMs) return false;
        if (toMs !== null && t > toMs) return false;
      }
      return true;
    });
  }, [activities, searchTerm, statusFilter, fromMs, toMs]);

  const filteredTotal = filteredActivities
    .filter((a) => a.status !== 'CANCELLED')
    .reduce((s, a) => s + (Number(a.total_amount) || 0), 0);
  const isFiltered = activeFilterCount > 0 || Boolean(searchTerm.trim());

  const applyPreset = (p: Preset) => {
    const r = presetRange(p);
    setFromValue(r.from);
    setToValue(r.to);
  };

  const clearFilters = () => {
    setFromValue('');
    setToValue('');
    setStatusFilter('ALL');
    setSearchTerm('');
  };

  const loadExpenses = async (): Promise<ExportExpense[] | null> => {
    const res = await api.getExportData(groupCode);
    if (!res.success || !res.data) {
      toast.error(res.error || 'Không thể tải dữ liệu khoản chi');
      return null;
    }
    const ids = new Set(filteredActivities.map((a) => a.id));
    return ((res.data as any).expenses || []).filter((e: ExportExpense) => ids.has(e.activity_id));
  };

  const handleExport = async () => {
    if (filteredActivities.length === 0) {
      toast.error('Không có khoản chi nào để xuất');
      return;
    }
    setIsExporting(true);
    try {
      const expenses = await loadExpenses();
      if (!expenses) return;
      await exportActivitiesXlsx({
        groupName,
        activities: filteredActivities,
        expenses,
        members,
        from: fromValue,
        to: toValue
      });
      toast.success('Đã xuất file Excel');
    } catch {
      toast.error('Xuất file thất bại');
    } finally {
      setIsExporting(false);
    }
  };

  const handlePrint = async () => {
    if (filteredActivities.length === 0) {
      toast.error('Không có khoản chi nào để in');
      return;
    }
    setIsExporting(true);
    const expenses = await loadExpenses();
    setIsExporting(false);
    if (expenses) setPrintData({ expenses });
  };

  const handleOpenImage = async () => {
    if (filteredActivities.length === 0) {
      toast.error('Không có khoản chi nào để xuất ảnh');
      return;
    }
    setImageExpenses(null);
    setIsImageOpen(true);
    const expenses = await loadExpenses();
    setImageExpenses(expenses || []);
  };

  // Khi vùng in đã render xong thì mở hộp thoại in
  useEffect(() => {
    if (!printData) return;
    const done = () => setPrintData(null);
    window.addEventListener('afterprint', done, { once: true });
    const id = window.setTimeout(() => window.print(), 50);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('afterprint', done);
    };
  }, [printData]);

  const handleOpenDetail = async (activityId: string) => {
    const res = await api.getActivityDetail(groupCode, activityId);
    if (res.success && res.data) {
      setSelectedActivity(res.data);
    } else {
      toast.error('Không thể tải chi tiết hoạt động');
    }
  };

  const handleCancelActivity = async () => {
    if (!cancelReason.trim()) {
      toast.error('Vui lòng nhập lý do hủy hoạt động');
      return;
    }
    if (!selectedActivity) return;

    setIsSubmitting(true);
    const res = await api.cancelActivity(
      groupCode,
      currentMemberId || 'anonymous',
      selectedActivity.id,
      cancelReason.trim()
    );
    setIsSubmitting(false);

    if (res.success) {
      toast.success('Đã hủy hoạt động');
      setIsCancelModalOpen(false);
      setSelectedActivity(null);
      onRefresh();
    } else {
      toast.error(res.error || 'Không thể hủy hoạt động');
    }
  };

  return (
    <div className="space-y-4 pb-20">
      {/* Top search & add */}
      <div className="flex items-center space-x-2">
        <div className="flex-1 relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Tìm kiếm hoạt động..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full bg-white border border-slate-200 rounded-2xl pl-10 pr-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition"
          />
        </div>
        <button
          onClick={onOpenCreateModal}
          className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold p-2.5 rounded-2xl flex items-center justify-center transition shadow-sm active:scale-95"
          title="Thêm hoạt động chi tiêu"
        >
          <Plus className="w-5 h-5" />
        </button>
      </div>

      {/* Thanh công cụ: lọc, xuất, in */}
      <div className="flex items-center gap-2">
        <button
          onClick={() => setShowFilters((v) => !v)}
          className={`flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-xl border transition ${
            showFilters || activeFilterCount > 0
              ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
              : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>Lọc thời gian</span>
          {activeFilterCount > 0 && (
            <span className="bg-emerald-600 text-white rounded-full text-[10px] w-4 h-4 flex items-center justify-center">
              {activeFilterCount}
            </span>
          )}
        </button>
        <div className="flex-1" />
        <button
          onClick={handleExport}
          disabled={isExporting}
          className="flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-xl border bg-white border-slate-200 text-slate-600 hover:border-slate-300 transition disabled:opacity-50"
          title="Xuất danh sách đang lọc ra file Excel"
        >
          <FileSpreadsheet className="w-3.5 h-3.5" />
          <span>Excel</span>
        </button>
        <button
          onClick={handlePrint}
          disabled={isExporting}
          className="flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-xl border bg-white border-slate-200 text-slate-600 hover:border-slate-300 transition disabled:opacity-50"
          title="In danh sách đang lọc"
        >
          <Printer className="w-3.5 h-3.5" />
          <span>In</span>
        </button>
        <button
          onClick={handleOpenImage}
          disabled={isExporting}
          className="flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-xl border bg-white border-slate-200 text-slate-600 hover:border-slate-300 transition disabled:opacity-50"
          title="Xuất danh sách đang lọc thành ảnh để lưu / gửi nhóm"
        >
          <ImageIcon className="w-3.5 h-3.5" />
          <span>Ảnh</span>
        </button>
      </div>

      {showFilters && (
        <div className="bg-white p-4 rounded-3xl border border-slate-200 space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => applyPreset(p.id)}
                className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 transition"
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="block">
              <span className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">Từ ngày giờ</span>
              <input
                type="datetime-local"
                value={fromValue}
                max={toValue || undefined}
                onChange={(e) => setFromValue(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
              />
            </label>
            <label className="block">
              <span className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">Đến ngày giờ</span>
              <input
                type="datetime-local"
                value={toValue}
                min={fromValue || undefined}
                onChange={(e) => setToValue(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
              />
            </label>
          </div>
          {rangeInvalid && (
            <p className="text-xs text-rose-600 font-semibold">Thời điểm bắt đầu đang sau thời điểm kết thúc.</p>
          )}
          <div className="flex items-center justify-between gap-2">
            <div className="flex bg-slate-100 rounded-xl p-0.5">
              {(
                [
                  ['ALL', 'Tất cả'],
                  ['ACTIVE', 'Hiệu lực'],
                  ['CANCELLED', 'Đã hủy']
                ] as [StatusFilter, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  onClick={() => setStatusFilter(id)}
                  className={`text-[11px] font-bold px-2.5 py-1.5 rounded-lg transition ${
                    statusFilter === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {isFiltered && (
              <button
                onClick={clearFilters}
                className="flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-rose-600 transition"
              >
                <X className="w-3.5 h-3.5" />
                <span>Xóa lọc</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Tóm tắt kết quả lọc */}
      {activities.length > 0 && (
        <div className="flex items-center justify-between text-xs text-slate-500 px-1">
          <span>
            {isFiltered ? `${filteredActivities.length}/${activities.length}` : filteredActivities.length} hoạt động
            {(fromValue || toValue) && <span className="text-slate-400"> · {rangeLabel(fromValue, toValue)}</span>}
          </span>
          <span>
            Tổng: <b className="text-slate-900">{formatVND(filteredTotal)}</b>
          </span>
        </div>
      )}

      {/* Danh sách hoạt động */}
      {filteredActivities.length === 0 ? (
        <div className="bg-white p-8 rounded-3xl border border-slate-200 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 mx-auto flex items-center justify-center">
            <Receipt className="w-6 h-6" />
          </div>
          <h4 className="text-sm font-bold text-slate-700">
            {activities.length > 0 ? 'Không có hoạt động nào khớp bộ lọc' : 'Chưa có hoạt động chi tiêu nào'}
          </h4>
          {activities.length > 0 ? (
            <button
              onClick={clearFilters}
              className="inline-flex items-center space-x-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs px-4 py-2.5 rounded-xl transition"
            >
              <X className="w-4 h-4" />
              <span>Xóa bộ lọc</span>
            </button>
          ) : (
          <>
          <p className="text-xs text-slate-400 max-w-xs mx-auto">
            Bấm nút dấu cộng bên trên để ghi nhận các khoản ăn uống, vé xe, tiền phòng,...
          </p>
          <button
            onClick={onOpenCreateModal}
            className="inline-flex items-center space-x-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs px-4 py-2.5 rounded-xl transition"
          >
            <Plus className="w-4 h-4" />
            <span>Thêm hoạt động đầu tiên</span>
          </button>
          </>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredActivities.map((act) => {
            const isCancelled = act.status === 'CANCELLED';
            // Người trả tiền: 1 người -> ghi tên, nhiều người -> ghi số người
            const payerIds: string[] = act.payer_ids ? String(act.payer_ids).split(',').filter(Boolean) : [];
            const payerLabel =
              payerIds.length === 0
                ? null
                : payerIds.length === 1
                ? `${members.find((m) => m.id === payerIds[0])?.name || '1 người'} trả`
                : `${payerIds.length} người trả`;
            return (
              <div
                key={act.id}
                onClick={() => handleOpenDetail(act.id)}
                className={`bg-white p-4 rounded-3xl border cursor-pointer transition active:scale-[0.99] hover:border-slate-300 shadow-sm flex items-center justify-between ${
                  isCancelled ? 'opacity-60 border-slate-200 bg-slate-50' : 'border-slate-200/80'
                }`}
              >
                <div className="flex items-center space-x-3.5">
                  <div
                    className={`w-11 h-11 rounded-2xl flex items-center justify-center font-bold text-sm ${
                      isCancelled
                        ? 'bg-rose-50 text-rose-500'
                        : 'bg-emerald-50 text-emerald-600'
                    }`}
                  >
                    <Receipt className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center space-x-2">
                      <h4 className={`text-sm font-bold ${isCancelled ? 'line-through text-slate-500' : 'text-slate-900'}`}>
                        {act.title}
                      </h4>
                      {isCancelled && (
                        <span className="text-[10px] font-bold bg-rose-100 text-rose-600 px-2 py-0.5 rounded-full">
                          Đã hủy
                        </span>
                      )}
                    </div>
                    <div className="flex items-center space-x-2 text-xs text-slate-400 mt-0.5">
                      <span className="flex items-center space-x-1">
                        <Calendar className="w-3 h-3" />
                        <span>{formatDateTime(act.occurred_at)}</span>
                      </span>
                      <span>•</span>
                      <span>{act.expense_count} khoản</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center space-x-2">
                  <div className="text-right">
                    <span className={`block text-base font-extrabold ${isCancelled ? 'text-slate-400' : 'text-slate-900'}`}>
                      {formatVND(act.total_amount)}
                    </span>
                    {payerLabel && (
                      <span className="block text-[11px] font-semibold text-emerald-700 truncate max-w-[120px] ml-auto">
                        {payerLabel}
                      </span>
                    )}
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-300" />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal chi tiết hoạt động */}
      <Modal
        isOpen={Boolean(selectedActivity)}
        onClose={() => setSelectedActivity(null)}
        title={selectedActivity?.title || 'Chi tiết hoạt động'}
        maxWidth="lg"
      >
        {selectedActivity && (
          <div className="space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <span className="text-xs text-slate-400">Thời gian diễn ra</span>
                <div className="text-sm font-semibold text-slate-800">
                  {formatDateTime(selectedActivity.occurred_at)}
                </div>
              </div>
              <div className="text-right">
                <span className="text-xs text-slate-400">Tổng chi phí</span>
                <div className="text-lg font-extrabold text-emerald-600">
                  {formatVND(selectedActivity.expenses?.reduce((a: number, b: any) => a + b.amount, 0))}
                </div>
              </div>
            </div>

            {/* Chi tiết từng khoản chi */}
            <div className="space-y-3">
              <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Các khoản chi & Người trả</h4>
              {selectedActivity.expenses?.map((exp: any) => (
                <div key={exp.id} className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-800">{exp.title}</span>
                    <span className="text-sm font-extrabold text-slate-900">{formatVND(exp.amount)}</span>
                  </div>

                  <div className="text-xs text-slate-600 flex items-center space-x-1">
                    <span className="text-slate-400">Người thanh toán:</span>
                    <span className="font-semibold text-emerald-700">
                      {exp.payers?.map((p: any) => `${p.member_name} (${formatVND(p.amount_paid)})`).join(', ')}
                    </span>
                  </div>

                  <div className="text-xs text-slate-600">
                    <span className="text-slate-400 block mb-1">Người chịu chi phí:</span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {exp.splits?.map((s: any) => (
                        <div key={s.member_id} className="bg-white px-2 py-1 rounded-lg border border-slate-200 text-slate-700 flex justify-between">
                          <span>{s.member_name}</span>
                          <span className="font-bold">{formatVND(s.amount_owed)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Công nợ phát sinh */}
            {selectedActivity.obligations && selectedActivity.obligations.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-100">
                <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider">Nghĩa vụ nợ gốc phát sinh</h4>
                <div className="space-y-1.5">
                  {selectedActivity.obligations.map((ob: any) => (
                    <div key={ob.id} className="text-xs bg-slate-50 p-2.5 rounded-xl flex items-center justify-between">
                      <div className="flex items-center space-x-1.5">
                        <span className="font-bold text-slate-800">{ob.debtor_name}</span>
                        <span className="text-slate-400">nợ</span>
                        <span className="font-bold text-slate-800">{ob.creditor_name}</span>
                      </div>
                      <span className="font-bold text-rose-500">{formatVND(ob.original_amount)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Lịch sử chỉnh sửa */}
            {selectedActivity.revisions && selectedActivity.revisions.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-100">
                <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                  <History className="w-3.5 h-3.5" /> Lịch sử chỉnh sửa ({selectedActivity.revisions.length})
                </h4>
                <div className="space-y-1.5">
                  {selectedActivity.revisions.map((r: any) => (
                    <div key={r.id} className="text-xs bg-amber-50/60 border border-amber-100 p-2.5 rounded-xl">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-800">
                          {members.find((m) => m.id === r.modified_by_member_id)?.name || 'Không rõ'}
                        </span>
                        <span className="text-slate-400">{formatDateTime(r.created_at)}</span>
                      </div>
                      <div className="text-slate-600 mt-0.5">{r.reason}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Sửa / hủy hoạt động */}
            {selectedActivity.status === 'ACTIVE' && (() => {
              const isCreator = Boolean(currentMemberId && currentMemberId === selectedActivity.created_by_member_id);
              const canEditRole = isCreator || isOwner;
              const multiExpense = (selectedActivity.expenses?.length || 0) !== 1;
              const pending = Boolean(selectedActivity.has_pending_payment);
              const creatorName = members.find((m) => m.id === selectedActivity.created_by_member_id)?.name;
              // Điều kiện chung cho cả sửa và hủy
              const changeBlocked = !canEditRole
                ? `Chỉ ${creatorName ? `${creatorName} (người tạo)` : 'người tạo'} hoặc chủ nhóm được sửa / hủy khoản chi này.`
                : pending
                ? 'Đang có khoản "Báo trả" chờ xác nhận liên quan. Xác nhận hoặc từ chối trước rồi mới sửa / hủy.'
                : null;
              const blockedReason =
                changeBlocked || (multiExpense ? 'Hoạt động gồm nhiều khoản chi, chưa hỗ trợ sửa trong app.' : null);
              return (
              <div className="pt-3 border-t border-slate-100 space-y-2">
                {blockedReason && <p className="text-[11px] text-slate-500 text-right">{blockedReason}</p>}
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setEditingActivity(selectedActivity)}
                  disabled={Boolean(blockedReason)}
                  className="text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 px-4 py-2.5 rounded-xl transition flex items-center space-x-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Sửa</span>
                </button>
                <button
                  onClick={() => setIsCancelModalOpen(true)}
                  disabled={Boolean(changeBlocked)}
                  className="disabled:opacity-40 disabled:cursor-not-allowed text-xs font-bold text-rose-600 hover:text-rose-700 bg-rose-50 hover:bg-rose-100 px-4 py-2.5 rounded-xl transition flex items-center space-x-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Hủy hoạt động này</span>
                </button>
              </div>
              </div>
              );
            })()}
          </div>
        )}
      </Modal>

      {/* Modal xác nhận hủy hoạt động */}
      <Modal isOpen={isCancelModalOpen} onClose={() => setIsCancelModalOpen(false)} title="Xác nhận hủy hoạt động">
        <div className="space-y-3">
          <div className="bg-amber-50 p-3 rounded-2xl border border-amber-200 text-xs text-amber-800 flex items-start space-x-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <span>
              Hủy hoạt động sẽ hủy bỏ toàn bộ các khoản nợ chưa thanh toán. Nếu đã có người chuyển tiền xác nhận, hệ thống sẽ tạo khoản điều chỉnh để giữ tính toàn vẹn tài chính.
            </span>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
              Lý do hủy (bắt buộc) *
            </label>
            <input
              type="text"
              placeholder="Ví dụ: Nhập nhầm số tiền, Hủy bữa tiệc..."
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-rose-500"
            />
          </div>

          <div className="flex space-x-2 pt-2">
            <button
              onClick={() => setIsCancelModalOpen(false)}
              className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold py-2.5 rounded-xl text-xs transition"
            >
              Quay lại
            </button>
            <button
              onClick={handleCancelActivity}
              disabled={isSubmitting || !cancelReason.trim()}
              className="flex-1 bg-rose-600 hover:bg-rose-700 text-white font-bold py-2.5 rounded-xl text-xs transition disabled:opacity-50"
            >
              {isSubmitting ? 'Đang xử lý...' : 'Xác nhận hủy'}
            </button>
          </div>
        </div>
      </Modal>

      <CreateActivityModal
        isOpen={Boolean(editingActivity)}
        onClose={() => setEditingActivity(null)}
        groupCode={groupCode}
        currentMemberId={currentMemberId}
        members={members as any}
        editActivity={editingActivity}
        onSuccess={async () => {
          const id = editingActivity?.id;
          onRefresh();
          if (id) {
            const res = await api.getActivityDetail(groupCode, id);
            if (res.success && res.data) setSelectedActivity(res.data);
          }
        }}
      />

      <ExportActivitiesImageModal
        isOpen={isImageOpen}
        onClose={() => setIsImageOpen(false)}
        groupName={groupName}
        groupCode={groupCode}
        activities={filteredActivities}
        expenses={imageExpenses}
        members={members}
        from={fromValue}
        to={toValue}
        total={filteredTotal}
      />

      {printData &&
        createPortal(
          <PrintSheet
            groupName={groupName}
            activities={filteredActivities}
            expenses={printData.expenses}
            members={members}
            from={fromValue}
            to={toValue}
            total={filteredTotal}
          />,
          document.body
        )}
    </div>
  );
};

/** Bản in: chỉ hiển thị khi in (xem #print-area trong index.css). */
const PrintSheet: React.FC<{
  groupName?: string;
  activities: any[];
  expenses: ExportExpense[];
  members: Member[];
  from: string;
  to: string;
  total: number;
}> = ({ groupName, activities, expenses, members, from, to, total }) => {
  const byActivity = new Map<string, ExportExpense[]>();
  for (const e of expenses) {
    const list = byActivity.get(e.activity_id) || [];
    list.push(e);
    byActivity.set(e.activity_id, list);
  }
  const cell: React.CSSProperties = { border: '1px solid #cbd5e1', padding: '4px 6px', verticalAlign: 'top' };
  const th: React.CSSProperties = { ...cell, background: '#f1f5f9', textAlign: 'left', fontWeight: 700 };
  const num: React.CSSProperties = { ...cell, textAlign: 'right', whiteSpace: 'nowrap' };

  return (
    <div id="print-area" style={{ color: '#0f172a', fontSize: 11, fontFamily: 'inherit' }}>
      <h1 style={{ fontSize: 18, fontWeight: 800, margin: 0 }}>
        Danh sách khoản chi{groupName ? ` – ${groupName}` : ''}
      </h1>
      <div style={{ margin: '4px 0 10px', color: '#475569' }}>
        Khoảng thời gian: {rangeLabel(from, to)} · In lúc {formatDateTime(new Date().toISOString())} ·{' '}
        {activities.length} hoạt động
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={{ ...th, width: 28 }}>#</th>
            <th style={{ ...th, width: 96 }}>Thời gian</th>
            <th style={th}>Hoạt động / Khoản chi</th>
            <th style={{ ...th, width: 130 }}>Người trả</th>
            <th style={{ ...th, width: 90, textAlign: 'right' }}>Số tiền</th>
          </tr>
        </thead>
        <tbody>
          {activities.map((a, i) => {
            const cancelled = a.status === 'CANCELLED';
            const items = byActivity.get(a.id) || [];
            return (
              <tr key={a.id} style={{ breakInside: 'avoid', color: cancelled ? '#94a3b8' : undefined }}>
                <td style={cell}>{i + 1}</td>
                <td style={{ ...cell, whiteSpace: 'nowrap' }}>{formatDateTime(a.occurred_at)}</td>
                <td style={cell}>
                  <div style={{ fontWeight: 700, textDecoration: cancelled ? 'line-through' : undefined }}>
                    {a.title}
                    {cancelled && <span style={{ fontWeight: 400 }}> ({statusLabel(a.status)})</span>}
                  </div>
                  {items.length > 0 && (
                    <div style={{ marginTop: 2, color: '#475569' }}>
                      {items.map((e) => (
                        <div key={e.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          <span>
                            • {e.title} <i>({splitLabel(e.split_type)})</i>
                          </span>
                          <span>{formatVND(e.amount)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </td>
                <td style={cell}>{payerNames(a, members)}</td>
                <td style={{ ...num, fontWeight: 700 }}>{formatVND(a.total_amount)}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td style={{ ...th, textAlign: 'right' }} colSpan={4}>
              Tổng (không tính hoạt động đã hủy)
            </td>
            <td style={{ ...num, background: '#f1f5f9', fontWeight: 800 }}>{formatVND(total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
};
