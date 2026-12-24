import { TIANLING_MAP_NODE_ID } from '@daoyou/game-content/secret-realms';
import {
  getAllMapNodes,
  getMapAreaContent,
  getMapNode,
  getSectLandmarkBySectId,
} from '@daoyou/game-content/world/map';
import { describe, expect, it } from 'vitest';
import {
  getAtlasAreaLocations,
  getAtlasRegion,
  TIANNAN_ANCHORS,
} from './mapAtlas.js';

describe('world atlas location coverage', () => {
  it('opens 大雷音宗 in the Tiannan atlas under the Taiyue Mountains', () => {
    const landmark = getSectLandmarkBySectId('daleiyin')!;
    expect(getAtlasRegion(landmark)?.id).toBe('tiannan');
    expect(getAtlasAreaLocations('TN_YUE_01')).toContainEqual(landmark);
    expect(getAtlasAreaLocations('DJ_SOUTH_01')).not.toContainEqual(landmark);
    expect(TIANNAN_ANCHORS[landmark.id]).toBeDefined();
  });

  it('天灵秘境入口保留在天南越国，且不压住邻近标记', () => {
    const entrance = getMapNode(TIANLING_MAP_NODE_ID)!;
    expect(entrance).toMatchObject({
      name: '天灵秘境',
      dungeon_config: { difficulty: 'normal' },
    });
    expect(getAtlasRegion(entrance)?.id).toBe('tiannan');
    const anchor = TIANNAN_ANCHORS[TIANLING_MAP_NODE_ID];
    expect(anchor).toBeDefined();
    for (const [id, point] of Object.entries(TIANNAN_ANCHORS)) {
      if (id === TIANLING_MAP_NODE_ID) continue;
      expect(
        Math.hypot(anchor[0] - point[0], anchor[1] - point[1]),
        id,
      ).toBeGreaterThan(0.04);
    }
  });

  it('resolves authored places, interactions and anchors inside their area', () => {
    for (const area of getAllMapNodes()) {
      const content = getMapAreaContent(area.id);
      if (!content) continue;
      const locationIds = new Set(
        [area, ...getAtlasAreaLocations(area.id)].map(({ id }) => id),
      );
      for (const place of content.places) {
        expect(locationIds.has(place.id)).toBe(false);
        locationIds.add(place.id);
        if (place.scene) {
          const interactions = [
            ...place.scene.npcs,
            ...(place.scene.facilities ?? []),
          ];
          expect(new Set(interactions.map(({ id }) => id)).size).toBe(
            interactions.length,
          );
        }
      }
      for (const [id, [x, y]] of Object.entries(
        content.artwork?.anchors ?? {},
      )) {
        expect(locationIds.has(id), id).toBe(true);
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThan(1);
        expect(y).toBeGreaterThan(0);
        expect(y).toBeLessThan(1);
      }
    }
  });
});
