import type { CombatV6TrainingPlayerInput } from '@daoyou/game-domain/combat';
import { matchSecretRealmEncounters } from '@daoyou/game-rules/secret-realms/combat';
import { parentPort } from 'node:worker_threads';

if (!parentPort) throw new Error('秘境匹配只能在工作线程中运行');
const port = parentPort;

port.on(
  'message',
  (task: { id: string; player: CombatV6TrainingPlayerInput; seed: string }) => {
    try {
      const result = matchSecretRealmEncounters(task.player, task.seed);
      port.postMessage({ id: task.id, ok: true, result });
    } catch (error) {
      port.postMessage({
        id: task.id,
        ok: false,
        error:
          error instanceof Error ? error.message : '秘境匹配失败，请稍后重试。',
      });
    }
  },
);
port.postMessage({ type: 'ready' });
