export type RewardSelectionDraft =
  | {
      type: 'spirit_stones';
      quantity: string;
    }
  | {
      type: 'reputation';
      quantity: string;
    }
  | { type: 'sect_contribution'; quantity: string }
  | {
      type: 'item_library';
      itemId: string;
      quantity: string;
    };

export function createSpiritStoneDraft(): RewardSelectionDraft {
  return {
    type: 'spirit_stones',
    quantity: '1',
  };
}

export function createReputationDraft(): RewardSelectionDraft {
  return {
    type: 'reputation',
    quantity: '1',
  };
}

export function createSectContributionDraft(): RewardSelectionDraft {
  return { type: 'sect_contribution', quantity: '1' };
}

export function createItemLibraryItemDraft(itemId = ''): RewardSelectionDraft {
  return {
    type: 'item_library',
    itemId,
    quantity: '1',
  };
}

export function parseRewardSelectionDrafts(
  drafts: RewardSelectionDraft[],
  options?: {
    allowEmpty?: boolean;
    allowSectContribution?: boolean;
  },
) {
  if (drafts.length === 0) {
    if (options?.allowEmpty) {
      return [];
    }
    throw new Error('至少选择一项奖励');
  }

  return drafts.map((draft, index) => {
    const quantity = Number(draft.quantity.trim());
    if (
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      quantity > 100000000
    ) {
      throw new Error(`第 ${index + 1} 项奖励数量须为 1 到 100000000 的整数`);
    }

    if (draft.type === 'spirit_stones') {
      return {
        type: 'spirit_stones' as const,
        quantity,
      };
    }

    if (draft.type === 'reputation') {
      return {
        type: 'reputation' as const,
        quantity,
      };
    }

    if (draft.type === 'sect_contribution' && !options?.allowSectContribution)
      throw new Error('此处不支持宗门贡献奖励');
    if (draft.type === 'sect_contribution')
      return { type: 'sect_contribution' as const, quantity };

    if (!draft.itemId) {
      throw new Error(`第 ${index + 1} 项奖励未选择道具库道具`);
    }

    return {
      type: 'item_library' as const,
      itemId: draft.itemId,
      quantity,
    };
  });
}
