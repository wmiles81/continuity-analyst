import * as vscode from 'vscode';

/**
 * Configuration for the AI API connection.
 * Values are read from VS Code extension settings at runtime.
 */
interface AIClientConfig {
    apiEndpoint: string;
    apiKey: string;
    model: string;
}

/**
 * Retrieves AI client configuration from VS Code settings.
 * Falls back to sensible defaults when settings are not configured.
 */
function getConfig(): AIClientConfig {
    const config = vscode.workspace.getConfiguration('continuityEngine');
    return {
        apiEndpoint: config.get<string>('aiEndpoint', 'https://api.openai.com/v1/chat/completions'),
        apiKey: config.get<string>('aiApiKey', ''),
        model: config.get<string>('aiModel', 'gpt-4o-mini'),
    };
}

/**
 * Sends a prompt to an external AI API and returns the response text.
 *
 * @param prompt - The text prompt to send to the AI model.
 * @returns The AI-generated response string.
 * @throws Error if the API key is not configured, or the request fails.
 *
 * @example
 * ```ts
 * const analysis = await callAI("Summarize the following scene...");
 * ```
 */
export async function callAI(prompt: string): Promise<string> {
    const { apiEndpoint, apiKey, model } = getConfig();

    if (!apiKey) {
        throw new Error(
            'AI API key not configured. Set "continuityEngine.aiApiKey" in VS Code settings.'
        );
    }

    const body = JSON.stringify({
        model,
        messages: [
            {
                role: 'system',
                content: 'You are a fiction continuity analyst. Respond concisely and precisely.',
            },
            {
                role: 'user',
                content: prompt,
            },
        ],
        temperature: 0.3,
    });

    const response = await fetch(apiEndpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
        },
        body,
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`AI API request failed (${response.status}): ${errorText}`);
    }

    const data = await response.json() as {
        choices?: { message?: { content?: string } }[];
    };

    const content = data.choices?.[0]?.message?.content;
    if (!content) {
        throw new Error('AI API returned an empty response.');
    }

    return content.trim();
}
