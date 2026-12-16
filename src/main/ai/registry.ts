import type { ProviderId } from '@shared/schema'
import { AnthropicProvider } from './anthropic'
import { OllamaProvider, openai, xai } from './compatible'
import { AI_NAMES, plainAiError } from './errors'
import type { AiProvider } from './types'

// Every call a provider makes fails in plain words (ai/errors.ts), whichever
// screen asked.
function plainErrors(p: AiProvider, who: string): AiProvider {
  return new Proxy(p, {
    get(target, key, receiver) {
      const v = Reflect.get(target, key, receiver)
      if (typeof v !== 'function' || key === 'configured') return v
      return async (...args: unknown[]) => {
        try {
          return await v.apply(target, args)
        } catch (err) {
          throw plainAiError(err, who)
        }
      }
    }
  })
}

const providers: Record<ProviderId, AiProvider> = {
  anthropic: plainErrors(new AnthropicProvider(), AI_NAMES.anthropic),
  openai: plainErrors(openai(), AI_NAMES.openai),
  xai: plainErrors(xai(), AI_NAMES.xai),
  ollama: plainErrors(new OllamaProvider(), AI_NAMES.ollama)
}

export const ai = (id: ProviderId): AiProvider => providers[id]
export const allProviders = (): AiProvider[] => Object.values(providers)
