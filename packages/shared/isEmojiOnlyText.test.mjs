/**
 * Shared emoji-only predicate used by send_message receipt and host drop logic.
 */
import assert from 'node:assert/strict';
import { isEmojiOnlyText } from './dist/index.js';

assert.equal(isEmojiOnlyText('✅'), true);
assert.equal(isEmojiOnlyText('👍'), true);
assert.equal(isEmojiOnlyText('🎉✨'), true);
assert.equal(isEmojiOnlyText('🤩'), true);
assert.equal(isEmojiOnlyText('好的'), false);
assert.equal(isEmojiOnlyText('✅ 收到'), false);
assert.equal(isEmojiOnlyText('ok'), false);
assert.equal(isEmojiOnlyText(''), false);
assert.equal(isEmojiOnlyText('   '), false);
assert.equal(isEmojiOnlyText('🎉'.repeat(25)), false);

console.log('isEmojiOnlyText.test.mjs: ok');
