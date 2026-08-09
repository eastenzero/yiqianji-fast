import {
  AIOutputTruncatedError,
  AIProviderError,
  type ChatMessage,
  type CompletionOptions,
  type IAIProvider,
} from './types';

interface TrialResponse {
  content?: string;
  error?: string;
  /** 服务端共享额度的剩余次数（新版服务端才返回） */
  remaining?: number;
  /** 上游模型的结束原因；length 表示输出被 max_tokens 截断 */
  finishReason?: string;
}

export class PlatformTrialProvider implements IAIProvider {
  readonly name = 'platform-trial';

  /** 最近一次请求后服务端回传的剩余试用次数（成功或带 remaining 的错误都有） */
  lastRemaining: number | undefined;

  constructor(
    private readonly apiUrl: string,
    /** 设备哈希：服务端据此执行 OCR/摘要共享额度校验 */
    private readonly deviceHash: string,
  ) {}

  async complete(messages: ChatMessage[], options: CompletionOptions = {}): Promise<string> {
    let response: Response;
    try {
      response = await fetch(this.apiUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          messages,
          temperature: options.temperature,
          maxTokens: options.maxTokens,
          responseJson: options.responseJson,
          deviceHash: this.deviceHash,
        }),
        signal: options.signal,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      throw new AIProviderError('免费试用服务连接失败，请检查网络后重试');
    }

    let data: TrialResponse = {};
    try {
      data = (await response.json()) as TrialResponse;
    } catch {
      // 由下面统一生成用户可读错误。
    }

    if (typeof data.remaining === 'number' && Number.isFinite(data.remaining)) {
      this.lastRemaining = data.remaining;
    }

    if (!response.ok) {
      throw new AIProviderError(data.error || '免费试用服务暂不可用，请稍后重试', response.status);
    }
    if (data.finishReason === 'length') {
      throw new AIOutputTruncatedError('免费试用摘要输出达到长度上限，正在扩大预算重试', response.status, data);
    }
    if (!data.content) {
      throw new AIProviderError('免费试用服务未返回摘要内容', response.status);
    }
    return data.content;
  }
}
