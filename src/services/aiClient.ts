import * as vscode from 'vscode';
import { getModelPanelProvider } from '../extension';

/** Default timeout for AI API calls (30 seconds). */
const AI_TIMEOUT_MS = 30_000;

/** Maximum number of retry attempts for transient errors. */
const MAX_RETRIES = 2;

/** HTTP status codes that warrant a retry. */
const RETRYABLE_STATUS_CODES = new Set([429, 502, 503, 504]);

interface AIClientConfig {
    apiEndpoint: string;
    apiKey: string;
    model: string;
}

/**
 * Retrieves AI client configuration.
 * Priority: panel provider (sidebar UI) → environment variable → VS Code settings.
 */
async function getConfig(): Promise<AIClientConfig> {
    const config = vscode.workspace.getConfiguration('continuityEngine');
    const provider = getModelPanelProvider();

    let apiKey = '';
    if (provider) {
        apiKey = await provider.getApiKey();
    }
    if (!apiKey) {
        apiKey = process.env.OPENROUTER_API_KEY
            || config.get<string>('aiApiKey', '');
    }

    let model = '';
    if (provider) {
        model = provider.getSelectedModelId();
    }
    if (!model) {
        model = config.get<string>('aiModel', 'gpt-4o-mini');
    }

    return {
        apiEndpoint: config.get<string>(
            'aiEndpoint',
            'https://openrouter.ai/api/v1/chat/completions'
        ),
        apiKey,
        model,
    };
}

/**
 * Returns a user-friendly error message for common HTTP status codes.
 */
function friendlyHttpError(status: number, body: string): string {
    switch (status) {
        case 401:
            return 'Invalid API key. Check your OpenRouter key in the sidebar panel.';
        case 402:
            return 'Insufficient credits. Add funds at openrouter.ai/credits.';
        case 403:
            return 'Access denied. Your API key may not have access to this model.';
        case 404:
            return 'Model not found. It may have been removed — try refreshing the model list.';
        case 429:
            return 'Rate limited. Too many requests — please wait a moment and try again.';
        case 500:
        case 502:
        case 503:
            return `AI provider is temporarily unavailable (${status}). Try again shortly.`;
        case 504:
            return 'The AI provider timed out processing your request. Try a shorter prompt or different model.';
        default:
            return `AI API error (${status}): ${body.slice(0, 200)}`;
    }
}

/**
 * Sleeps for the specified number of milliseconds.
 */
function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Sends a prompt to an external AI API and returns the response text.
 * Includes timeout, retry logic for transient errors, and user-friendly messages.
 */
export async function callAI(prompt: string): Promise<string> {
    const { apiEndpoint, apiKey, model } = await getConfig();

    // Validate configuration before making any network calls
    if (!apiKey) {
        throw new Error(
            'No API key configured.\n\n'
            + '→ Open the Continuity Engine sidebar panel and paste your OpenRouter key,\n'
            + '  or set OPENROUTER_API_KEY in your .env file.'
        );
    }

    if (!model) {
        throw new Error(
            'No model selected.\n\n'
            + '→ Open the Continuity Engine sidebar panel and click a model from the list.'
        );
    }

    const body = JSON.stringify({
        model,
        messages: [
            {
                role: 'system',
                content: 'You are a fiction continuity analyst. Respond concisely and precisely.',
            },
            { role: 'user', content: prompt },
        ],
        temperature: 0.3,
    });

    const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
    };

    // Retry loop for transient errors
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        if (attempt > 0) {
            // Exponential backoff: 1s, 2s
            const delayMs = 1000 * attempt;
            await sleep(delayMs);
        }

        try {
            // Use AbortController for timeout
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

            let response: Response;
            try {
                response = await fetch(apiEndpoint, {
                    method: 'POST',
                    headers,
                    body,
                    signal: controller.signal,
                });
            } finally {
                clearTimeout(timeoutId);
            }

            // Handle HTTP errors
            if (!response.ok) {
                const errorBody = await response.text().catch(() => '(unreadable)');

                // Retry on transient errors
                if (RETRYABLE_STATUS_CODES.has(response.status) && attempt < MAX_RETRIES) {
                    lastError = new Error(friendlyHttpError(response.status, errorBody));
                    continue;
                }

                throw new Error(friendlyHttpError(response.status, errorBody));
            }

            // Parse response
            let data: { choices?: { message?: { content?: string } }[] };
            try {
                data = await response.json() as typeof data;
            } catch {
                throw new Error(
                    'AI returned an invalid response (not valid JSON). Try a different model.'
                );
            }

            const content = data.choices?.[0]?.message?.content;
            if (!content) {
                throw new Error(
                    'AI returned an empty response. The model may not support this type of prompt.'
                );
            }

            return content.trim();

        } catch (err: unknown) {
            // Handle timeout (AbortError)
            if (err instanceof DOMException && err.name === 'AbortError') {
                if (attempt < MAX_RETRIES) {
                    lastError = new Error(
                        'Request timed out — retrying…'
                    );
                    continue;
                }
                throw new Error(
                    `Request timed out after ${AI_TIMEOUT_MS / 1000}s.\n\n`
                    + '→ The model may be overloaded. Try again or select a different model.'
                );
            }

            // Handle network errors (no internet, DNS failure, etc.)
            if (err instanceof TypeError && (err.message.includes('fetch') || err.message.includes('network'))) {
                throw new Error(
                    'Network error — unable to reach the AI service.\n\n'
                    + '→ Check your internet connection and try again.'
                );
            }

            // Re-throw known errors
            if (err instanceof Error) {
                lastError = err;
                // Only retry transient-looking errors
                if (attempt < MAX_RETRIES && err.message.includes('temporarily')) {
                    continue;
                }
                throw err;
            }

            throw new Error(`Unexpected error: ${String(err)}`);
        }
    }

    // Should not reach here, but safety net
    throw lastError ?? new Error('AI request failed after retries.');
}
