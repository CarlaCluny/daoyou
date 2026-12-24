import { TIANLING_MAP_NODE_ID } from '@daoyou/game-content/secret-realms';
import { describe, expect, it } from 'vitest';
import { getAtlasLocations } from './mapAtlas.js';
import {
  ATLAS_CATEGORY_IDS,
  getAtlasCategory,
  matchesAtlasCategories,
  parseAtlasCategories,
} from './mapAtlasCategories.js';

describe('atlas single-purpose locations', () => {
  it('assigns exactly one purpose to every location, with no overlapping gameplay configuration', () => {
    const nodes = getAtlasLocations();
    for (const node of nodes) {
      expect(
        ATLAS_CATEGORY_IDS.filter((category) =>
          matchesAtlasCategories(node, [category]),
        ),
        node.id,
      ).toHaveLength(1);
      expect(matchesAtlasCategories(node, [])).toBe(true);
      const functions =
        'sect_id' in node
          ? [true]
          : [
              !!node.wild_encounter_id,
              !!node.dungeon_config,
              'market_config' in node && !!node.market_config?.enabled,
            ];
      expect(functions.filter(Boolean).length, node.id).toBeLessThanOrEqual(1);
    }
  });

  it('天灵秘境归入秘境筛选，不算野外栖息地', () => {
    const entrance = getAtlasLocations().find(
      (node) => node.id === TIANLING_MAP_NODE_ID,
    )!;
    expect(getAtlasCategory(entrance)).toBe('dungeon');
    expect(matchesAtlasCategories(entrance, ['wild', 'dungeon'])).toBe(true);
    expect(
      matchesAtlasCategories(entrance, ['wild', 'market', 'sect', 'landmark']),
    ).toBe(false);
  });

  it('canonicalizes URL filters and safely ignores removed categories', () => {
    expect(parseAtlasCategories('dungeon,wild,wild,city')).toEqual([
      'wild',
      'dungeon',
    ]);
    for (const value of [null, '', 'all', 'unknown', 'city'])
      expect(parseAtlasCategories(value)).toEqual([]);
  });
});
