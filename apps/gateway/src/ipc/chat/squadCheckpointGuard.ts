import type { RunCheckpointRecord } from '../../storage/types';

/**
 * Member RunState must not be loaded with the captain Agent.
 * Pre-tag records (no agent field) are treated as captain for backward compat.
 * Callers must not consume-once a refused file.
 */
export function refuseMemberSquadCheckpoint(
  disk: Pick<RunCheckpointRecord, 'kind' | 'agent'>,
): { skipped: 'member_checkpoint_not_supported'; error: string } | null {
  if (disk.kind === 'squad' && disk.agent === 'member') {
    return {
      skipped: 'member_checkpoint_not_supported',
      error: '小队检查点是队员 RunState，不能按队长恢复',
    };
  }
  return null;
}
