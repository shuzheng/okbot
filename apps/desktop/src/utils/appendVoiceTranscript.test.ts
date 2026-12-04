import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { appendVoiceTranscript } from './appendVoiceTranscript';

describe('appendVoiceTranscript', () => {
  it('updates the current draft when transcription finishes on the same session', () => {
    const result = appendVoiceTranscript({
      transcript: 'hello world',
      startedOwnerId: 'bot_a',
      currentOwnerId: 'bot_a',
      currentDraft: 'existing',
      draftsByOwner: { bot_a: 'existing' },
    });
    assert.equal(result.applied, true);
    assert.equal(result.targetOwnerId, 'bot_a');
    assert.equal(result.currentDraft, 'existing hello world');
    assert.equal(result.draftsByOwner.bot_a, 'existing hello world');
  });

  it('uses the transcript alone when the same-session draft is empty', () => {
    const result = appendVoiceTranscript({
      transcript: 'hello',
      startedOwnerId: 'bot_a',
      currentOwnerId: 'bot_a',
      currentDraft: '',
      draftsByOwner: {},
    });
    assert.equal(result.currentDraft, 'hello');
    assert.equal(result.draftsByOwner.bot_a, 'hello');
  });

  it('writes back to the original session after a switch, not the new composer', () => {
    const result = appendVoiceTranscript({
      transcript: 'from voice',
      startedOwnerId: 'bot_a',
      currentOwnerId: 'bot_b',
      currentDraft: 'new session draft',
      draftsByOwner: { bot_a: 'old draft', bot_b: 'new session draft' },
    });
    assert.equal(result.applied, true);
    assert.equal(result.targetOwnerId, 'bot_a');
    assert.equal(result.currentDraft, null, 'must not setDraft on the new session');
    assert.equal(result.draftsByOwner.bot_a, 'old draft from voice');
    assert.equal(result.draftsByOwner.bot_b, 'new session draft');
  });

  it('stores the transcript on the original session even if it had no prior draft', () => {
    const result = appendVoiceTranscript({
      transcript: 'from voice',
      startedOwnerId: 'bot_a',
      currentOwnerId: 'bot_b',
      currentDraft: 'typed on b',
      draftsByOwner: { bot_b: 'typed on b' },
    });
    assert.equal(result.currentDraft, null);
    assert.equal(result.draftsByOwner.bot_a, 'from voice');
    assert.equal(result.draftsByOwner.bot_b, 'typed on b');
  });

  it('does not apply when the started owner is missing', () => {
    const result = appendVoiceTranscript({
      transcript: 'from voice',
      startedOwnerId: null,
      currentOwnerId: 'bot_b',
      currentDraft: 'typed on b',
      draftsByOwner: { bot_b: 'typed on b' },
    });
    assert.equal(result.applied, false);
    assert.equal(result.currentDraft, null);
    assert.deepEqual(result.draftsByOwner, { bot_b: 'typed on b' });
  });

  it('does not apply an empty transcript', () => {
    const result = appendVoiceTranscript({
      transcript: '',
      startedOwnerId: 'bot_a',
      currentOwnerId: 'bot_a',
      currentDraft: 'keep me',
      draftsByOwner: { bot_a: 'keep me' },
    });
    assert.equal(result.applied, false);
    assert.equal(result.currentDraft, null);
    assert.equal(result.draftsByOwner.bot_a, 'keep me');
  });
});
