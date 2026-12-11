import { getOwnerToken } from '../utils/recentGroups.js';

const API_BASE = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : '/api';

interface RequestOptions extends RequestInit {
  groupCode?: string;
  memberId?: string;
  /** Gửi kèm mã chủ nhóm (nếu thiết bị này là thiết bị đã tạo nhóm) */
  asOwner?: boolean;
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestOptions = {}
): Promise<{ success: boolean; data?: T; error?: string; message?: string; status?: number; code?: string }> {
  const { groupCode, memberId, asOwner, headers: customHeaders, ...rest } = options;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(customHeaders as Record<string, string>)
  };

  if (groupCode) {
    headers['X-Group-Code'] = groupCode;
  }
  if (memberId) {
    headers['X-Member-Id'] = memberId;
  }
  if (asOwner && groupCode) {
    const ownerToken = getOwnerToken(groupCode);
    if (ownerToken) headers['X-Owner-Token'] = ownerToken;
  }

  try {
    const res = await fetch(`${API_BASE}${path}`, {
      headers,
      ...rest
    });

    const json = await res.json().catch(() => ({ success: false, error: `Lỗi máy chủ (${res.status})` }));
    return { ...json, status: res.status };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Mất kết nối máy chủ'
    };
  }
}

export const api = {
  // Groups
  createGroup: (data: { name: string; description?: string; initialMembers: string[] }) =>
    apiRequest('/groups', { method: 'POST', body: JSON.stringify(data) }),

  // Xóa nhóm vĩnh viễn (chỉ thiết bị giữ mã chủ nhóm)
  deleteGroup: (groupCode: string, ownerToken: string, confirmName: string) =>
    apiRequest(`/groups/${groupCode}`, {
      method: 'DELETE',
      groupCode,
      headers: { 'X-Owner-Token': ownerToken },
      body: JSON.stringify({ confirmName })
    }),

  getGroup: (groupCode: string) =>
    apiRequest(`/groups/${groupCode}`, { groupCode }),

  // Đồng bộ toàn bộ dữ liệu chỉ trong 1 request duy nhất (giảm 85% tải Cloudflare Free)
  getGroupSync: (groupCode: string, memberId?: string | null) => {
    const query = memberId ? `?memberId=${encodeURIComponent(memberId)}` : '';
    return apiRequest(`/groups/${groupCode}/sync${query}`, { groupCode, memberId: memberId || undefined });
  },

  joinGroup: (groupCode: string, memberId: string, deviceInfo?: string) =>
    apiRequest(`/groups/${groupCode}/join`, {
      method: 'POST',
      groupCode,
      body: JSON.stringify({ memberId, deviceInfo })
    }),

  updateGroupSettings: (groupCode: string, settings: any) =>
    apiRequest(`/groups/${groupCode}/settings`, {
      method: 'PATCH',
      groupCode,
      body: JSON.stringify(settings)
    }),

  // Members
  getMembers: (groupCode: string) =>
    apiRequest(`/groups/${groupCode}/members`, { groupCode }),

  addMember: (groupCode: string, name: string) =>
    apiRequest(`/groups/${groupCode}/members`, {
      method: 'POST',
      groupCode,
      body: JSON.stringify({ name })
    }),

  updateMember: (
    groupCode: string,
    memberId: string,
    data: { name?: string; status?: string; avatarUrl?: string | null }
  ) =>
    apiRequest(`/groups/${groupCode}/members/${memberId}`, {
      method: 'PATCH',
      groupCode,
      body: JSON.stringify(data)
    }),

  saveMemberBank: (groupCode: string, memberId: string, bankData: any) =>
    apiRequest(`/groups/${groupCode}/members/${memberId}/bank`, {
      method: 'POST',
      groupCode,
      body: JSON.stringify(bankData)
    }),

  deleteMemberBank: (groupCode: string, memberId: string) =>
    apiRequest(`/groups/${groupCode}/members/${memberId}/bank`, { method: 'DELETE', groupCode }),

  // Xóa thành viên khỏi nhóm (chỉ chủ nhóm)
  removeMember: (groupCode: string, memberId: string, actorMemberId?: string | null) =>
    apiRequest(`/groups/${groupCode}/members/${memberId}`, {
      method: 'DELETE',
      groupCode,
      memberId: actorMemberId || undefined,
      asOwner: true
    }),

  // Activities & Expenses
  getActivities: (groupCode: string) =>
    apiRequest(`/groups/${groupCode}/activities`, { groupCode }),

  getActivityDetail: (groupCode: string, activityId: string) =>
    apiRequest(`/groups/${groupCode}/activities/${activityId}`, { groupCode }),

  createActivity: (groupCode: string, memberId: string, data: any) =>
    apiRequest(`/groups/${groupCode}/activities`, {
      method: 'POST',
      groupCode,
      memberId,
      body: JSON.stringify(data)
    }),

  updateActivity: (groupCode: string, memberId: string, activityId: string, data: any) =>
    apiRequest(`/groups/${groupCode}/activities/${activityId}`, {
      method: 'PATCH',
      groupCode,
      memberId,
      asOwner: true,
      body: JSON.stringify(data)
    }),

  cancelActivity: (groupCode: string, memberId: string, activityId: string, reason: string) =>
    apiRequest(`/groups/${groupCode}/activities/${activityId}/cancel`, {
      method: 'POST',
      groupCode,
      memberId,
      asOwner: true,
      body: JSON.stringify({ reason })
    }),

  // Debts
  getDebts: (groupCode: string) =>
    apiRequest(`/groups/${groupCode}/debts`, { groupCode }),

  importInitialDebts: (groupCode: string, memberId: string, debts: any[]) =>
    apiRequest(`/groups/${groupCode}/debts/initial`, {
      method: 'POST',
      groupCode,
      memberId,
      body: JSON.stringify({ debts })
    }),

  // Payments
  getPayments: (groupCode: string) =>
    apiRequest(`/groups/${groupCode}/payments`, { groupCode }),

  createPayment: (groupCode: string, memberId: string, data: any) =>
    apiRequest(`/groups/${groupCode}/payments`, {
      method: 'POST',
      groupCode,
      memberId,
      body: JSON.stringify(data)
    }),

  confirmPayment: (groupCode: string, memberId: string, paymentId: string) =>
    apiRequest(`/groups/${groupCode}/payments/${paymentId}/confirm`, {
      method: 'POST',
      groupCode,
      memberId,
      asOwner: true
    }),

  rejectPayment: (groupCode: string, memberId: string, paymentId: string, reason: string) =>
    apiRequest(`/groups/${groupCode}/payments/${paymentId}/reject`, {
      method: 'POST',
      groupCode,
      memberId,
      asOwner: true,
      body: JSON.stringify({ reason })
    }),

  // Người được nợ tự ghi nhận đã nhận tiền (trả ngoài app / quên báo trả)
  recordReceived: (
    groupCode: string,
    memberId: string,
    data: { debtorMemberId: string; creditorMemberId?: string; amount: number; note?: string; idempotencyKey: string }
  ) =>
    apiRequest(`/groups/${groupCode}/payments/record-received`, {
      method: 'POST',
      groupCode,
      memberId: memberId || undefined,
      asOwner: Boolean(data.creditorMemberId),
      body: JSON.stringify(data)
    }),

  cancelPayment: (groupCode: string, memberId: string, paymentId: string) =>
    apiRequest(`/groups/${groupCode}/payments/${paymentId}/cancel`, {
      method: 'POST',
      groupCode,
      memberId
    }),

  // Dashboard
  getDashboard: (groupCode: string, memberId?: string) =>
    apiRequest(`/groups/${groupCode}/dashboard`, { groupCode, memberId }),

  // History
  getHistory: (groupCode: string, query?: Record<string, string>) => {
    const qStr = query ? '?' + new URLSearchParams(query).toString() : '';
    return apiRequest(`/groups/${groupCode}/history${qStr}`, { groupCode });
  },

  // Notifications
  getNotifications: (groupCode: string, memberId?: string) =>
    apiRequest(`/groups/${groupCode}/notifications`, { groupCode, memberId }),

  markAllNotificationsRead: (groupCode: string, memberId?: string) =>
    apiRequest(`/groups/${groupCode}/notifications/read-all`, {
      method: 'POST',
      groupCode,
      memberId
    }),

  // Export
  getExportData: (groupCode: string) =>
    apiRequest(`/groups/${groupCode}/export/data`, { groupCode })
};
