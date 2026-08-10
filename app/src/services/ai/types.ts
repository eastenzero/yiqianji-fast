/**
 * AI Provider 抽象：文本生成能力。
 * 未来可新增 DeepSeekProvider、OpenAIProvider 等，调用方仅依赖接口。
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompletionOptions {
  /** 温度，默认 0.3（摘要类任务低温度） */
  temperature?: number;
  /** 最大输出 token */
  maxTokens?: number;
  /** 中止信号 */
  signal?: AbortSignal;
  /** 是否请求 JSON 响应 */
  responseJson?: boolean;
}

export interface IAIProvider {
  /** 提供商名称，如 "qwen" / "deepseek" */
  readonly name: string;
  /** 当前使用的模型名（可选，用于摘要 generatedBy 追溯） */
  readonly model?: string;
  /** 一次性返回完整文本 */
  complete(messages: ChatMessage[], options?: CompletionOptions): Promise<string>;
  /** 流式输出（可选，未对接前可不实现） */
  stream?(messages: ChatMessage[], options?: CompletionOptions): AsyncIterable<string>;
}

export class AIProviderError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly raw?: unknown,
  ) {
    super(message);
    this.name = 'AIProviderError';
  }
}

/**
 * 模型因为 max_tokens 达到上限而停止生成。
 *
 * 这与网络错误、鉴权失败不同：调用方可以在保持同一输入的前提下，
 * 使用更高的输出预算重试，而不应把被截断的 JSON 当成普通解析失败。
 */
export class AIOutputTruncatedError extends AIProviderError {
  constructor(
    message = 'AI 输出达到长度上限，内容未完整生成',
    status?: number,
    raw?: unknown,
  ) {
    super(message, status, raw);
    this.name = 'AIOutputTruncatedError';
  }
}
