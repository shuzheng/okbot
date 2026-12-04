import assert from 'node:assert/strict';
import { refuseMemberSquadCheckpoint } from './squadCheckpointGuard';
import { resumeSquadFromCheckpoint } from './coldRestoreCheckpoint';
import type { RunCheckpointRecord } from '../../storage/types';
import type { TurnContext } from './turnContext';

function makeDisk(overrides?: Partial<RunCheckpointRecord>): RunCheckpointRecord {
  return {
    v: 1,
    ownerId: 'squad_ck',
    kind: 'squad',
    runId: 'run_1',
    messageId: 'msg_1',
    serializedRunState: '{"member":true}',
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
    ...overrides,
  };
}

{
  assert.equal(refuseMemberSquadCheckpoint(makeDisk({ agent: 'captain' })), null);
  assert.equal(refuseMemberSquadCheckpoint(makeDisk()), null, 'unlabeled pre-tag records stay loadable as captain');
  assert.equal(refuseMemberSquadCheckpoint(makeDisk({ kind: 'bot', agent: 'member' })), null);
  const refused = refuseMemberSquadCheckpoint(makeDisk({ agent: 'member' }));
  assert.ok(refused);
  assert.equal(refused!.skipped, 'member_checkpoint_not_supported');
}

{
  // resumeSquadFromCheckpoint must refuse a member-tagged blob before consume-once.
  let cleared = 0;
  const disk = makeDisk({ agent: 'member' });
  const ctx = {
    storage: {
      listPendingHitl: () => [],
      clearRunCheckpoint: () => {
        cleared += 1;
      },
      listSquads: () => {
        throw new Error('must not look up the squad after refusing a member checkpoint');
      },
    },
  } as unknown as TurnContext;
  const out = await resumeSquadFromCheckpoint(ctx, disk);
  assert.equal(out.ok, false);
  assert.equal(out.skipped, 'member_checkpoint_not_supported');
  assert.equal(cleared, 0, 'rejected member checkpoint must not be deleted');
}

{
  // Captain-tagged (and unlabeled) records proceed past the member guard to the usual resume path.
  let pendingChecked = 0;
  const disk = makeDisk({ agent: 'captain', serializedRunState: '{"captain":true}' });
  const ctx = {
    storage: {
      listPendingHitl: () => {
        pendingChecked += 1;
        return [];
      },
      listSquads: () => [],
      clearRunCheckpoint: () => {
        pendingChecked += 10;
      },
    },
  } as unknown as TurnContext;
  const out = await resumeSquadFromCheckpoint(ctx, disk);
  assert.equal(pendingChecked, 11, 'captain checkpoint continues into resume (cleared only after squad missing)');
  assert.equal(out.ok, false);
  assert.equal(out.error, '小队不存在');
}

console.log('squadCheckpointGuard.test.ts OK');
