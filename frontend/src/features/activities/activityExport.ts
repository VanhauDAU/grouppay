import { formatDateTime } from '../../utils/format.js';

export interface ExportMember {
  id: string;
  name: string;
}

export interface ExportExpense {
  id: string;
  activity_id: string;
  title: string;
  amount: number;
  split_type: string;
}

/** Chuyển Date -> giá trị cho <input type="datetime-local"> (giờ địa phương). */
export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Mốc bắt đầu (ms) từ giá trị datetime-local; null nếu trống. */
export function parseFrom(value: string): number | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  return isNaN(t) ? null : t;
}

/** Mốc kết thúc (ms), tính trọn phút đã chọn; null nếu trống. */
export function parseTo(value: string): number | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  return isNaN(t) ? null : t + 59_999;
}

export function payerNames(act: any, members: ExportMember[]): string {
  const ids: string[] = act.payer_ids ? String(act.payer_ids).split(',').filter(Boolean) : [];
  return ids.map((id) => members.find((m) => m.id === id)?.name || 'Không rõ').join(', ');
}

export const statusLabel = (status: string) => (status === 'CANCELLED' ? 'Đã hủy' : 'Hiệu lực');

const SPLIT_LABEL: Record<string, string> = {
  EQUAL: 'Chia đều',
  EXACT: 'Số tiền cụ thể'
};
export const splitLabel = (t: string) => SPLIT_LABEL[t] || t;

export function rangeLabel(from: string, to: string): string {
  if (!from && !to) return 'Toàn bộ thời gian';
  const f = from ? formatDateTime(new Date(from).toISOString()) : '…';
  const t = to ? formatDateTime(new Date(to).toISOString()) : '…';
  return `${f} → ${t}`;
}

function safeFilePart(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

/** Xuất file Excel gồm 2 sheet: danh sách hoạt động và chi tiết từng khoản chi. */
export async function exportActivitiesXlsx(opts: {
  groupName?: string;
  activities: any[];
  expenses: ExportExpense[];
  members: ExportMember[];
  from: string;
  to: string;
}) {
  const XLSX = await import('xlsx');
  const { groupName, activities, expenses, members, from, to } = opts;

  const activeTotal = activities
    .filter((a) => a.status !== 'CANCELLED')
    .reduce((s, a) => s + (Number(a.total_amount) || 0), 0);

  const header = [
    [`Danh sách khoản chi${groupName ? ` – ${groupName}` : ''}`],
    [`Khoảng thời gian: ${rangeLabel(from, to)}`],
    [`Xuất lúc: ${formatDateTime(new Date().toISOString())}`],
    []
  ];

  const summaryRows = activities.map((a, i) => [
    i + 1,
    formatDateTime(a.occurred_at),
    a.title,
    Number(a.expense_count) || 0,
    payerNames(a, members),
    Number(a.total_amount) || 0,
    statusLabel(a.status)
  ]);

  const sheet1 = XLSX.utils.aoa_to_sheet([
    ...header,
    ['STT', 'Thời gian', 'Hoạt động', 'Số khoản', 'Người trả', 'Tổng tiền (đ)', 'Trạng thái'],
    ...summaryRows,
    [],
    ['', '', 'Tổng (không tính đã hủy)', '', '', activeTotal, '']
  ]);
  sheet1['!cols'] = [{ wch: 5 }, { wch: 18 }, { wch: 32 }, { wch: 9 }, { wch: 28 }, { wch: 15 }, { wch: 11 }];

  const byActivity = new Map<string, ExportExpense[]>();
  for (const e of expenses) {
    const list = byActivity.get(e.activity_id) || [];
    list.push(e);
    byActivity.set(e.activity_id, list);
  }
  const detailRows: any[][] = [];
  for (const a of activities) {
    for (const e of byActivity.get(a.id) || []) {
      detailRows.push([
        formatDateTime(a.occurred_at),
        a.title,
        e.title,
        splitLabel(e.split_type),
        Number(e.amount) || 0,
        statusLabel(a.status)
      ]);
    }
  }
  const sheet2 = XLSX.utils.aoa_to_sheet([
    ...header,
    ['Thời gian', 'Hoạt động', 'Khoản chi', 'Cách chia', 'Số tiền (đ)', 'Trạng thái'],
    ...detailRows
  ]);
  sheet2['!cols'] = [{ wch: 18 }, { wch: 28 }, { wch: 28 }, { wch: 15 }, { wch: 15 }, { wch: 11 }];

  // Định dạng số tiền có dấu phân cách nghìn
  for (const [ws, col] of [
    [sheet1, 5],
    [sheet2, 4]
  ] as const) {
    const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
    for (let r = header.length + 1; r <= range.e.r; r++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c: col })];
      if (cell && cell.t === 'n') cell.z = '#,##0';
    }
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet1, 'Hoạt động');
  XLSX.utils.book_append_sheet(wb, sheet2, 'Chi tiết khoản chi');

  const stamp = toLocalInput(new Date()).replace(/[-:T]/g, '').slice(0, 12);
  const name = `khoan-chi${groupName ? '-' + safeFilePart(groupName) : ''}-${stamp}.xlsx`;
  XLSX.writeFile(wb, name);
}
