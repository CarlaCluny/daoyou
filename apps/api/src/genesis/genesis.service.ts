import {
  CHARACTER_GENERATION_LIMIT_REACHED_CODE,
  type CharacterGenerationQuota,
  type CharacterGenerationQuotaResponse,
  type GenerateCharacterResponse,
} from '@daoyou/contracts/character-generation';
import { isValidFateSelection } from '@daoyou/game-rules/character/fate-selection';
import { AiService } from '@nestjs/ai';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { createCultivatorFromTemp } from '@server/genesis/application/CultivatorCreationApplicationService.js';
import type { AuthUser } from '@server/lib/auth/types.js';
import { CharacterGenerator } from '@server/lib/generation/CharacterGenerator.js';
import {
  consumeCharacterGenerationQuota,
  getCharacterGenerationQuota,
} from '@server/lib/redis/characterGenerationLimiter.js';
import {
  getTempCharacter,
  getTempRerollsRemaining,
  saveTempCharacter,
  saveTempFates,
} from '@server/lib/repositories/redisCultivatorRepository.js';
import { redisLockKeys, withRedisLock } from '@server/lib/redis/lock.js';
import { toPlayerStateMutationResponse } from '@server/player/application/state/ResourceMutationResponse.js';
import { FATE_REROLL_LIMIT } from '@server/reshape/application/FateConfig.js';
import { FateEngine } from '@server/reshape/application/FateEngine.js';
import { normalizeFreeformLlmInput } from '@server/utils/llmPayload.js';
import { z } from 'zod';

const GenerateCharacterSchema = z.object({ userInput: z.string() });
const GenerateFatesSchema = z.object({ tempId: z.uuid() });
export const SaveCharacterSchema = z.object({
  tempCultivatorId: z.uuid(),
  selectedFateIndices: z
    .array(z.number().int().nonnegative())
    .length(3)
    .refine((indices) => isValidFateSelection(indices), '请选择三个不同的气运'),
});
const MIN_PROMPT_LENGTH = 2;
const MAX_PROMPT_LENGTH = 200;
function quotaExceededMessage(quota: CharacterGenerationQuota): string {
  switch (quota.limitedBy) {
    case 'email':
      return '该邮箱今日角色推演次数已用尽（每日限 6 次），请明日再试。';
    case 'ip':
      return '当前网络今日角色推演次数已用尽（每日限 6 次），请明日再试。';
    case 'both':
      return '该邮箱与当前网络今日角色推演次数均已用尽，请明日再试。';
    default:
      return '今日角色推演次数已用尽，请明日再试。';
  }
}

@Injectable()
export class GenesisService {
  constructor(@Inject(AiService) private readonly ai: AiService) {}
  async quota(
    user: AuthUser,
    ip: string | undefined,
  ): Promise<CharacterGenerationQuotaResponse> {
    const quota = await getCharacterGenerationQuota({ email: user.email, ip });
    return { success: true, data: { quota } };
  }

  async generate(
    user: AuthUser,
    ip: string | undefined,
    input: unknown,
  ): Promise<GenerateCharacterResponse> {
    const parsed = GenerateCharacterSchema.safeParse(input);
    if (!parsed.success)
      throw new HttpException(
        { success: false, error: '请求参数格式错误，请重新输入角色描述。' },
        400,
      );
    const userInput = normalizeFreeformLlmInput(parsed.data.userInput);
    const promptLength = Array.from(userInput).length;
    if (promptLength < MIN_PROMPT_LENGTH)
      throw new HttpException(
        {
          success: false,
          error: `角色描述至少需要 ${MIN_PROMPT_LENGTH} 个字。`,
        },
        400,
      );
    if (promptLength > MAX_PROMPT_LENGTH)
      throw new HttpException(
        {
          success: false,
          error: `角色描述过长（当前 ${promptLength} 字，最多 ${MAX_PROMPT_LENGTH} 字）。`,
          code: 'PROMPT_TOO_LONG',
          details: {
            currentLength: promptLength,
            maxLength: MAX_PROMPT_LENGTH,
          },
        },
        422,
      );
    const quotaResult = await consumeCharacterGenerationQuota({
      email: user.email,
      ip,
    });
    if (!quotaResult.allowed)
      throw new HttpException(
        {
          success: false,
          code: CHARACTER_GENERATION_LIMIT_REACHED_CODE,
          error: quotaExceededMessage(quotaResult.quota),
          quota: quotaResult.quota,
        },
        429,
      );
    const { cultivator } = await CharacterGenerator.generate(
      this.ai,
      userInput,
    );
    const tempCultivatorId = await saveTempCharacter(cultivator, user.id);
    return {
      success: true,
      data: { cultivator, tempCultivatorId, quota: quotaResult.quota },
    };
  }

  async fates(user: AuthUser, input: unknown) {
    const parsed = GenerateFatesSchema.safeParse(input);
    if (!parsed.success)
      throw new HttpException(
        { success: false, error: '请求参数格式错误' },
        400,
      );
    const { tempId } = parsed.data;
    const expired = () =>
      new HttpException(
        { success: false, error: '角色推演已过期，请重新生成。' },
        404,
      );
    const exhausted = () =>
      new HttpException(
        {
          success: false,
          error: `逆天改命次数已尽（最多 ${FATE_REROLL_LIMIT} 次）`,
        },
        400,
      );
    return withRedisLock(
      {
        key: redisLockKeys.cultivatorCreation(user.id),
        context: 'generate-fates',
        timeoutMs: 30_000,
        retries: 0,
      },
      async (lease) => {
        if (!(await getTempCharacter(tempId, user.id))) throw expired();
        if (
          (await getTempRerollsRemaining(
            tempId,
            user.id,
            FATE_REROLL_LIMIT,
          )) === 0
        )
          throw exhausted();
        const fates = await FateEngine.generateCandidatePool();
        lease.assertHeld();
        const saved = await saveTempFates(
          tempId,
          user.id,
          fates,
          FATE_REROLL_LIMIT,
        );
        if (saved.expired) throw expired();
        if (!saved.allowed) throw exhausted();
        return {
          success: true,
          data: { fates, remainingRerolls: saved.remaining },
        };
      },
    );
  }

  async save(user: AuthUser, input: z.infer<typeof SaveCharacterSchema>) {
    return toPlayerStateMutationResponse(
      await createCultivatorFromTemp({ userId: user.id, ...input }),
    );
  }
}
