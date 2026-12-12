import type { Context } from '@deepseek-ai/cordis'

export declare const name: 'tobkiri-retrieval-models'
export declare const provide: ['tobkiriRetrievalModels']
export declare function apply(ctx: Context): void

type Embed = { provider: 'cohere'; task: 'embed'; model: 'embed-v5.0-fast' }
type Rerank = { provider: 'cohere'; task: 'rerank'; model: 'rerank-v5.0-fast' }
type Dimensions = 256 | 512 | 768 | 1024 | 1536 | 2048
type InputType = 'search_document' | 'search_query'
type Limits = { maxItems: number; maxTextBytes: number }

export declare const models: readonly [
  Readonly<Embed & Limits & { inputTypes: readonly InputType[]; dimensions: readonly Dimensions[] }>,
  Readonly<Rerank & Limits & { maxQueryBytes: number }>,
]
export type EmbedRequest = Embed & { texts: readonly string[]; inputType: InputType; dimensions?: Dimensions }
export type RerankRequest = Rerank & { query: string; documents: readonly string[]; topN?: number }
export type EmbedResult = Omit<Embed, 'provider'> & { dimensions: Dimensions; vectors: number[][] }
export type RerankResult = Omit<Rerank, 'provider'> & {
  results: { rank: number; index: number; document: string; score: number }[]
}

export interface CallOptions {
  apiKey: string
  signal?: AbortSignal
  timeoutMs?: number
}
export declare class RetrievalError extends Error {
  constructor(code: string, status?: number)
  readonly code: string
  readonly status?: number
}
export interface RetrievalModels {
  readonly models: typeof models
  run(request: EmbedRequest, options: CallOptions): Promise<EmbedResult>
  run(request: RerankRequest, options: CallOptions): Promise<RerankResult>
}
export declare function createRetrievalModels(fetchImpl?: typeof fetch, lifetime?: AbortSignal): RetrievalModels

declare module '@deepseek-ai/cordis' {
  interface Context {
    tobkiriRetrievalModels: RetrievalModels
  }
}
