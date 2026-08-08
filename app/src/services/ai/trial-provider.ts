import { AIProviderError, type ChatMessage, type CompletionOptions, type IAIProvider } from './types';

interface TrialResponse {
  content?: string;
  error?: string;
}

export class PlatformTrialProvider implements IAIProvider {
  readonly name = 'platform-trial';

  constructor(private readonly apiUrl: string) {}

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

    if (!response.ok) {
      throw new AIProviderError(data.error || '免费试用服务暂不可用，请稍后重试', response.status);
    }
    if (!data.content) {
      throw new AIProviderError('免费试用服务未返回摘要内容', response.status);
    }
    return data.content;
  }
}
