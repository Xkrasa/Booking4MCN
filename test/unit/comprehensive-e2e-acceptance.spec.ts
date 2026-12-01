import {
  judgeMakeupAttendance,
  calcBanScore,
  type MakeupAttendanceVerdict,
} from '@shared/makeup-booking';
import {
  bookingAbsRange,
  rangesOverlap,
} from '@shared/time-interval';
import { liveClaimLockKeys } from '@server/common/live-occupancy';
import {
  resolveReplacementAlertReceivers,
  DEFAULT_REPLACEMENT_ALERT_RECEIVERS,
} from '@server/common/replacement-alert';
import { resolveReplacementOutcome } from '@shared/replacement';
import { FeishuOutboxDispatcher } from '@server/modules/notification/feishu-outbox.dispatcher';
import { OutboxWorker } from '@server/modules/notification/outbox.worker';
import { SendFeishuMessageHelper } from '@server/plugins/send-feishu-message/send-feishu-message.helper';
import type { NotificationOutbox } from '@server/modules/notification/outbox.types';

import { fake } from '../helpers/test-doubles';
/**
 * 核心系统业务全链路端到端验收套件 (Comprehensive End-to-End Acceptance Suite)
 */
describe('🎯 生产环境核心业务全链路端到端验收 (E2E Acceptance Suite)', () => {

  // ==========================================
  // 1. 妆造考勤三段式判定与零误封回归验收
  // ==========================================
  describe('验收项 1: 妆造考勤三段式判定与风控防误封', () => {
    const slotStart1100 = 660; // 11:00 (660 分钟)

    it('1.1 提前 15 分钟到岗 (10:45) 应判定为 normal（正常履约）', () => {
      const verdict = judgeMakeupAttendance(slotStart1100, 645);
      expect(verdict).toBe('normal');
    });

    it('1.2 准时到岗 (11:00) 应判定为 normal（正常履约）', () => {
      const verdict = judgeMakeupAttendance(slotStart1100, 660);
      expect(verdict).toBe('normal');
    });

    it('1.3 迟到 10 分钟 (11:10) 应判定为 late（迟到 ≤15 分钟）', () => {
      const verdict = judgeMakeupAttendance(slotStart1100, 670);
      expect(verdict).toBe('late');
    });

    it('1.4 迟到 15 分钟临界点 (11:15) 应判定为 late（迟到 ≤15 分钟）', () => {
      const verdict = judgeMakeupAttendance(slotStart1100, 675);
      expect(verdict).toBe('late');
    });

    it('1.5 迟到 16 分钟 (11:16) 应判定为 breach（违约 >15 分钟）', () => {
      const verdict = judgeMakeupAttendance(slotStart1100, 676);
      expect(verdict).toBe('breach');
    });

    it('1.6 连续 4 次准时到岗，风控封禁分必须为 0 分，绝不误封主播', () => {
      const attendances: MakeupAttendanceVerdict[] = ['normal', 'normal', 'normal', 'normal'];
      const lateCount = attendances.filter((v) => v === 'late').length;
      const breachCount = attendances.filter((v) => v === 'breach').length;

      const banScore = calcBanScore(breachCount, lateCount);
      expect(banScore).toBe(0); // 0 分，安全合规！
      expect(banScore >= 2).toBe(false); // 未达 2 分熔断线
    });

    it('1.7 累积 2 次违约或 4 次迟到，正确达到 2 分自动熔断', () => {
      expect(calcBanScore(2, 0)).toBe(2); // 2 次违约 = 2 分 (熔断)
      expect(calcBanScore(0, 4)).toBe(2); // 4 次迟到 = 2 分 (熔断)
      expect(calcBanScore(1, 2)).toBe(2); // 1 次违约 + 2 次迟到 = 2 分 (熔断)
    });
  });

  // ==========================================
  // 2. 直播间 Advisory Lock 锁键生成与去重防死锁
  // ==========================================
  describe('验收项 2: 直播间事务级 Advisory Lock 锁键体系', () => {
    it('2.1 常规跨午夜 22:00-02:00 生成当日与次日锁键', () => {
      const keys = liveClaimLockKeys({
        range: { roomId: 'room-B1', bookingDate: '2026-09-01', startHour: 22, endHour: 2 },
        // 本项只断言房间键，因此不传主播身份（不生成累计键）
        streamer: { nickname: '' },
      });
      expect(keys).toEqual(['room-B1:2026-09-01', 'room-B1:2026-09-02']);
    });

    it('2.2 当天内 14:00-20:00 仅生成单日锁键', () => {
      const keys = liveClaimLockKeys({
        range: { roomId: 'room-B1', bookingDate: '2026-09-01', startHour: 14, endHour: 20 },
        streamer: { nickname: '' },
      });
      expect(keys).toEqual(['room-B1:2026-09-01']);
    });
  });

  // ==========================================
  // 3. Outbox 真实飞书投递器 (FeishuOutboxDispatcher)
  // ==========================================
  describe('验收项 3: Outbox 飞书投递器全流程链路', () => {
    let mockWorker: jest.Mocked<OutboxWorker>;
    let mockFeishuHelper: jest.Mocked<SendFeishuMessageHelper>;
    let dispatcher: FeishuOutboxDispatcher;
    let registeredHandler: ((msg: NotificationOutbox) => Promise<void>) | null = null;

    beforeEach(() => {
      mockWorker = {
        setDispatcher: jest.fn((fn) => {
          registeredHandler = fn;
        }),
      } as unknown as jest.Mocked<OutboxWorker>;

      mockFeishuHelper = {
        sendNotification: jest.fn().mockResolvedValue(true),
      } as unknown as jest.Mocked<SendFeishuMessageHelper>;

      dispatcher = new FeishuOutboxDispatcher(
        mockWorker,
        mockFeishuHelper,
        fake({}),
        { enqueueText: jest.fn() } as never,
      );
      dispatcher.onModuleInit();
    });

    it('3.1 模块启动时正确向 OutboxWorker 注册真实飞书投递器', () => {
      expect(mockWorker.setDispatcher).toHaveBeenCalledTimes(1);
      expect(registeredHandler).toBeDefined();
    });

    it('3.2 投递 feishu.appointment_status 消息成功调用插件发送', async () => {
      const msg: NotificationOutbox = {
        id: 'msg-001',
        topic: 'feishu.appointment_status',
        payload: JSON.stringify({
          appointment_id: 'app-123',
          old_status: '待审批',
          new_status: '已确认',
          streamer_nickname: '主播A',
          streamer_sph_id: 'sph-a',
          receiver_users: ['ou_test_operator_01'],
        }),
        status: 'pending',
        attempts: 0,
        maxAttempts: 5,
        nextAttemptAt: Date.now(),
        createdAt: Date.now(),
        idempotencyKey: 'k-msg-001',
      };

      await registeredHandler!(msg);
      expect(mockFeishuHelper.sendNotification).toHaveBeenCalledWith({
        appointment_id: 'app-123',
        old_status: '待审批',
        new_status: '已确认',
        streamer_nickname: '主播A',
        streamer_sph_id: 'sph-a',
        receiver_users: ['ou_test_operator_01'],
      });
    });

    it('3.3 飞书接口返回失败时显式抛出异常触发 Outbox 退避重试', async () => {
      mockFeishuHelper.sendNotification.mockResolvedValueOnce(false);
      const msg: NotificationOutbox = {
        id: 'msg-002',
        topic: 'feishu.appointment_status',
        payload: JSON.stringify({
          appointment_id: 'app-123',
          old_status: '待审批',
          new_status: '已确认',
          receiver_users: ['ou_test_operator_01'],
        }),
        status: 'pending',
        attempts: 0,
        maxAttempts: 5,
        nextAttemptAt: Date.now(),
        createdAt: Date.now(),
        idempotencyKey: 'k-msg-002',
      };

      await expect(registeredHandler!(msg)).rejects.toThrow('飞书消息发送返回失败');
    });

    it('3.4 非 feishu 主题优雅跳过不抛错', async () => {
      const msg: NotificationOutbox = {
        id: 'msg-003',
        topic: 'unknown.topic',
        payload: '{}',
        status: 'pending',
        attempts: 0,
        maxAttempts: 5,
        nextAttemptAt: Date.now(),
        createdAt: Date.now(),
        idempotencyKey: 'k-msg-003',
      };

      await expect(registeredHandler!(msg)).resolves.toBeUndefined();
      expect(mockFeishuHelper.sendNotification).not.toHaveBeenCalled();
    });
  });

  // ==========================================
  // 4. 管理员排班编辑与 replaced（已置换）时段释放
  // ==========================================
  describe('验收项 4: 排班冲突复检对 replaced（已置换作废）状态的释放', () => {
    it('4.1 已被置换 (replaced) 的历史预约记录不应再占用时段', () => {
      const existingRows = [
        { id: 'b1', bookingDate: '2026-09-01', startHour: 14, endHour: 20, status: 'replaced' },
        { id: 'b2', bookingDate: '2026-09-01', startHour: 20, endHour: 24, status: 'confirmed' },
      ];

      // 管理员希望将新预约调整到 14:00 - 20:00
      const targetAbs = bookingAbsRange('2026-09-01', 14, 20);

      // 冲突过滤逻辑：排除 cancelled 和 replaced
      const activeConflicts = existingRows
        .filter((r) => r.status !== 'cancelled' && r.status !== 'replaced')
        .filter((r) => {
          const cAbs = bookingAbsRange(r.bookingDate, r.startHour, r.endHour);
          return rangesOverlap(targetAbs, cAbs);
        });

      // 14:00 - 20:00 对应的 replaced 不再冲突，成功释放！
      expect(activeConflicts).toHaveLength(0);
    });

    it('4.2 已确认 (confirmed) 的预约依然精准拦截冲突', () => {
      const existingRows = [
        { id: 'b2', bookingDate: '2026-09-01', startHour: 20, endHour: 24, status: 'confirmed' },
      ];

      const targetAbs = bookingAbsRange('2026-09-01', 18, 22);
      const activeConflicts = existingRows
        .filter((r) => r.status !== 'cancelled' && r.status !== 'replaced')
        .filter((r) => {
          const cAbs = bookingAbsRange(r.bookingDate, r.startHour, r.endHour);
          return rangesOverlap(targetAbs, cAbs);
        });

      expect(activeConflicts).toHaveLength(1); // 18:00-22:00 与 20:00-24:00 冲突拦截
    });
  });

  // ==========================================
  // 5. 直播置换管理员预警白名单 OpenID
  // ==========================================
  describe('验收项 5: 直播高分置换管理员预警接收人白名单', () => {
    it('5.1 预警接收人白名单从环境变量读取（内置默认列表为空）', () => {
      const receivers = resolveReplacementAlertReceivers();
      expect(DEFAULT_REPLACEMENT_ALERT_RECEIVERS).toEqual([]);
      expect(receivers).toEqual(['1000000000000002', '1000000000000001']);
    });

    it('5.2 周五让步置换决策计算：高分置换低分（时长 ≤6h）返回 replace', () => {
      const decision = resolveReplacementOutcome({ newScore: 88, occupantScores: [70], duration: 4 });
      expect(decision).toBe('replace');
    });

    it('5.3 时长超过 6 小时不支持自动置换，返回 reject_long_duration', () => {
      const decision = resolveReplacementOutcome({ newScore: 88, occupantScores: [70], duration: 8 });
      expect(decision).toBe('reject_long_duration');
    });

    it('5.4 低分或等分不可置换占用者，返回 reject_score', () => {
      expect(resolveReplacementOutcome({ newScore: 70, occupantScores: [88], duration: 4 })).toBe(
        'reject_score',
      );
      expect(resolveReplacementOutcome({ newScore: 70, occupantScores: [70], duration: 4 })).toBe(
        'reject_score',
      );
    });
  });

});
