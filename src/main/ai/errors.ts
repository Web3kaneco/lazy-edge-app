// Plain words for AI failures (2026-12-06: "we need clean errors,
// not code text"). The SDKs and our own HTTP helper throw with the status and
// the raw JSON body, which reached the desk as `401 {"type":"error",...}`.
// Every provider call goes through registry.ts, which passes its failures
// here, so each screen shows one sentence that says what happened and what to
// do. The original error stays on `cause` for the log.

export const AI_NAMES = { anthropic: 'Claude', openai: 'OpenAI', xai: 'xAI', ollama: 'Ollama' } as const

// Messages the app wrote itself ("The model declined this request") are
// already plain: they have no status and no JSON in them.
const looksRaw = (m: string): boolean => /[{}[\]"]|HTTP \d{3}|^\d{3}\b|request_id|req_[A-Za-z0-9]/.test(m)

function statusOf(err: unknown): number | null {
  const s = (err as { status?: unknown })?.status
  if (typeof s === 'number' && s >= 100 && s < 600) return s
  const m = /(?:^|HTTP )(\d{3})\b/.exec(String((err as Error)?.message ?? ''))
  return m ? Number(m[1]) : null
}

export function aiErrorText(err: unknown, who: string): string {
  const e = err as { name?: string; message?: string; code?: string; cause?: { code?: string } }
  const msg = String(e?.message ?? err ?? '')
  const name = String(e?.name ?? '')
  const lower = `${msg} ${String((err as { body?: unknown })?.body ?? '')}`.toLowerCase()
  const status = statusOf(err)
  const local = who === AI_NAMES.ollama

  if (/credit balance|billing|insufficient_quota|quota exceeded|payment required/.test(lower) || status === 402)
    return `Your ${who} account is out of credit. Add credit with ${who}, then try again.`
  if (status === 401 || name === 'AuthenticationError')
    return `${who} turned down the AI key. It may be mistyped, revoked or expired. Paste a fresh key on the Keys screen.`
  if (status === 403 || name === 'PermissionDeniedError')
    return `${who} says this key is not allowed to do that. Check the key's permissions with ${who}, or paste another key on the Keys screen.`
  if (status === 404 || name === 'NotFoundError')
    return `${who} does not serve the chosen model. Pick another model on the Keys screen.`
  if (status === 413)
    return `There was too much data for ${who} in one go. Try a narrower question.`
  if (status === 429 || name === 'RateLimitError')
    return `${who} is limiting how often this key can ask. LazyEdge will try again on its next read.`
  if (status === 529 || /overloaded/.test(lower))
    return `${who} is overloaded right now. LazyEdge will try again on its next read.`
  if (status !== null && status >= 500)
    return `${who} is having trouble right now. LazyEdge will try again on its next read.`
  if (status === 400 || status === 422 || name === 'BadRequestError')
    return `${who} could not take this request. If it keeps happening, try another model on the Keys screen.`
  if (/timeout|timed out|aborted/i.test(`${name} ${msg}`))
    return `${who} took too long to answer. Try again in a moment.`
  if (name === 'APIConnectionError' || /fetch failed|econnrefused|enotfound|econnreset|network|socket/i.test(`${msg} ${e?.code ?? ''} ${e?.cause?.code ?? ''}`))
    return local ? 'Could not reach Ollama. Check that it is running and the address on the Keys screen is right.' : `Could not reach ${who}. Check the internet connection and try again.`
  if (name === 'ZodError' || name === 'SyntaxError' || /unexpected token|json/i.test(msg))
    return `${who} answered in a shape LazyEdge could not read. Try again; if it repeats, try another model.`
  if (msg && !looksRaw(msg)) return msg
  return `${who} did not answer. Try again in a moment.`
}

// The same error with a plain message, the original kept as its cause.
export function plainAiError(err: unknown, who: string): Error {
  const out = new Error(aiErrorText(err, who), { cause: err })
  out.name = 'AiError'
  return out
}
