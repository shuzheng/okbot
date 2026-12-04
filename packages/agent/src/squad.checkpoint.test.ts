/**
 * Squad mid-run checkpoints are captain-only. Member ask_* / HITL must not
 * overwrite the host kind:'squad' blob or the captain flush box.
 */
import assert from 'node:assert/strict';
import {
  createRunCheckpointBox,
  noteRunCheckpointState,
  runHitlStreamLoop,
  wireRunCheckpointFlush,
  type AgentRunStreamResult,
} from './hitl.js';
import { omitHostSquadCheckpoint } from './squad.js';
import type { HitlLoopHooks } from './types.js';
import { Agent, Runner } from '@openai/agents';

function fakeResult(serialized: string, text: string): AgentRunStreamResult {
  return {
    interruptions: [],
    state: {
      approve() {},
      reject() {},
      toString: () => serialized,
    },
    finalOutput: text,
  } as unknown as AgentRunStreamResult;
}

{
  const host: string[] = [];
  let registeredFlush: (() => void) | null = null;
  const captainHooks: HitlLoopHooks = {
    onToolApprovalRequest: async () => ({ approved: true }),
    onRunCheckpoint: ({ serializedRunState }) => {
      host.push(serializedRunState);
    },
    registerCheckpointFlush: (flush) => {
      registeredFlush = flush;
    },
  };
  const captainBox = createRunCheckpointBox();
  wireRunCheckpointFlush(captainHooks, captainBox);
  noteRunCheckpointState(captainBox, { toString: () => 'captain-state' });
  // First captain boundary — same persist path as kind:'squad'.
  captainHooks.onRunCheckpoint?.({ serializedRunState: 'captain-state' });
  assert.deepEqual(host, ['captain-state']);

  const memberHooks = omitHostSquadCheckpoint(captainHooks);
  assert.equal('onRunCheckpoint' in memberHooks, false);
  assert.equal('registerCheckpointFlush' in memberHooks, false);

  await runHitlStreamLoop(
    {} as Agent,
    {} as Runner,
    { stream: true, maxTurns: 1, toolNotFoundBehavior: 'return_error_to_model' },
    fakeResult('member-state', 'member reply'),
    'member reply',
    memberHooks,
    null,
    createRunCheckpointBox(),
  );

  assert.deepEqual(host, ['captain-state'], 'member HITL must not emit a member RunState to the host');
  assert.equal(captainBox.state?.toString(), 'captain-state', 'member HITL must not overwrite the captain box');
  registeredFlush!();
  assert.deepEqual(host, ['captain-state', 'captain-state'], 'Stop / Watchdog flush still persists captain state');
}

{
  // Spreading host hooks then omitting checkpoint callbacks is the finishMember contract.
  const hooks: HitlLoopHooks = {
    onToolApprovalRequest: async () => ({ approved: true }),
    onRunCheckpoint: () => {
      throw new Error('member path must not reach host onRunCheckpoint');
    },
    registerCheckpointFlush: () => {
      throw new Error('member path must not re-register captain flush');
    },
  };
  const stripped = omitHostSquadCheckpoint(hooks);
  assert.ok(!('onRunCheckpoint' in stripped));
  assert.ok(!('registerCheckpointFlush' in stripped));
  assert.equal(typeof stripped.onToolApprovalRequest, 'function');
}

console.log('squad.checkpoint.test.ts OK');
