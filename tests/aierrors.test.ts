import { describe, expect, it } from 'vitest'
import { aiErrorText, plainAiError } from '../src/main/ai/errors'

// Shaped like the SDK's and our HTTP helper's errors; no real request ids.
const sdk = (status: number, name: string, body: string): Error => Object.assign(new Error(`${status} ${body}`), { status, name })
const raw = (t: string): boolean => /[{}"]|\d{3}|req_/.test(t)

describe('AI errors in plain words', () => {
  it('turns the 401 the desk showed into one sentence about the key', () => {
    const e = sdk(401, 'AuthenticationError', '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_TEST"}')
    const t = aiErrorText(e, 'Claude')
    expect(t).toContain('Claude turned down the AI key')
    expect(t).toContain('Keys screen')
    expect(raw(t)).toBe(false)
  })

  it('names credit, rate limits, outages, a missing model and timeouts', () => {
    expect(aiErrorText(sdk(400, 'BadRequestError', '{"message":"Your credit balance is too low"}'), 'Claude')).toContain('out of credit')
    expect(aiErrorText(Object.assign(new Error('HTTP 429 from api.openai.com: {"error":{"code":"insufficient_quota"}}'), { status: 429 }), 'OpenAI')).toContain('out of credit')
    expect(aiErrorText(sdk(429, 'RateLimitError', '{}'), 'Claude')).toContain('limiting')
    expect(aiErrorText(sdk(529, 'APIError', '{"type":"overloaded_error"}'), 'Claude')).toContain('overloaded')
    expect(aiErrorText(sdk(503, 'InternalServerError', '{}'), 'xAI')).toContain('having trouble')
    expect(aiErrorText(sdk(404, 'NotFoundError', '{}'), 'Claude')).toContain('chosen model')
    expect(aiErrorText(Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' }), 'Claude')).toContain('too long')
    expect(aiErrorText(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), 'Ollama')).toContain('Ollama')
  })

  it("keeps the app's own plain messages and hides anything else raw", () => {
    expect(aiErrorText(new Error('The model declined this request'), 'Claude')).toBe('The model declined this request')
    expect(aiErrorText(new Error('{"weird":true}'), 'Claude')).toBe('Claude did not answer. Try again in a moment.')
    const p = plainAiError(sdk(401, 'AuthenticationError', '{}'), 'Claude')
    expect(p.message).toContain('turned down')
    expect(p.cause).toBeInstanceOf(Error)
  })
})
