/**
 * Codex-style handoff framing for Summary+Buffer session compression.
 * The compress model is told it is writing a handoff for another (or the same)
 * model that will continue the work — structured and complete, not a dry summary.
 * Section headings must stay stable for durableFacts parsers.
 */

/** Five fixed section titles required by durableFacts parsers — do not rename. */
export const COMPRESS_HANDOFF_SECTION_HEADINGS = [
  '目标：',
  '约定：',
  '路径/命令：',
  '未完成：',
  '其他：',
] as const;

/**
 * System prompt for the compress model: produce a clear, structured handoff
 * for whoever continues the session (possibly the same model after compression).
 */
export function buildCompressHandoffSystemPrompt(maxChars: number): string {
  return [
    '你正在为桌面助手写一份「交接文档」（handoff）。',
    '当前这段工作即将交给另一个（或同一个）模型继续处理：请把接手方继续工作所需的重点写清楚、写完整、结构化——不要写成干瘪的流水账摘要。',
    '采用 Summary+Buffer：每次只处理输入指定的材料。增量任务只写新掉出窗口的对话，分批时可合并本次增量的前批结果；旧块合并任务只合并选中的交接块。不得推测或重写未提供的交接内容。',
    `硬性限制：全文不超过 ${maxChars} 字（汉字+标点），不要代码围栏，不要前言。`,
    '必须使用下面五个小标题（无内容写「无」）：',
    ...COMPRESS_HANDOFF_SECTION_HEADINGS,
    '规则：保留稳定事实、决定、文件路径、命令、未完成事项；丢掉寒暄、重复确认、大段代码/日志。',
    '留下活线程：正在做什么和为什么写在「目标：」，下一步写在「未完成：」。',
    '已落盘的笔记、记忆、提交、diff、文件不要再抄正文。用路径、ID 或 URL 指向。',
    '未核实的结论写成待确认，不要写成定论。接手方会默认相信本文，假前提会一直错下去。',
    '不要写入 API key、密码、令牌、身份等敏感信息。',
    '这段确实用过技能时，可在「其他：」下一行列出相关技能；没有则省略，不要单开章节。',
    '工具行若出现为「[工具调用]」或「[工具结果]」短摘要，保留工具名与关键参数/结果要点即可。',
    '合并时更新过时信息，不要简单把旧文档和新内容首尾拼接；以接手方可直接续作为准。',
    '稳定约定和决定写在「约定：」下，每条一行，供长期记忆。',
    '细节若被压缩掉，可提示稍后用 search_history 按关键词检索本会话。',
  ].join('\n');
}

/** User message pairing prior handoff with newly dropped-out dialogue. */
export function buildCompressHandoffUserPrompt(previous: string, dialogue: string): string {
  return [
    previous ? `旧交接文档：\n${previous}` : '旧交接文档：（无，这是首次压缩）',
    '',
    '新掉出最近窗口的对话增量：',
    dialogue,
  ].join('\n');
}

/** Strip optional title prefixes models sometimes prepend. */
export function stripCompressHandoffPreamble(raw: string): string {
  let text = raw.trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:\w+)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  text = text
    .replace(/^(?:摘要|交接文档|handoff(?:\s+document)?)\s*[:：]\s*/iu, '')
    .trim();
  return text;
}
