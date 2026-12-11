import { Hono } from 'hono';
import { nanoid } from 'nanoid';
import { CreateMemberSchema, UpdateMemberSchema, BankAccountSchema } from '@tinhtien/shared';
import type { AppEnv } from '../../middleware/groupAuth.js';
import { requireGroup, isGroupOwner } from '../../middleware/groupAuth.js';
import { getDb } from '../../db/db.js';
import { broadcastGroupEvent, logAudit, auditStatement, notificationStatement } from '../../services/realtime.js';

export const membersRouter = new Hono<AppEnv>();

// Danh sách thành viên kèm thông tin ngân hàng
membersRouter.get('/:groupCode/members', requireGroup, async (c) => {
  const group = c.get('group');
  const db = getDb(c.env);

  const members = await db.queryAll<{
    id: string;
    group_id: string;
    name: string;
    avatar_url: string | null;
    status: string;
    created_at: string;
    bank_bin: string | null;
    bank_code: string | null;
    bank_name: string | null;
    account_number: string | null;
    account_holder: string | null;
    is_qr_enabled: number | null;
  }>(
    `SELECT m.id, m.group_id, m.name, m.avatar_url, m.status, m.created_at,
            b.bank_bin, b.bank_code, b.bank_name, b.account_number, b.account_holder, b.is_qr_enabled
     FROM members m
     LEFT JOIN bank_accounts b ON b.member_id = m.id
     WHERE m.group_id = ?
     ORDER BY m.created_at ASC`,
    [group.id]
  );

  const formatted = members.map((m) => ({
    id: m.id,
    groupId: m.group_id,
    name: m.name,
    avatarUrl: m.avatar_url,
    status: m.status,
    createdAt: m.created_at,
    bankAccount: m.account_number
      ? {
          bankBin: m.bank_bin,
          bankCode: m.bank_code,
          bankName: m.bank_name,
          accountNumber: m.account_number,
          accountHolder: m.account_holder,
          isQrEnabled: Boolean(m.is_qr_enabled)
        }
      : null
  }));

  return c.json({ success: true, data: formatted });
});

// Thêm thành viên mới (BR-05)
membersRouter.post('/:groupCode/members', requireGroup, async (c) => {
  const group = c.get('group');
  const body = await c.req.json();
  const parsed = CreateMemberSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
  }

  const { name, avatarUrl } = parsed.data;
  const db = getDb(c.env);
  const memberId = nanoid();
  const now = new Date().toISOString();

  await db.execute(
    `INSERT INTO members (id, group_id, name, avatar_url, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)`,
    [memberId, group.id, name, avatarUrl || null, now, now]
  );

  await db.batch([
    auditStatement(db, group.id, c.get('currentMember')?.id, 'MEMBER_ADDED', 'member', memberId, { name }),
    notificationStatement(db, group.id, null, 'MEMBER_ADDED', 'Thành viên mới', `${name} đã được thêm vào nhóm.`)
  ]);
  await broadcastGroupEvent(c.env, group.id, 'member.created', memberId, c.get('currentMember')?.id, { name });

  return c.json({
    success: true,
    data: {
      id: memberId,
      groupId: group.id,
      name,
      avatarUrl,
      status: 'ACTIVE',
      createdAt: now
    }
  });
});

// Cập nhật tên hoặc trạng thái thành viên (BR-02, BR-03, BR-04)
membersRouter.patch('/:groupCode/members/:memberId', requireGroup, async (c) => {
  const group = c.get('group');
  const memberId = c.req.param('memberId');
  const body = await c.req.json();
  const parsed = UpdateMemberSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
  }

  const db = getDb(c.env);
  const member = await db.queryFirst<{ id: string; name: string; status: string }>(
    `SELECT id, name, status FROM members WHERE id = ? AND group_id = ?`,
    [memberId, group.id]
  );

  if (!member) {
    return c.json({ success: false, error: 'Thành viên không tồn tại' }, 404);
  }

  const { name, status, avatarUrl } = parsed.data;
  const now = new Date().toISOString();

  await db.execute(
    `UPDATE members
     SET name = COALESCE(?, name),
         avatar_url = CASE WHEN ? = 1 THEN ? ELSE avatar_url END,
         status = COALESCE(?, status),
         updated_at = ?
     WHERE id = ?`,
    [
      name || null,
      avatarUrl !== undefined ? 1 : 0,
      avatarUrl || null,
      status || null,
      now,
      memberId
    ]
  );

  // Không gửi avatarUrl (có thể là ảnh base64 ~200KB) qua WebSocket / audit log
  await logAudit(c.env, group.id, c.get('currentMember')?.id, 'MEMBER_UPDATED', 'member', memberId, {
    old: { name: member.name, status: member.status },
    new: { name: name || member.name, status: status || member.status, avatarChanged: avatarUrl !== undefined }
  });
  await broadcastGroupEvent(c.env, group.id, 'member.updated', memberId, c.get('currentMember')?.id, { name, status });

  return c.json({ success: true, message: 'Cập nhật thành viên thành công' });
});

