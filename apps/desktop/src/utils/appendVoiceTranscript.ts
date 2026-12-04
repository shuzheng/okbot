/**
 * Append a finished local-Whisper transcript to the session that owned
 * the composer when recording started.
 *
 * Session switches during listening / recognition must not concatenate
 * the text into the new session's visible draft. When the user has
 * already moved away, write only into the original session's stored
 * draft so it is waiting when they return.
 */

export type AppendVoiceTranscriptInput = {
  transcript: string;
  startedOwnerId: string | null;
  currentOwnerId: string | null;
  currentDraft: string;
  draftsByOwner: Record<string, string>;
};

export type AppendVoiceTranscriptResult = {
  draftsByOwner: Record<string, string>;
  /**
   * Visible composer value when the user is still on the started session.
   * `null` means do not call setDraft / updateDraft on the current session.
   */
  currentDraft: string | null;
  targetOwnerId: string | null;
  applied: boolean;
};

function joinDraft(base: string, transcript: string): string {
  return ((base || '') + (base ? ' ' : '') + transcript).trim();
}

export function appendVoiceTranscript(
  input: AppendVoiceTranscriptInput,
): AppendVoiceTranscriptResult {
  const transcript = input.transcript;
  const startedOwnerId = (input.startedOwnerId || '').trim();
  const draftsByOwner = { ...input.draftsByOwner };

  if (!transcript || !startedOwnerId) {
    return {
      draftsByOwner,
      currentDraft: null,
      targetOwnerId: startedOwnerId || null,
      applied: false,
    };
  }

  const currentOwnerId = (input.currentOwnerId || '').trim();
  const sameSession = startedOwnerId === currentOwnerId;
  const base = sameSession
    ? (input.currentDraft || '')
    : (draftsByOwner[startedOwnerId] ?? '');
  const next = joinDraft(base, transcript);
  if (next) draftsByOwner[startedOwnerId] = next;
  else delete draftsByOwner[startedOwnerId];

  return {
    draftsByOwner,
    currentDraft: sameSession ? next : null,
    targetOwnerId: startedOwnerId,
    applied: true,
  };
}
