/**
 * Hardening for the desktop note-card offscreen HTML capture window.
 * Notes are untrusted model-authored HTML; this path must not run scripts
 * or load network / file subresources (matches the iframe preview sandbox).
 */
export const NOTE_HTML_PREVIEW_PARTITION = 'okbot-note-html-preview';

/** Self-contained notes: inline CSS + data: images/fonts only. */
export const NOTE_HTML_PREVIEW_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; connect-src 'none'; media-src 'none'";

export const NOTE_HTML_PREVIEW_WEB_PREFERENCES = {
  offscreen: true,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  javascript: false,
  webSecurity: true,
  partition: NOTE_HTML_PREVIEW_PARTITION,
} as const;

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${NOTE_HTML_PREVIEW_CSP}">`;

/** Insert a CSP meta tag so data: documents still get a policy. */
export function applyNoteHtmlPreviewCspMeta(html: string): string {
  const source = typeof html === 'string' ? html : '';
  const headOpen = source.match(/<head\b[^>]*>/i);
  if (headOpen && headOpen.index !== undefined) {
    const i = headOpen.index + headOpen[0].length;
    return source.slice(0, i) + CSP_META + source.slice(i);
  }
  const htmlOpen = source.match(/<html\b[^>]*>/i);
  if (htmlOpen && htmlOpen.index !== undefined) {
    const i = htmlOpen.index + htmlOpen[0].length;
    return source.slice(0, i) + `<head>${CSP_META}</head>` + source.slice(i);
  }
  return `<head>${CSP_META}</head>` + source;
}

/** Block anything that is not a data: or about: URL. */
export function shouldBlockNoteHtmlPreviewRequest(url: string): boolean {
  const raw = (url || '').trim();
  if (!raw) return true;
  try {
    const protocol = new URL(raw).protocol;
    return protocol !== 'data:' && protocol !== 'about:';
  } catch {
    return true;
  }
}

/**
 * Typed as methods (not function properties) so parameter checking stays
 * bivariant under `strictFunctionTypes`. That lets a real Electron
 * `WebContents` (overloaded `.on`) and a test double both satisfy this type,
 * and lets the preventDefault listeners typecheck at the call site.
 */
export type NoteHtmlPreviewWebContents = {
  on(
    event: 'will-navigate' | 'will-redirect' | 'will-attach-webview',
    listener: (event: { preventDefault: () => void }) => void,
  ): void;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'allow' | 'deny' }): void;
};

/** Deny navigation, redirects, and window.open on the capture window. */
export function hardenNoteHtmlPreviewWindow(win: { webContents: NoteHtmlPreviewWebContents }): void {
  const wc = win.webContents;
  const deny = (event: { preventDefault: () => void }) => {
    event.preventDefault();
  };
  wc.on('will-navigate', deny);
  wc.on('will-redirect', deny);
  wc.on('will-attach-webview', deny);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
}

type HeadersReceivedDetails = { responseHeaders?: Record<string, string | string[]> };
type HeadersReceivedResponse = {
  cancel?: boolean;
  responseHeaders?: Record<string, string | string[]>;
};
type BeforeRequestDetails = { url: string };
type BeforeRequestResponse = { cancel?: boolean };

export type NoteHtmlPreviewSession = {
  webRequest: {
    onHeadersReceived: (
      listener: (
        details: HeadersReceivedDetails,
        callback: (response: HeadersReceivedResponse) => void,
      ) => void,
    ) => void;
    onBeforeRequest: (
      listener: (
        details: BeforeRequestDetails,
        callback: (response: BeforeRequestResponse) => void,
      ) => void,
    ) => void;
  };
  setPermissionRequestHandler: (
    handler: (
      wc: unknown,
      permission: string,
      callback: (allow: boolean) => void,
    ) => void,
  ) => void;
  setPermissionCheckHandler: (handler: () => boolean) => void;
};

const guardedSessions = new WeakSet<object>();

/** Enforce CSP and block network/file subresource requests on the capture session. */
export function installNoteHtmlPreviewSessionGuards(ses: NoteHtmlPreviewSession): void {
  if (guardedSessions.has(ses)) return;
  guardedSessions.add(ses);

  ses.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders: Record<string, string | string[]> = {
      ...(details.responseHeaders || {}),
    };
    responseHeaders['Content-Security-Policy'] = [NOTE_HTML_PREVIEW_CSP];
    callback({ cancel: false, responseHeaders });
  });

  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: shouldBlockNoteHtmlPreviewRequest(details.url) });
  });

  ses.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });
  ses.setPermissionCheckHandler(() => false);
}
