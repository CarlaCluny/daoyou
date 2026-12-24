import { describe, expect, it } from 'vitest';

import {
  attachmentsToResourceOperations,
  MailAttachmentsSchema,
  summarizeMailAttachments,
} from './attachments.js';
import {
  MailRewardSelectionsSchema,
  RewardSelectionsSchema,
  rewardAttachments,
} from '../rewards/items.js';
import { ItemLibraryMaterialPayloadSchema } from '@daoyou/game-domain/items/catalog';

describe('邮件宗门贡献奖励', () => {
  it('混合奖励保留宗门贡献并显示名称', () => {
    const attachments = rewardAttachments(
      MailRewardSelectionsSchema.parse([
        { type: 'spirit_stones', quantity: 20 },
        { type: 'sect_contribution', quantity: 50 },
      ]),
    );
    expect(MailAttachmentsSchema.parse(attachments)).toEqual(attachments);
    expect(summarizeMailAttachments(attachments)).toEqual([
      '灵石 x20',
      '宗门贡献 x50',
    ]);
  });

  it.each([0, -1, 1.5, 100_000_001, Number.NaN, Number.POSITIVE_INFINITY])(
    '拒绝非法贡献数量 %s',
    (quantity) => {
      expect(
        MailRewardSelectionsSchema.safeParse([
          { type: 'sect_contribution', quantity },
        ]).success,
      ).toBe(false);
    },
  );

  it('没有宗门结算的奖励入口不接受宗门贡献', () => {
    expect(
      RewardSelectionsSchema.safeParse([
        { type: 'sect_contribution', quantity: 50 },
      ]).success,
    ).toBe(false);
    expect(() =>
      attachmentsToResourceOperations([
        { type: 'sect_contribution', name: '宗门贡献', quantity: 50 },
      ]),
    ).toThrow('宗门贡献须通过邮件领取流程结算');
  });
});

describe('ItemLibraryMaterialPayloadSchema', () => {
  it('preserves historical spirit-seed attachment snapshots', () => {
    const payload = ItemLibraryMaterialPayloadSchema.parse({
      name: '青纹眠籽',
      type: 'seed',
      rank: '玄品',
      element: '木',
      description: '种壳中蕴着尚未定形的生机。',
      details: {
        seedSpec: {
          version: 1,
          fingerprint: 'seed-v1-example',
          plant: { seedName: '青纹眠籽' },
        },
      },
    });
    const [attachment] = MailAttachmentsSchema.parse([
      {
        type: 'material',
        name: payload.name,
        quantity: 2,
        data: { ...payload, quantity: 2 },
      },
    ]);

    expect(attachment.type).toBe('material');
    if (attachment.type !== 'material') return;
    expect(attachment.data.details).toEqual(payload.details);
    expect(attachment.data.quantity).toBe(2);
  });

  it('refuses to turn stored vault attachments into resource gains', () => {
    const [attachment] = MailAttachmentsSchema.parse([
      {
        type: 'material',
        name: '青纹眠籽',
        quantity: 1,
        data: {
          name: '青纹眠籽',
          type: 'herb',
          rank: '凡品',
          quantity: 1,
        },
      },
    ]);
    expect(() => attachmentsToResourceOperations([attachment])).toThrow(
      '旧藏宝库已停止入库',
    );
  });
});
