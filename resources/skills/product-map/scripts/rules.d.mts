import type { ProductMapCounts, ProductMapIssue } from '../../../../src/shared/productMap'

export declare const SCHEMA_VERSION: 1
export declare const RISKY: readonly string[]
export declare const GOOD_JOBS: readonly [number, number]
export declare const GOOD_STEPS: readonly [number, number]
export declare function validateProductMap(data: unknown, schema: unknown): { errors: ProductMapIssue[]; warnings: ProductMapIssue[]; counts: ProductMapCounts }
export declare function readMapText(text: string): { data?: unknown; error?: ProductMapIssue }
export declare function countMap(map: unknown): ProductMapCounts
export declare function formatIssue(issue: ProductMapIssue): string