// Cấu hình tài khoản ngân hàng để nhận VietQR
membersRouter.post('/:groupCode/members/:memberId/bank', requireGroup, async (c) => {
  const group = c.get('group');
  const memberId = c.req.param('memberId');
  const body = await c.req.json();
  const parsed = BankAccountSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
  }

  const db = getDb(c.env);
  const now = new Date().toISOString();
  const { bankBin, bankCode, bankName, accountNumber, accountHolder, isQrEnabled } = parsed.data;

  const member = await db.queryFirst<{ id: string }>(`SELECT id FROM members WHERE id = ? AND group_id = ?`, [
    memberId,
    group.id
  ]);
  if (!member) {
    return c.json({ success: false, error: 'Thành viên không tồn tại' }, 404);
  }

  const existing = await db.queryFirst<{ id: string }>(`SELECT id FROM bank_accounts WHERE member_id = ?`, [
    memberId
  ]);

  if (existing) {
    await db.execute(
      `UPDATE bank_accounts
       SET bank_bin = ?, bank_code = ?, bank_name = ?, account_number = ?, account_holder = ?, is_qr_enabled = ?, updated_at = ?
       WHERE member_id = ?`,
      [bankBin, bankCode, bankName, accountNumber, accountHolder, isQrEnabled ? 1 : 0, now, memberId]
    );
  } else {
    await db.execute(
      `INSERT INTO bank_accounts (id, member_id, bank_bin, bank_code, bank_name, account_number, account_holder, is_qr_enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [nanoid(), memberId, bankBin, bankCode, bankName, accountNumber, accountHolder, isQrEnabled ? 1 : 0, now, now]
    );
  }

  await broadcastGroupEvent(c.env, group.id, 'member.updated', memberId, c.get('currentMember')?.id, { bank: true });

  return c.json({ success: true, message: 'Cấu hình tài khoản ngân hàng thành công' });
});

// Xóa tài khoản ngân hàng (tắt VietQR) của thành viên
membersRouter.delete('/:groupCode/members/:memberId/bank', requireGroup, async (c) => {
  const group = c.get('group');
  const memberId = c.req.param('memberId');
  const db = getDb(c.env);
  const member = await db.queryFirst<{ id: string }>(`SELECT id FROM members WHERE id = ? AND group_id = ?`, [
    memberId,
    group.id
  ]);
  if (!member) return c.json({ success: false, error: 'Thành viên không tồn tại' }, 404);

  await db.execute(`DELETE FROM bank_accounts WHERE member_id = ?`, [memberId]);
  await broadcastGroupEvent(c.env, group.id, 'member.updated', memberId, c.get('currentMember')?.id, { bank: false });
  return c.json({ success: true, message: 'Đã xóa tài khoản ngân hàng' });
});

/**
 * Xóa thành viên khỏi nhóm — CHỈ chủ nhóm (thiết bị giữ mã chủ nhóm).
 * - Còn công nợ ròng với bất kỳ ai, hoặc còn giao dịch chờ xác nhận -> không cho xóa (tránh mất tiền).
 * - Chưa từng phát sinh dữ liệu -> xóa hẳn.
 * - Đã có lịch sử (khoản chi, nợ đã trả...) -> chuyển REMOVED: ẩn khỏi nhóm nhưng giữ nguyên lịch sử.
 */
membersRouter.delete('/:groupCode/members/:memberId', requireGroup, async (c) => {
  const group = c.get('group');
  const memberId = c.req.param('memberId');
  if (!isGroupOwner(c)) {
    return c.json({ success: false, error: 'Chỉ người tạo nhóm (trên thiết bị đã tạo nhóm) mới được xóa thành viên' }, 403);
  }

  const db = getDb(c.env);
  const member = await db.queryFirst<{ id: string; name: string; status: string }>(
    `SELECT id, name, status FROM members WHERE id = ? AND group_id = ?`,
    [memberId, group.id]
  );
  if (!member || member.status === 'REMOVED') {
    return c.json({ success: false, error: 'Thành viên không tồn tại' }, 404);
  }

  const [obligations, pending, history] = await Promise.all([
    db.queryAll<{ debtor_member_id: string; creditor_member_id: string; remaining: number }>(
      `SELECT debtor_member_id, creditor_member_id, (original_amount - settled_amount) AS remaining
       FROM debt_obligations
       WHERE group_id = ? AND status = 'ACTIVE' AND (debtor_member_id = ? OR creditor_member_id = ?)`,
      [group.id, memberId, memberId]
    ),
    db.queryFirst<{ n: number }>(
      `SELECT COUNT(*) AS n FROM payments p
       WHERE p.group_id = ? AND p.status = 'PENDING_CONFIRMATION'
         AND (p.payer_member_id = ? OR EXISTS (
           SELECT 1 FROM payment_allocations pa WHERE pa.payment_id = p.id AND pa.recipient_member_id = ?))`,
      [group.id, memberId, memberId]
    ),
    db.queryFirst<{ n: number }>(
      `SELECT
         (SELECT COUNT(*) FROM debt_obligations WHERE group_id = ? AND (debtor_member_id = ? OR creditor_member_id = ?)) +
         (SELECT COUNT(*) FROM payments WHERE group_id = ? AND payer_member_id = ?) +
         (SELECT COUNT(*) FROM payment_allocations WHERE recipient_member_id = ?) +
         (SELECT COUNT(*) FROM expense_payers WHERE member_id = ?) +
         (SELECT COUNT(*) FROM expense_splits WHERE member_id = ?) +
         (SELECT COUNT(*) FROM activities WHERE group_id = ? AND created_by_member_id = ?) AS n`,
      [group.id, memberId, memberId, group.id, memberId, memberId, memberId, memberId, group.id, memberId]
    )
  ]);

  // Bù trừ theo từng người: chỉ chặn khi còn nợ ròng thật sự
  const net = new Map<string, number>();
  for (const ob of obligations) {
    if (ob.remaining <= 0) continue;
    const other = ob.debtor_member_id === memberId ? ob.creditor_member_id : ob.debtor_member_id;
    const sign = ob.debtor_member_id === memberId ? 1 : -1;
    net.set(other, (net.get(other) || 0) + sign * ob.remaining);
  }
  const outstanding = [...net.values()].reduce((sum, v) => sum + Math.abs(v), 0);
  if (outstanding > 0) {
    return c.json(
      {
        success: false,
        code: 'HAS_DEBTS',
        error: `${member.name} vẫn còn công nợ ${outstanding.toLocaleString('vi-VN')}đ chưa thanh toán. Hãy xác nhận trả hết nợ trước khi xóa.`
      },
      409
    );
  }
  if ((pending?.n || 0) > 0) {
    return c.json(
      { success: false, code: 'HAS_PENDING', error: `${member.name} còn giao dịch đang chờ xác nhận. Hãy xử lý trước khi xóa.` },
      409
    );
  }

  const now = new Date().toISOString();
  const hardDelete = (history?.n || 0) === 0;
  const statements = hardDelete
    ? [
        db.prepare(`DELETE FROM bank_accounts WHERE member_id = ?`, [memberId]),
        db.prepare(`DELETE FROM member_sessions WHERE member_id = ?`, [memberId]),
        db.prepare(`DELETE FROM push_subscriptions WHERE member_id = ?`, [memberId]),
        db.prepare(`DELETE FROM notifications WHERE group_id = ? AND target_member_id = ?`, [group.id, memberId]),
        db.prepare(`DELETE FROM members WHERE id = ? AND group_id = ?`, [memberId, group.id])
      ]
    : [
        db.prepare(`UPDATE members SET status = 'REMOVED', updated_at = ? WHERE id = ? AND group_id = ?`, [now, memberId, group.id]),
        db.prepare(`DELETE FROM member_sessions WHERE member_id = ?`, [memberId]),
        db.prepare(`DELETE FROM push_subscriptions WHERE member_id = ?`, [memberId])
      ];
  statements.push(
    auditStatement(db, group.id, c.get('currentMember')?.id, 'MEMBER_REMOVED', 'member', memberId, {
      name: member.name,
      hardDelete
    }),
    notificationStatement(db, group.id, null, 'MEMBER_REMOVED', 'Thành viên rời nhóm', `${member.name} đã được xóa khỏi nhóm.`)
  );

  const ok = await db.batch(statements);
  if (!ok) return c.json({ success: false, error: 'Không thể xóa thành viên, vui lòng thử lại' }, 500);

  await broadcastGroupEvent(c.env, group.id, 'member.removed', memberId, c.get('currentMember')?.id, { name: member.name });
  return c.json({ success: true, message: `Đã xóa ${member.name} khỏi nhóm`, data: { hardDelete } });
});
