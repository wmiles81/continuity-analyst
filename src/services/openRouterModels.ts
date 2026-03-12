/**
 * OpenRouter model metadata and fetching service.
 */

export interface OpenRouterModel {
    id: string;
    name: string;
    supportsTools: boolean;
    /** Price per million input tokens in USD, or null if free */
    promptPricePer1M: number | null;
    /** Price per million output tokens in USD, or null if free */
    completionPricePer1M: number | null;
    contextLength: number;
}

interface RawModel {
    id: string;
    name: string;
    pricing: {
        prompt: string;
        completion: string;
    };
    supported_parameters?: string[];
    context_length?: number;
    architecture?: {
        output_modalities?: string[];
    };
}

interface ModelsResponse {
    data: RawModel[];
}

/**
 * Converts a per-token price string to per-million-token price.
 * Returns null if free (0 or empty).
 */
function toPerMillion(perTokenStr: string): number | null {
    const val = parseFloat(perTokenStr);
    if (isNaN(val) || val === 0) {
        return null;
    }
    return Math.round(val * 1_000_000 * 100) / 100; // 2 decimal places
}

/**
 * Formats a per-million-token price for display.
 * Returns "$0" for free, "$X.XX" otherwise.
 */
export function formatPrice(pricePer1M: number | null): string {
    if (pricePer1M === null || pricePer1M === 0) {
        return '$0';
    }
    if (pricePer1M < 0.01) {
        return '<$0.01';
    }
    return `$${pricePer1M.toFixed(2)}`;
}

/**
 * Fetches the full model list from OpenRouter.
 * Includes a 15s timeout and one automatic retry on failure.
 *
 * @returns Array of parsed OpenRouterModel objects, sorted by name.
 */
export async function fetchModels(): Promise<OpenRouterModel[]> {
    const TIMEOUT_MS = 15_000;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) {
            // Wait 2s before retry
            await new Promise(resolve => setTimeout(resolve, 2000));
        }

        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

            let response: Response;
            try {
                response = await fetch('https://openrouter.ai/api/v1/models', {
                    signal: controller.signal,
                });
            } finally {
                clearTimeout(timeoutId);
            }

            if (!response.ok) {
                throw new Error(
                    `Failed to fetch models (HTTP ${response.status}). `
                    + 'OpenRouter may be temporarily unavailable.'
                );
            }

            let json: ModelsResponse;
            try {
                json = await response.json() as ModelsResponse;
            } catch {
                throw new Error(
                    'OpenRouter returned an invalid response. Try refreshing.'
                );
            }

            if (!json.data || !Array.isArray(json.data)) {
                throw new Error(
                    'OpenRouter returned an unexpected response format. Try refreshing.'
                );
            }

            const models: OpenRouterModel[] = json.data
                .filter(m => {
                    const outputs = m.architecture?.output_modalities ?? [];
                    return outputs.includes('text');
                })
                .map(m => ({
                    id: m.id,
                    name: m.name,
                    supportsTools: (m.supported_parameters ?? []).includes('tools'),
                    promptPricePer1M: toPerMillion(m.pricing?.prompt ?? '0'),
                    completionPricePer1M: toPerMillion(m.pricing?.completion ?? '0'),
                    contextLength: m.context_length ?? 0,
                }));

            models.sort((a, b) => a.name.localeCompare(b.name));
            return models;

        } catch (err: unknown) {
            if (err instanceof DOMException && err.name === 'AbortError') {
                lastError = new Error(
                    'Timed out fetching models from OpenRouter. Check your connection and try refreshing.'
                );
                continue;
            }
            if (err instanceof TypeError && (err.message.includes('fetch') || err.message.includes('network'))) {
                lastError = new Error(
                    'Network error — unable to reach OpenRouter. Check your internet connection.'
                );
                continue;
            }
            if (err instanceof Error) {
                lastError = err;
                continue;
            }
            lastError = new Error(`Unexpected error: ${String(err)}`);
        }
    }

    throw lastError ?? new Error('Failed to fetch models after retries.');
}
