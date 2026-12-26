/**
 * set_status placeholder elapsed hint: hidden < 1 min, " · N 分钟" from 1 min,
 * timer stops when the placeholder goes away.
 */
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatusPlaceholderRow, scheduleStatusElapsedTicks } from './StatusPlaceholder';

const MIN = 60_000;
const realNow = Date.now;
let fakeNow = 1_000_000_000;
Date.now = () => fakeNow;

try {
  const render = (lang: 'zh' | 'en', startedAt: number | undefined, status = '分析技能观测结构') =>
    renderToStaticMarkup(
      createElement(StatusPlaceholderRow, {
        lang,
        placeholder: { messageId: 'm', status, startedAt },
      }),
    );
  const textOf = (html: string) => {
    const m = html.match(/<span class="chat-turn-status-text">([\s\S]*?)<\/span>/);
    assert.ok(m, 'status text span present');
    return m![1];
  };

  // under 1 minute → no hint
  assert.equal(textOf(render('zh', fakeNow - 30_000)), '分析技能观测结构');
  assert.equal(textOf(render('zh', fakeNow - MIN + 1)), '分析技能观测结构');
  assert.equal(textOf(render('zh', undefined)), '分析技能观测结构');
  // exactly 1 minute → " · 1 分钟"
  assert.equal(textOf(render('zh', fakeNow - MIN)), '分析技能观测结构 · 1 分钟');
  assert.equal(textOf(render('zh', fakeNow - 2 * MIN + 5_000)), '分析技能观测结构 · 1 分钟');
  assert.equal(textOf(render('zh', fakeNow - 3 * MIN)), '分析技能观测结构 · 3 分钟');
  // English
  assert.equal(textOf(render('en', fakeNow - MIN)), '分析技能观测结构 · 1 min');
  // host generic copy still localized, hint appended after it
  assert.equal(textOf(render('en', fakeNow - 2 * MIN, '正在处理')), 'Working on it · 2 min');
  assert.equal(textOf(render('zh', fakeNow - 2 * MIN, 'Working on it')), '正在处理 · 2 分钟');

  // markup of the row is otherwise unchanged (loader dots + role=status)
  const html = render('zh', fakeNow - MIN);
  assert.match(html, /class="bubble-row assistant is-status-placeholder-row"/);
  assert.match(html, /class="status-placeholder" role="status" aria-live="polite"/);
  assert.equal((html.match(/status-placeholder-dot"/g) || []).length, 3);

  // timer: ticks at minute boundaries, and stop() cancels pending timers
  {
    const pending = new Map<number, { fn: () => void; at: number }>();
    let nextId = 1;
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      const id = nextId++;
      pending.set(id, { fn, at: fakeNow + (ms ?? 0) });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id: unknown) => {
      pending.delete(id as number);
    }) as typeof clearTimeout;
    try {
      const start = fakeNow;
      const ticks: number[] = [];
      const stop = scheduleStatusElapsedTicks(start, (now) => ticks.push(now - start));
      assert.deepEqual(ticks, [0]);
      assert.equal(pending.size, 1);
      const runNext = () => {
        const [id, entry] = [...pending.entries()].sort((a, b) => a[1].at - b[1].at)[0]!;
        pending.delete(id);
        fakeNow = entry.at;
        entry.fn();
      };
      runNext();
      assert.deepEqual(ticks, [0, MIN + 50]);
      runNext();
      assert.deepEqual(ticks, [0, MIN + 50, 2 * MIN + 50]);
      assert.equal(pending.size, 1);
      stop();
      assert.equal(pending.size, 0, 'stop clears the pending timer');
    } finally {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    }
  }
} finally {
  Date.now = realNow;
}

// 3D bot-avatar session → busy (working) bot-avatar instead of the three dots;
// emoji session / no avatar (squad) → three dots unchanged.
{
  const renderAvatar = (avatar: Parameters<typeof StatusPlaceholderRow>[0]['avatar']) =>
    renderToStaticMarkup(
      createElement(StatusPlaceholderRow, {
        lang: 'zh',
        placeholder: { messageId: 'm', status: '分析技能观测结构', startedAt: fakeNow - MIN },
        avatar,
      }),
    );
  const dots = (html: string) => (html.match(/status-placeholder-dot"/g) || []).length;

  const bot = renderAvatar({ emoji: '🤖', color: '', avatarKind: 'bot-avatar', botAvatarType: 'clover' });
  assert.equal(dots(bot), 0);
  assert.doesNotMatch(bot, /status-placeholder-loader/);
  assert.match(bot, /class="status-placeholder-bot-avatar" aria-hidden="true"/);
  assert.match(bot, /data-state="working"/);
  assert.match(bot, /<span class="chat-turn-status-text">分析技能观测结构/);

  // missing avatarKind normalizes to 3D (product default)
  assert.match(renderAvatar({ emoji: '🤖' }), /data-state="working"/);

  const emoji = renderAvatar({ emoji: '🤖', color: '', avatarKind: 'emoji' });
  assert.equal(dots(emoji), 3);
  assert.doesNotMatch(emoji, /status-placeholder-bot-avatar/);

  for (const none of [undefined, null]) {
    const html = renderAvatar(none);
    assert.equal(dots(html), 3);
    assert.doesNotMatch(html, /status-placeholder-bot-avatar/);
  }
}

console.log('StatusPlaceholder.test.ts: ok');
