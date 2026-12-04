import assert from 'node:assert/strict';
import {
  NOTE_HTML_PREVIEW_CSP,
  NOTE_HTML_PREVIEW_PARTITION,
  NOTE_HTML_PREVIEW_WEB_PREFERENCES,
  applyNoteHtmlPreviewCspMeta,
  hardenNoteHtmlPreviewWindow,
  installNoteHtmlPreviewSessionGuards,
  shouldBlockNoteHtmlPreviewRequest,
} from './noteHtmlPreviewCapture';

assert.equal(NOTE_HTML_PREVIEW_WEB_PREFERENCES.javascript, false);
assert.equal(NOTE_HTML_PREVIEW_WEB_PREFERENCES.sandbox, true);
assert.equal(NOTE_HTML_PREVIEW_WEB_PREFERENCES.contextIsolation, true);
assert.equal(NOTE_HTML_PREVIEW_WEB_PREFERENCES.nodeIntegration, false);
assert.equal(NOTE_HTML_PREVIEW_WEB_PREFERENCES.offscreen, true);
assert.equal(NOTE_HTML_PREVIEW_WEB_PREFERENCES.webSecurity, true);
assert.equal(NOTE_HTML_PREVIEW_WEB_PREFERENCES.partition, NOTE_HTML_PREVIEW_PARTITION);
assert.equal(NOTE_HTML_PREVIEW_PARTITION.startsWith('persist:'), false);

assert.match(NOTE_HTML_PREVIEW_CSP, /default-src 'none'/);
assert.match(NOTE_HTML_PREVIEW_CSP, /script-src 'none'/);
assert.match(NOTE_HTML_PREVIEW_CSP, /style-src 'unsafe-inline'/);
assert.match(NOTE_HTML_PREVIEW_CSP, /img-src data:/);
assert.match(NOTE_HTML_PREVIEW_CSP, /font-src data:/);
assert.doesNotMatch(NOTE_HTML_PREVIEW_CSP, /https:/);
assert.doesNotMatch(NOTE_HTML_PREVIEW_CSP, /http:/);

