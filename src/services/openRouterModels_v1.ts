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
 * Does NOT require authentication.
 *
 * @returns Array of parsed OpenRouterModel objects, sorted by name.
 */
export async function fetchModels(): Promise<OpenRouterModel[]> {
    const response = await fetch('https://openrouter.ai/api/v1/models');

    if (!response.ok) {
        throw new Error(`Failed to fetch models: ${response.status} ${response.statusText}`);
    }

    const json = await response.json() as ModelsResponse;

    const models: OpenRouterModel[] = json.data
        .filter(m => {
            const outputs = m.architecture?.output_modalities ?? [];
            return outputs.includes('text');
        })
        .map(m => ({
            id: m.id,
            name: m.name,
            supportsTools: (m.supported_parameters ?? []).includes('tools'),
            promptPricePer1M: toPerMillion(m.pricing.prompt),
            completionPricePer1M: toPerMillion(m.pricing.completion),
            contextLength: m.context_length ?? 0,
        }));

    // Sort alphabetically by name
    models.sort((a, b) => a.name.localeCompare(b.name));

    return models;
}