{
  const withHead = applyNoteHtmlPreviewCspMeta(
    '<!doctype html><html><head><title>n</title></head><body><p>hi</p></body></html>',
  );
  assert.match(withHead, /<head><meta http-equiv="Content-Security-Policy" content="/);
  assert.ok(withHead.includes(NOTE_HTML_PREVIEW_CSP));
  assert.match(withHead, /<title>n<\/title>/);
}

{
  const withHtmlOnly = applyNoteHtmlPreviewCspMeta('<HTML lang="zh"><body>x</body></HTML>');
  assert.match(withHtmlOnly, /<HTML lang="zh"><head><meta http-equiv="Content-Security-Policy"/);
  assert.match(withHtmlOnly, /<\/head><body>x<\/body>/);
}

{
  const fragment = applyNoteHtmlPreviewCspMeta('<p>loose</p>');
  assert.equal(fragment.startsWith('<head>'), true);
  assert.ok(fragment.includes(NOTE_HTML_PREVIEW_CSP));
  assert.match(fragment, /<p>loose<\/p>/);
}

assert.equal(shouldBlockNoteHtmlPreviewRequest('data:text/html,hi'), false);
assert.equal(shouldBlockNoteHtmlPreviewRequest('data:image/png;base64,xx'), false);
assert.equal(shouldBlockNoteHtmlPreviewRequest('about:blank'), false);
assert.equal(shouldBlockNoteHtmlPreviewRequest('https://example.com/x.png'), true);
assert.equal(shouldBlockNoteHtmlPreviewRequest('http://127.0.0.1:8787/'), true);
assert.equal(shouldBlockNoteHtmlPreviewRequest('http://169.254.169.254/'), true);
assert.equal(shouldBlockNoteHtmlPreviewRequest('file:///etc/passwd'), true);
assert.equal(shouldBlockNoteHtmlPreviewRequest('ws://127.0.0.1/'), true);
assert.equal(shouldBlockNoteHtmlPreviewRequest('blob:https://example.com/1'), true);
assert.equal(shouldBlockNoteHtmlPreviewRequest(''), true);

{
  const listeners = new Map<string, Array<(event: { preventDefault: () => void }, url?: string) => void>>();
  // Store the handler on an object so TS does not narrow a `let ... = null`
  // binding to `null` (then `never` after assert.ok / !) after it is assigned
  // only inside the mock's setWindowOpenHandler method.
  const recorded: {
    openHandler: ((details: { url: string }) => { action: 'allow' | 'deny' }) | null;
  } = { openHandler: null };
  hardenNoteHtmlPreviewWindow({
    webContents: {
      on(event, listener) {
        const list = listeners.get(event) ?? [];
        list.push(listener as (event: { preventDefault: () => void }, url?: string) => void);
        listeners.set(event, list);
      },
      setWindowOpenHandler(handler) {
        recorded.openHandler = handler;
      },
    },
  });
  assert.ok(listeners.get('will-navigate')?.length);
  assert.ok(listeners.get('will-redirect')?.length);
  assert.ok(listeners.get('will-attach-webview')?.length);
  const openHandler = recorded.openHandler;
  assert.ok(openHandler);

  for (const eventName of ['will-navigate', 'will-redirect', 'will-attach-webview'] as const) {
    const ev = { prevented: false, preventDefault() { this.prevented = true; } };
    listeners.get(eventName)![0]!(ev, 'https://evil.example/');
    assert.equal(ev.prevented, true, `${eventName} must preventDefault`);
  }
  assert.equal(openHandler({ url: 'https://evil.example/' }).action, 'deny');
}

{
  let headersListener: Parameters<
    import('./noteHtmlPreviewCapture').NoteHtmlPreviewSession['webRequest']['onHeadersReceived']
  >[0] | null = null;
  let beforeListener: Parameters<
    import('./noteHtmlPreviewCapture').NoteHtmlPreviewSession['webRequest']['onBeforeRequest']
  >[0] | null = null;
  let permissionRequest: ((wc: unknown, permission: string, callback: (allow: boolean) => void) => void) | null =
    null;
  let permissionCheck: (() => boolean) | null = null;
  let headerInstalls = 0;

  const ses = {
    webRequest: {
      onHeadersReceived(listener: NonNullable<typeof headersListener>) {
        headerInstalls += 1;
        headersListener = listener;
      },
      onBeforeRequest(listener: NonNullable<typeof beforeListener>) {
        beforeListener = listener;
      },
    },
    setPermissionRequestHandler(handler: NonNullable<typeof permissionRequest>) {
      permissionRequest = handler;
    },
    setPermissionCheckHandler(handler: () => boolean) {
      permissionCheck = handler;
    },
  };

  installNoteHtmlPreviewSessionGuards(ses);
  installNoteHtmlPreviewSessionGuards(ses);
  assert.equal(headerInstalls, 1, 'session guards must be idempotent');

  let headerResult: { cancel?: boolean; responseHeaders?: Record<string, string | string[]> } | undefined;
  headersListener!({ responseHeaders: { 'Content-Type': ['text/html'] } }, (response) => {
    headerResult = response;
  });
  assert.equal(headerResult?.cancel, false);
  assert.deepEqual(headerResult?.responseHeaders?.['Content-Security-Policy'], [NOTE_HTML_PREVIEW_CSP]);
  assert.deepEqual(headerResult?.responseHeaders?.['Content-Type'], ['text/html']);

  let blocked: { cancel?: boolean } | undefined;
  beforeListener!({ url: 'https://169.254.169.254/latest' }, (response) => {
    blocked = response;
  });
  assert.equal(blocked?.cancel, true);

  let allowed: { cancel?: boolean } | undefined;
  beforeListener!({ url: 'data:image/png;base64,xx' }, (response) => {
    allowed = response;
  });
  assert.equal(allowed?.cancel, false);

  let allowedPerm = true;
  permissionRequest!({}, 'notifications', (allow) => {
    allowedPerm = allow;
  });
  assert.equal(allowedPerm, false);
  assert.equal(permissionCheck!(), false);
}

console.log('noteHtmlPreviewCapture.test.ts: ok');
